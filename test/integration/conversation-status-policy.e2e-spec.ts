import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose, { Model } from 'mongoose';
import request from 'supertest';
import { AttachmentsModule } from '../../src/attachments/attachments.module';
import { ObjectHeadResult } from '../../src/attachments/domain/attachment.types';
import {
  OBJECT_STORAGE_PORT,
  ObjectStoragePort,
} from '../../src/attachments/domain/object-storage.port';
import { CommonModule } from '../../src/common/common.module';
import { MessageErrorCode } from '../../src/common/errors/error-codes';
import { DatabaseModule } from '../../src/database/database.module';
import {
  AttachmentStatus,
  ConversationStatus,
} from '../../src/database/domain/enums';
import { MigrationRunnerService } from '../../src/database/infrastructure/migrations/migration-runner.service';
import { SEED_IDS } from '../../src/database/infrastructure/migrations/seed-fixture.data';
import {
  Conversation,
  ConversationDocument,
} from '../../src/database/infrastructure/schemas/conversation.schema';
import {
  MessageAttachment,
  MessageAttachmentDocument,
} from '../../src/database/infrastructure/schemas/message-attachment.schema';
import { MessagesModule } from '../../src/messages/messages.module';
import { ObservabilityModule } from '../../src/observability/observability.module';
import { RealtimeModule } from '../../src/realtime/realtime.module';

class InMemoryStorageStub implements ObjectStoragePort {
  objects = new Map<string, ObjectHeadResult>();

  async createPresignedPutUrl(params: { objectKey: string }): Promise<string> {
    return `http://localhost:9000/taca-messages/${params.objectKey}`;
  }

  async headObject(objectKey: string): Promise<ObjectHeadResult | null> {
    return this.objects.get(objectKey) ?? null;
  }

  async readObjectHeadBytes(): Promise<Buffer | null> {
    return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  }

  async deleteObject(objectKey: string): Promise<void> {
    this.objects.delete(objectKey);
  }
}

const VALID_SHA = 'c'.repeat(64);
const ALL_STATUSES = [
  ConversationStatus.ACTIVE,
  ConversationStatus.CLOSED,
  ConversationStatus.BLOCKED,
  ConversationStatus.ARCHIVED,
] as const;

