import { INestApplication, MiddlewareConsumer, Module, NestModule, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose, { Model } from 'mongoose';
import request from 'supertest';
import { AttachmentsModule } from '../../src/attachments/attachments.module';
import { OrphanAttachmentCleanupService } from '../../src/attachments/application/orphan-attachment-cleanup.service';
import { ObjectHeadResult } from '../../src/attachments/domain/attachment.types';
import {
  OBJECT_STORAGE_PORT,
  ObjectStoragePort,
} from '../../src/attachments/domain/object-storage.port';
import { CommonModule } from '../../src/common/common.module';
import { MessageErrorCode } from '../../src/common/errors/error-codes';
import { RequestContextMiddleware } from '../../src/common/observability/request-context.middleware';
import { HttpRateLimitGuard } from '../../src/common/security/rate-limit.guard';
import { DatabaseModule } from '../../src/database/database.module';
import { AttachmentStatus } from '../../src/database/domain/enums';
import { MigrationRunnerService } from '../../src/database/infrastructure/migrations/migration-runner.service';
import { SEED_IDS } from '../../src/database/infrastructure/migrations/seed-fixture.data';
import {
  MessageAttachment,
  MessageAttachmentDocument,
} from '../../src/database/infrastructure/schemas/message-attachment.schema';
import { HealthModule } from '../../src/health/health.module';
import { ObservabilityModule } from '../../src/observability/observability.module';
import { RealtimeModule } from '../../src/realtime/realtime.module';

class HardeningStorageMock implements ObjectStoragePort {
  objects = new Map<string, ObjectHeadResult>();
  bytes = new Map<string, Buffer>();
  deletedKeys: string[] = [];

  async createPresignedPutUrl(params: { objectKey: string }): Promise<string> {
    return `http://localhost:9000/taca-messages/${params.objectKey}`;
  }

  async headObject(objectKey: string): Promise<ObjectHeadResult | null> {
    return this.objects.get(objectKey) ?? null;
  }

  async readObjectHeadBytes(objectKey: string, maxBytes: number): Promise<Buffer | null> {
    const buf = this.bytes.get(objectKey);
    return buf ? buf.subarray(0, maxBytes) : null;
  }

  async deleteObject(objectKey: string): Promise<void> {
    this.objects.delete(objectKey);
    this.bytes.delete(objectKey);
    this.deletedKeys.push(objectKey);
  }
}

describe('Hardening, Magic Bytes, Orphan Cleanup, Rate Limit & Metrics (Phase 5)', () => {
  let replSet: MongoMemoryReplSet;
  let app: INestApplication;
  let storageMock: HardeningStorageMock;
  let orphanCleanup: OrphanAttachmentCleanupService;
  let rateLimitGuard: HttpRateLimitGuard;
  let attachmentModel: Model<MessageAttachmentDocument>;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    const mongoUri = replSet.getUri('messagedb_phase5_test');

    const seedConn = await mongoose.createConnection(mongoUri).asPromise();
    const runner = new MigrationRunnerService();
    await runner.runAll(seedConn.db!, { includeSeed: true });
    await seedConn.close();

    storageMock = new HardeningStorageMock();

    @Module({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        CommonModule,
        ObservabilityModule,
        DatabaseModule.forRoot(mongoUri),
        RealtimeModule,
        HealthModule,
        AttachmentsModule,
      ],
    })
    class Phase5TestAppModule implements NestModule {
      configure(consumer: MiddlewareConsumer): void {
        consumer.apply(RequestContextMiddleware).forRoutes('*');
      }
    }

    const moduleRef = await Test.createTestingModule({
      imports: [Phase5TestAppModule],
    })
      .overrideProvider(OBJECT_STORAGE_PORT)
      .useValue(storageMock)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();

    orphanCleanup = moduleRef.get(OrphanAttachmentCleanupService);
    rateLimitGuard = moduleRef.get(HttpRateLimitGuard);
    attachmentModel = moduleRef.get(getModelToken(MessageAttachment.name));
  }, 60000);

  afterAll(async () => {
    delete process.env.HTTP_RATE_LIMIT_PER_MINUTE;
    if (app) {
      await app.close();
    }
    if (replSet) {
      await replSet.stop();
    }
  });

  beforeEach(() => {
    storageMock.objects.clear();
    storageMock.bytes.clear();
    storageMock.deletedKeys = [];
    rateLimitGuard.resetMemoryBuckets();
    delete process.env.HTTP_RATE_LIMIT_PER_MINUTE;
  });

  it('rejects .exe disguised as image/png via Magic Bytes and deletes malicious object from storage', async () => {
    const sha = 'e'.repeat(64);
    const up = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/attachments/upload-url`)
      .set('X-User-Id', SEED_IDS.buyerId)
      .send({ content_type: 'image/png', size_bytes: 128, sha256: sha })
      .expect(201);

    const { attachment_id, object_key } = up.body.data as {
      attachment_id: string;
      object_key: string;
    };

    // Attacker uploads Windows PE (.exe) bytes with image/png header
    storageMock.objects.set(object_key, {
      contentLength: 128,
      contentType: 'image/png',
      etag: '"spoofed"',
    });
    storageMock.bytes.set(object_key, Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]));

    const comp = await request(app.getHttpServer())
      .post(`/api/v1/attachments/${attachment_id}/complete`)
      .set('X-User-Id', SEED_IDS.buyerId)
      .send({ object_key, sha256: sha })
      .expect(400);

    expect(comp.body.error.code).toBe(MessageErrorCode.MESSAGE_ATTACHMENT_INVALID);
    expect(comp.body.error.details.detected_signature).toBe('PE/EXE');
    expect(storageMock.deletedKeys).toContain(object_key);

    const persisted = await attachmentModel.findById(attachment_id).lean().exec();
    expect(persisted?.status).toBe(AttachmentStatus.REJECTED);
  });

  it('cleans up orphan attachments (expired UPLOADING, REJECTED, old unattached READY) and preserves active ones', async () => {
    const now = new Date();
    const twentyMinAgo = new Date(now.getTime() - 20 * 60 * 1000);
    const twoMinAgo = new Date(now.getTime() - 2 * 60 * 1000);
    const twentyFiveHoursAgo = new Date(now.getTime() - 25 * 60 * 60 * 1000);

    await attachmentModel.deleteMany({ _id: /^att-orphan-test-/ }).exec();

    await attachmentModel.insertMany([
      {
        _id: 'att-orphan-test-uploading-old',
        media_id: 'med-o1',
        conversation_id: SEED_IDS.convBuyerSeller,
        message_id: null,
        uploader_id: SEED_IDS.buyerId,
        object_key: 'conversations/c/orphan-old.png',
        content_type: 'image/png',
        size_bytes: 100,
        sha256: '1'.repeat(64),
        status: AttachmentStatus.UPLOADING,
        sort_order: 0,
        created_at: twentyMinAgo,
        updated_at: twentyMinAgo,
      },
      {
        _id: 'att-orphan-test-ready-unattached',
        media_id: 'med-o2',
        conversation_id: SEED_IDS.convBuyerSeller,
        message_id: null,
        uploader_id: SEED_IDS.buyerId,
        object_key: 'conversations/c/orphan-ready.png',
        content_type: 'image/png',
        size_bytes: 100,
        sha256: '2'.repeat(64),
        status: AttachmentStatus.READY,
        sort_order: 0,
        created_at: twentyFiveHoursAgo,
        updated_at: twentyFiveHoursAgo,
      },
      {
        _id: 'att-orphan-test-uploading-fresh',
        media_id: 'med-o3',
        conversation_id: SEED_IDS.convBuyerSeller,
        message_id: null,
        uploader_id: SEED_IDS.buyerId,
        object_key: 'conversations/c/fresh-uploading.png',
        content_type: 'image/png',
        size_bytes: 100,
        sha256: '3'.repeat(64),
        status: AttachmentStatus.UPLOADING,
        sort_order: 0,
        created_at: twoMinAgo,
        updated_at: twoMinAgo,
      },
      {
        _id: 'att-orphan-test-attached',
        media_id: 'med-o4',
        conversation_id: SEED_IDS.convBuyerSeller,
        message_id: 'msg-keep-me',
        uploader_id: SEED_IDS.buyerId,
        object_key: 'conversations/c/attached.png',
        content_type: 'image/png',
        size_bytes: 100,
        sha256: '4'.repeat(64),
        status: AttachmentStatus.READY,
        sort_order: 0,
        created_at: twentyFiveHoursAgo,
        updated_at: twentyFiveHoursAgo,
      },
    ]);

    const res = await orphanCleanup.cleanupOrphans(now);
    expect(res.deleted).toBeGreaterThanOrEqual(2);
    expect(storageMock.deletedKeys).toContain('conversations/c/orphan-old.png');
    expect(storageMock.deletedKeys).toContain('conversations/c/orphan-ready.png');
    expect(storageMock.deletedKeys).not.toContain('conversations/c/fresh-uploading.png');
    expect(storageMock.deletedKeys).not.toContain('conversations/c/attached.png');

    const keptFresh = await attachmentModel.findById('att-orphan-test-uploading-fresh').lean().exec();
    const keptAttached = await attachmentModel.findById('att-orphan-test-attached').lean().exec();
    expect(keptFresh?.status).toBe(AttachmentStatus.UPLOADING);
    expect(keptAttached?.status).toBe(AttachmentStatus.READY);
  });

  it('enforces HTTP rate limiting (429 MESSAGE_RATE_LIMITED) with Retry-After header', async () => {
    process.env.HTTP_RATE_LIMIT_PER_MINUTE = '2';
    const sha = 'f'.repeat(64);

    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/attachments/upload-url`)
      .set('X-User-Id', SEED_IDS.buyerId)
      .send({ content_type: 'image/png', size_bytes: 100, sha256: sha })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/attachments/upload-url`)
      .set('X-User-Id', SEED_IDS.buyerId)
      .send({ content_type: 'image/png', size_bytes: 100, sha256: sha })
      .expect(201);

    const limited = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/attachments/upload-url`)
      .set('X-User-Id', SEED_IDS.buyerId)
      .send({ content_type: 'image/png', size_bytes: 100, sha256: sha })
      .expect(429);

    expect(limited.body.error.code).toBe(MessageErrorCode.MESSAGE_RATE_LIMITED);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(limited.headers['x-ratelimit-limit']).toBe('2');
    expect(limited.headers['x-ratelimit-remaining']).toBe('0');
  });

  it('exposes security headers, traceparent, and raw Prometheus /metrics endpoint', async () => {
    const health = await request(app.getHttpServer()).get('/health/live').expect(200);
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    expect(health.headers['x-frame-options']).toBe('DENY');
    expect(health.headers['referrer-policy']).toBe('no-referrer');
    expect(health.headers['traceparent']).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(health.headers['x-trace-id']).toBeDefined();

    const metricsRes = await request(app.getHttpServer()).get('/metrics').expect(200);
    expect(metricsRes.headers['content-type']).toContain('text/plain');
    expect(metricsRes.text).toContain('message_service_http_requests_total');
    expect(metricsRes.text).toContain('message_service_http_request_duration_seconds');
  });

  it('rejects MongoDB NoSQL $-operator injection in query string (M-SEC-02)', async () => {
    const res = await request(app.getHttpServer())
      .get('/health/live?filter[$ne]=1')
      .expect(400);
    expect(res.body.error.code).toBe(MessageErrorCode.MESSAGE_INVALID_INPUT);
  });
});