describe('Conversation Status Access Matrix (Integration E2E)', () => {
  let replSet: MongoMemoryReplSet;
  let app: INestApplication;
  let storageStub: InMemoryStorageStub;
  let conversationModel: Model<ConversationDocument>;
  let attachmentModel: Model<MessageAttachmentDocument>;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    const mongoUri = replSet.getUri('messagedb_status_matrix_test');

    const seedConn = await mongoose.createConnection(mongoUri).asPromise();
    const runner = new MigrationRunnerService();
    await runner.runAll(seedConn.db!, { includeSeed: true });
    await seedConn.close();

    storageStub = new InMemoryStorageStub();

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        CommonModule,
        ObservabilityModule,
        DatabaseModule.forRoot(mongoUri),
        RealtimeModule,
        MessagesModule,
        AttachmentsModule,
      ],
    })
      .overrideProvider(OBJECT_STORAGE_PORT)
      .useValue(storageStub)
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

    conversationModel = moduleRef.get(getModelToken(Conversation.name));
    attachmentModel = moduleRef.get(getModelToken(MessageAttachment.name));
  }, 60000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (replSet) {
      await replSet.stop();
    }
  });

  async function setConvStatus(status: ConversationStatus): Promise<void> {
    await conversationModel
      .updateOne({ _id: SEED_IDS.convBuyerSeller }, { $set: { status } })
      .exec();
  }

  afterEach(async () => {
    await setConvStatus(ConversationStatus.ACTIVE);
    storageStub.objects.clear();
  });

  it.each(ALL_STATUSES)(
    'enforces consistent read/write matrix for conversation status %s',
    async (status) => {
      const attId = `att-matrix-${status.toLowerCase()}`;
      const objectKey = `conversations/${SEED_IDS.convBuyerSeller}/${attId}.png`;

      await attachmentModel.deleteOne({ _id: attId }).exec();
      await attachmentModel.create({
        _id: attId,
        media_id: `med-matrix-${status.toLowerCase()}`,
        conversation_id: SEED_IDS.convBuyerSeller,
        message_id: null,
        uploader_id: SEED_IDS.buyerId,
        object_key: objectKey,
        content_type: 'image/png',
        size_bytes: 512,
        sha256: VALID_SHA,
        status: AttachmentStatus.UPLOADING,
        sort_order: 0,
      });
      storageStub.objects.set(objectKey, {
        contentLength: 512,
        contentType: 'image/png',
        etag: '"matrix"',
      });

      await setConvStatus(status);

      // 1. Read existing messages + embedded READY attachment -> ALWAYS 200 for authorized participant
      const historyRes = await request(app.getHttpServer())
        .get(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .expect(200);
      const msgs = historyRes.body.data as Array<{
        attachments: Array<{ attachment_id: string; url: string | null }>;
      }>;
      expect(msgs.length).toBeGreaterThanOrEqual(4);
      const msgWithAtt = msgs.find((m) => m.attachments.length > 0);
      expect(msgWithAtt?.attachments[0].attachment_id).toBe(SEED_IDS.attReady);
      expect(msgWithAtt?.attachments[0].url).toBeTruthy();

      // 2. Send message, upload URL, complete attachment -> 201/201/200 for ACTIVE, 409 CONVERSATION_CLOSED otherwise
      const sendReq = request(app.getHttpServer())
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .set('Idempotency-Key', `idem-matrix-${status}`)
        .send({ body: `Matrix message for ${status}` });

      const uploadReq = request(app.getHttpServer())
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/attachments/upload-url`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .send({ content_type: 'image/png', size_bytes: 512, sha256: VALID_SHA });

      const completeReq = request(app.getHttpServer())
        .post(`/api/v1/attachments/${attId}/complete`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .send({ object_key: objectKey, sha256: VALID_SHA });

      if (status === ConversationStatus.ACTIVE) {
        await sendReq.expect(201);
        await uploadReq.expect(201);
        const compRes = await completeReq.expect(200);
        expect(compRes.body.data.status).toBe(AttachmentStatus.READY);
      } else {
        const s = await sendReq.expect(409);
        const u = await uploadReq.expect(409);
        const c = await completeReq.expect(409);
        expect(s.body.error.code).toBe(MessageErrorCode.CONVERSATION_CLOSED);
        expect(u.body.error.code).toBe(MessageErrorCode.CONVERSATION_CLOSED);
        expect(c.body.error.code).toBe(MessageErrorCode.CONVERSATION_CLOSED);

        const unchanged = await attachmentModel.findById(attId).lean().exec();
        expect(unchanged?.status).toBe(AttachmentStatus.UPLOADING);
      }

      // 3. Outsider ALWAYS receives 403 (never 409 status leak)
      const outsiderRead = await request(app.getHttpServer())
        .get(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', SEED_IDS.supportId)
        .expect(403);
      expect(outsiderRead.body.error.code).toBe(MessageErrorCode.MESSAGE_FORBIDDEN);

      const outsiderUpload = await request(app.getHttpServer())
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/attachments/upload-url`)
        .set('X-User-ID', SEED_IDS.supportId)
        .send({ content_type: 'image/png', size_bytes: 512, sha256: VALID_SHA })
        .expect(403);
      expect(outsiderUpload.body.error.code).toBe(MessageErrorCode.MESSAGE_FORBIDDEN);

      const outsiderComplete = await request(app.getHttpServer())
        .post(`/api/v1/attachments/${attId}/complete`)
        .set('X-User-ID', SEED_IDS.supportId)
        .send({ object_key: objectKey, sha256: VALID_SHA })
        .expect(403);
      expect(outsiderComplete.body.error.code).toBe(MessageErrorCode.MESSAGE_FORBIDDEN);

      const outsiderSend = await request(app.getHttpServer())
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', SEED_IDS.supportId)
        .set('Idempotency-Key', `idem-matrix-out-${status}`)
        .send({ body: 'Unauthorized' })
        .expect(403);
      expect(outsiderSend.body.error.code).toBe(MessageErrorCode.MESSAGE_FORBIDDEN);
    },
  );

  it('rejects non-owner attachment completion with 403, missing conversation with 404, and missing attachment with 400', async () => {
    const attId = 'att-matrix-owner-check';
    const objectKey = `conversations/${SEED_IDS.convBuyerSeller}/${attId}.png`;
    await attachmentModel.deleteOne({ _id: attId }).exec();
    await attachmentModel.create({
      _id: attId,
      media_id: 'med-matrix-owner',
      conversation_id: SEED_IDS.convBuyerSeller,
      message_id: null,
      uploader_id: SEED_IDS.buyerId,
      object_key: objectKey,
      content_type: 'image/png',
      size_bytes: 256,
      sha256: VALID_SHA,
      status: AttachmentStatus.UPLOADING,
      sort_order: 0,
    });

    const nonOwner = await request(app.getHttpServer())
      .post(`/api/v1/attachments/${attId}/complete`)
      .set('X-User-ID', SEED_IDS.sellerId)
      .send({ object_key: objectKey, sha256: VALID_SHA })
      .expect(403);
    expect(nonOwner.body.error.code).toBe(MessageErrorCode.MESSAGE_FORBIDDEN);

    const missingConvMsg = await request(app.getHttpServer())
      .get('/api/v1/conversations/cv-nonexistent-999/messages')
      .set('X-User-ID', SEED_IDS.buyerId)
      .expect(404);
    expect(missingConvMsg.body.error.code).toBe(MessageErrorCode.CONVERSATION_NOT_FOUND);

    const missingConvAtt = await request(app.getHttpServer())
      .post('/api/v1/conversations/cv-nonexistent-999/attachments/upload-url')
      .set('X-User-ID', SEED_IDS.buyerId)
      .send({ content_type: 'image/png', size_bytes: 256, sha256: VALID_SHA })
      .expect(404);
    expect(missingConvAtt.body.error.code).toBe(MessageErrorCode.CONVERSATION_NOT_FOUND);

    const missingAtt = await request(app.getHttpServer())
      .post('/api/v1/attachments/att-nonexistent-999/complete')
      .set('X-User-ID', SEED_IDS.buyerId)
      .send({ object_key: objectKey, sha256: VALID_SHA })
      .expect(400);
    expect(missingAtt.body.error.code).toBe(MessageErrorCode.MESSAGE_ATTACHMENT_INVALID);
  });
});
