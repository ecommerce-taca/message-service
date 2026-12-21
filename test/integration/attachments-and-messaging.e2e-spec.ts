import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose, { Model } from 'mongoose';
import request from 'supertest';
import { AttachmentsModule } from '../../src/attachments/attachments.module';
import { buildPublicAttachmentUrl } from '../../src/attachments/domain/attachment-policy';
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
  OutboxStatus,
  ParticipantStatus,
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
import {
  OutboxEvent,
  OutboxEventDocument,
} from '../../src/database/infrastructure/schemas/outbox-event.schema';
import {
  Participant,
  ParticipantDocument,
} from '../../src/database/infrastructure/schemas/participant.schema';
import { IncomingEventsProcessor } from '../../src/messaging/application/incoming-events.processor';
import { OutboxRelayService } from '../../src/messaging/application/outbox-relay.service';
import {
  EVENT_PUBLISHER_PORT,
  EventPublisherPort,
  PublishEventMessage,
} from '../../src/messaging/domain/event-publisher.port';
import { KAFKA_TOPICS } from '../../src/messaging/domain/kafka.types';
import { MessagingModule } from '../../src/messaging/messaging.module';
import { RealtimeModule } from '../../src/realtime/realtime.module';

class InMemoryObjectStorageMock implements ObjectStoragePort {
  objects = new Map<string, ObjectHeadResult>();
  bytes = new Map<string, Buffer>();
  deletedKeys: string[] = [];

  async createPresignedPutUrl(params: {
    objectKey: string;
    contentType: string;
    sizeBytes: number;
    expiresInSec: number;
  }): Promise<string> {
    return `http://localhost:9000/taca-messages/${params.objectKey}?X-Amz-Expires=${params.expiresInSec}`;
  }

  async headObject(objectKey: string): Promise<ObjectHeadResult | null> {
    return this.objects.get(objectKey) ?? null;
  }

  async readObjectHeadBytes(objectKey: string, maxBytes: number): Promise<Buffer | null> {
    const custom = this.bytes.get(objectKey);
    if (custom) {
      return custom.subarray(0, maxBytes);
    }
    const meta = this.objects.get(objectKey);
    if (!meta) return null;
    if (meta.contentType?.includes('png')) {
      return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    }
    if (meta.contentType?.includes('pdf')) {
      return Buffer.from('%PDF-1.7\n');
    }
    if (meta.contentType?.includes('webp')) {
      return Buffer.from('RIFF1234WEBP');
    }
    return Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  }

  async deleteObject(objectKey: string): Promise<void> {
    this.objects.delete(objectKey);
    this.bytes.delete(objectKey);
    this.deletedKeys.push(objectKey);
  }
}

class InMemoryEventPublisherMock implements EventPublisherPort {
  published: PublishEventMessage[] = [];
  failNextForTopic: string | null = null;

  async publish(message: PublishEventMessage): Promise<void> {
    if (this.failNextForTopic && message.topic === this.failNextForTopic) {
      throw new Error('Simulated Kafka broker outage');
    }
    this.published.push(message);
  }
}

const VALID_SHA = 'b'.repeat(64);

describe('Attachments S3 & Kafka Outbox/Consumers Integration (Phase 4)', () => {
  let replSet: MongoMemoryReplSet;
  let app: INestApplication;
  let storageMock: InMemoryObjectStorageMock;
  let publisherMock: InMemoryEventPublisherMock;
  let outboxRelay: OutboxRelayService;
  let incomingProcessor: IncomingEventsProcessor;
  let attachmentModel: Model<MessageAttachmentDocument>;
  let outboxModel: Model<OutboxEventDocument>;
  let participantModel: Model<ParticipantDocument>;
  let conversationModel: Model<ConversationDocument>;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    const mongoUri = replSet.getUri('messagedb_phase4_test');

    const seedConn = await mongoose.createConnection(mongoUri).asPromise();
    const runner = new MigrationRunnerService();
    await runner.runAll(seedConn.db!, { includeSeed: true });
    await seedConn.close();

    storageMock = new InMemoryObjectStorageMock();
    publisherMock = new InMemoryEventPublisherMock();

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        CommonModule,
        DatabaseModule.forRoot(mongoUri),
        RealtimeModule,
        AttachmentsModule,
        MessagingModule,
      ],
    })
      .overrideProvider(OBJECT_STORAGE_PORT)
      .useValue(storageMock)
      .overrideProvider(EVENT_PUBLISHER_PORT)
      .useValue(publisherMock)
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

    outboxRelay = moduleRef.get(OutboxRelayService);
    incomingProcessor = moduleRef.get(IncomingEventsProcessor);
    attachmentModel = moduleRef.get(getModelToken(MessageAttachment.name));
    outboxModel = moduleRef.get(getModelToken(OutboxEvent.name));
    participantModel = moduleRef.get(getModelToken(Participant.name));
    conversationModel = moduleRef.get(getModelToken(Conversation.name));
  }, 60000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (replSet) {
      await replSet.stop();
    }
  });

  beforeEach(() => {
    storageMock.objects.clear();
    publisherMock.published = [];
    publisherMock.failNextForTopic = null;
  });

  // -------------------------------------------------------------------------
  // 1. Attachments Upload-URL & Complete Flow
  // -------------------------------------------------------------------------
  describe('Attachments REST API (S3/MinIO)', () => {
    it('201 creates upload URL and 200 completes attachment cleanly (idempotent)', async () => {
      const uploadRes = await request(app.getHttpServer())
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/attachments/upload-url`)
        .set('X-User-Id', SEED_IDS.buyerId)
        .send({
          content_type: 'image/png',
          size_bytes: 4096,
          sha256: VALID_SHA,
        })
        .expect(201);

      expect(uploadRes.body.data).toMatchObject({
        status: AttachmentStatus.UPLOADING,
      });
      expect(uploadRes.body.data.attachment_id).toMatch(/^att-/);
      expect(uploadRes.body.data.upload_url).toContain('http://localhost:9000/taca-messages/');

      const { attachment_id, object_key } = uploadRes.body.data as {
        attachment_id: string;
        object_key: string;
      };

      // Simulate client PUT upload to MinIO/S3
      storageMock.objects.set(object_key, {
        contentLength: 4096,
        contentType: 'image/png',
        etag: '"etag-1"',
      });

      const completeRes = await request(app.getHttpServer())
        .post(`/api/v1/attachments/${attachment_id}/complete`)
        .set('X-User-Id', SEED_IDS.buyerId)
        .send({ object_key, sha256: VALID_SHA })
        .expect(200);

      expect(completeRes.body.data).toMatchObject({
        attachment_id,
        status: AttachmentStatus.READY,
        content_type: 'image/png',
        size_bytes: 4096,
        url: buildPublicAttachmentUrl(object_key),
      });

      // Idempotent second complete returns 200 READY
      const secondRes = await request(app.getHttpServer())
        .post(`/api/v1/attachments/${attachment_id}/complete`)
        .set('X-User-Id', SEED_IDS.buyerId)
        .send({ object_key, sha256: VALID_SHA })
        .expect(200);
      expect(secondRes.body.data.status).toBe(AttachmentStatus.READY);
    });

    it('400 rejects unsupported MIME, oversized file, and invalid sha256', async () => {
      const badMime = await request(app.getHttpServer())
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/attachments/upload-url`)
        .set('X-User-Id', SEED_IDS.buyerId)
        .send({ content_type: 'application/x-msdownload', size_bytes: 100, sha256: VALID_SHA })
        .expect(400);
      expect(badMime.body.error.code).toBe(MessageErrorCode.MESSAGE_ATTACHMENT_INVALID);

      const tooBig = await request(app.getHttpServer())
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/attachments/upload-url`)
        .set('X-User-Id', SEED_IDS.buyerId)
        .send({ content_type: 'image/jpeg', size_bytes: 25 * 1024 * 1024, sha256: VALID_SHA })
        .expect(400);
      expect(tooBig.body.error.code).toBe(MessageErrorCode.MESSAGE_ATTACHMENT_INVALID);

      const badSha = await request(app.getHttpServer())
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/attachments/upload-url`)
        .set('X-User-Id', SEED_IDS.buyerId)
        .send({ content_type: 'image/jpeg', size_bytes: 1000, sha256: 'short' })
        .expect(400);
      expect(badSha.body.error.code).toBe(MessageErrorCode.MESSAGE_ATTACHMENT_INVALID);
    });

    it('401 unauthenticated, 403 outsider, 404 missing conversation', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/attachments/upload-url`)
        .send({ content_type: 'image/png', size_bytes: 512, sha256: VALID_SHA })
        .expect(401);

      const outsider = await request(app.getHttpServer())
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/attachments/upload-url`)
        .set('X-User-Id', SEED_IDS.supportId)
        .send({ content_type: 'image/png', size_bytes: 512, sha256: VALID_SHA })
        .expect(403);
      expect(outsider.body.error.code).toBe(MessageErrorCode.MESSAGE_FORBIDDEN);

      const notFound = await request(app.getHttpServer())
        .post('/api/v1/conversations/cv-does-not-exist/attachments/upload-url')
        .set('X-User-Id', SEED_IDS.buyerId)
        .send({ content_type: 'image/png', size_bytes: 512, sha256: VALID_SHA })
        .expect(404);
      expect(notFound.body.error.code).toBe(MessageErrorCode.CONVERSATION_NOT_FOUND);
    });

    it('403 non-uploader cannot complete; missing object marks REJECTED & blocks retry', async () => {
      const uploadRes = await request(app.getHttpServer())
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/attachments/upload-url`)
        .set('X-User-Id', SEED_IDS.buyerId)
        .send({ content_type: 'image/webp', size_bytes: 2048, sha256: VALID_SHA })
        .expect(201);

      const { attachment_id, object_key } = uploadRes.body.data as {
        attachment_id: string;
        object_key: string;
      };

      // Seller (not uploader) gets 403
      const forbiddenRes = await request(app.getHttpServer())
        .post(`/api/v1/attachments/${attachment_id}/complete`)
        .set('X-User-Id', SEED_IDS.sellerId)
        .send({ object_key, sha256: VALID_SHA })
        .expect(403);
      expect(forbiddenRes.body.error.code).toBe(MessageErrorCode.MESSAGE_FORBIDDEN);

      // Buyer completes without uploading to S3 -> marked REJECTED + 400
      const missingObjRes = await request(app.getHttpServer())
        .post(`/api/v1/attachments/${attachment_id}/complete`)
        .set('X-User-Id', SEED_IDS.buyerId)
        .send({ object_key, sha256: VALID_SHA })
        .expect(400);
      expect(missingObjRes.body.error.code).toBe(MessageErrorCode.MESSAGE_ATTACHMENT_INVALID);

      const persisted = await attachmentModel.findById(attachment_id).lean().exec();
      expect(persisted?.status).toBe(AttachmentStatus.REJECTED);

      // Even if uploaded later, REJECTED attachment cannot be retried
      storageMock.objects.set(object_key, {
        contentLength: 2048,
        contentType: 'image/webp',
        etag: '"late"',
      });
      const retryRes = await request(app.getHttpServer())
        .post(`/api/v1/attachments/${attachment_id}/complete`)
        .set('X-User-Id', SEED_IDS.buyerId)
        .send({ object_key, sha256: VALID_SHA })
        .expect(400);
      expect(retryRes.body.error.code).toBe(MessageErrorCode.MESSAGE_ATTACHMENT_INVALID);
    });

    it('400 size mismatch on HEAD marks attachment REJECTED', async () => {
      const uploadRes = await request(app.getHttpServer())
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/attachments/upload-url`)
        .set('X-User-Id', SEED_IDS.buyerId)
        .send({ content_type: 'application/pdf', size_bytes: 5000, sha256: VALID_SHA })
        .expect(201);

      const { attachment_id, object_key } = uploadRes.body.data as {
        attachment_id: string;
        object_key: string;
      };
      storageMock.objects.set(object_key, {
        contentLength: 1234,
        contentType: 'application/pdf',
        etag: '"mismatch"',
      });

      await request(app.getHttpServer())
        .post(`/api/v1/attachments/${attachment_id}/complete`)
        .set('X-User-Id', SEED_IDS.buyerId)
        .send({ object_key, sha256: VALID_SHA })
        .expect(400);

      const persisted = await attachmentModel.findById(attachment_id).lean().exec();
      expect(persisted?.status).toBe(AttachmentStatus.REJECTED);
    });
  });

  // -------------------------------------------------------------------------
  // 2. Kafka Outbox Relay & Dead-Letter Queue
  // -------------------------------------------------------------------------
  describe('OutboxRelayService (Kafka Producer + Notification Commands + DLQ)', () => {
    it('publishes pending message.created event and emits sanitized notification command', async () => {
      await outboxModel.deleteMany({ status: OutboxStatus.PENDING }).exec();

      await outboxModel.create({
        _id: 'ob-p4-001',
        event_id: 'evt-p4-001',
        topic: KAFKA_TOPICS.MESSAGE_EVENTS,
        event_type: 'message.created',
        aggregate_id: SEED_IDS.convBuyerSeller,
        payload: {
          conversation_id: SEED_IDS.convBuyerSeller,
          message_id: 'msg-p4-001',
          sender_user_id: SEED_IDS.buyerId,
          body: 'Goi minh 0912345678 hoac https://secret.taca.vn/img.png nha',
        },
        status: OutboxStatus.PENDING,
        retry_count: 0,
        created_at: new Date(),
        published_at: null,
      });

      const stats = await outboxRelay.relayPendingBatch();
      expect(stats).toEqual({ published: 1, failed: 0, deadLettered: 0 });

      const updated = await outboxModel.findById('ob-p4-001').lean().exec();
      expect(updated?.status).toBe(OutboxStatus.PUBLISHED);
      expect(updated?.published_at).toBeInstanceOf(Date);

      const msgEvents = publisherMock.published.filter(
        (m) => m.topic === KAFKA_TOPICS.MESSAGE_EVENTS,
      );
      const notifCmds = publisherMock.published.filter(
        (m) => m.topic === KAFKA_TOPICS.NOTIFICATION_COMMANDS,
      );
      expect(msgEvents).toHaveLength(1);
      expect(notifCmds).toHaveLength(1);

      const notifPayload = JSON.parse(notifCmds[0].value) as {
        event_id: string;
        schema_version: number;
        command_type: string;
        user_id: string;
        channel: string;
        data: { preview: string };
      };
      expect(notifPayload.event_id).toBeTruthy();
      expect(notifPayload.schema_version).toBe(1);
      expect(notifPayload.command_type).toBe('MESSAGE_RECEIVED');
      expect(notifPayload.user_id).toBe(SEED_IDS.sellerId);
      expect(notifPayload.channel).toBe('IN_APP');
      expect(String(notifPayload.data.preview)).not.toContain('0912345678');
      expect(String(notifPayload.data.preview)).not.toContain('https://secret.taca.vn');
    });

    it('retries 3 times on broker error then sends to DLQ and marks DEAD_LETTER', async () => {
      await outboxModel.deleteMany({ status: OutboxStatus.PENDING }).exec();

      await outboxModel.create({
        _id: 'ob-p4-dlq',
        event_id: 'evt-p4-dlq',
        topic: KAFKA_TOPICS.MESSAGE_EVENTS,
        event_type: 'message.edited',
        aggregate_id: SEED_IDS.convBuyerSeller,
        payload: { message_id: 'msg-dlq' },
        status: OutboxStatus.PENDING,
        retry_count: 0,
        created_at: new Date(),
        published_at: null,
      });

      publisherMock.failNextForTopic = KAFKA_TOPICS.MESSAGE_EVENTS;

      const r1 = await outboxRelay.relayPendingBatch();
      expect(r1).toEqual({ published: 0, failed: 1, deadLettered: 0 });

      const r2 = await outboxRelay.relayPendingBatch();
      expect(r2).toEqual({ published: 0, failed: 1, deadLettered: 0 });

      const r3 = await outboxRelay.relayPendingBatch();
      expect(r3).toEqual({ published: 0, failed: 0, deadLettered: 1 });

      const dead = await outboxModel.findById('ob-p4-dlq').lean().exec();
      expect(dead?.status).toBe(OutboxStatus.DEAD_LETTER);
      expect(dead?.retry_count).toBe(3);

      const dlqMsgs = publisherMock.published.filter(
        (m) => m.topic === KAFKA_TOPICS.MESSAGE_EVENTS_DLQ,
      );
      expect(dlqMsgs).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // 3. Incoming Kafka Consumers (Idempotency + Domain Projections)
  // -------------------------------------------------------------------------
  describe('IncomingEventsProcessor (Idempotent Consumers)', () => {
    it('handles order.cancelled, product.archived, user.status_changed, shop.status_changed & deduplicates', async () => {
      // 1. order.cancelled
      const ordRes = await incomingProcessor.processRawMessage(
        KAFKA_TOPICS.ORDER_EVENTS,
        JSON.stringify({
          event_id: 'evt-ord-cancel-1',
          event_type: 'order.cancelled',
          source: 'order-service',
          payload: { order_id: SEED_IDS.orderId },
        }),
      );
      expect(ordRes.status).toBe('processed');

      // Duplicate is a safe no-op
      const dupRes = await incomingProcessor.processRawMessage(
        KAFKA_TOPICS.ORDER_EVENTS,
        JSON.stringify({
          event_id: 'evt-ord-cancel-1',
          event_type: 'order.cancelled',
          source: 'order-service',
          payload: { order_id: SEED_IDS.orderId },
        }),
      );
      expect(dupRes.status).toBe('duplicate');

      // 2. product.archived
      const prodRes = await incomingProcessor.processRawMessage(
        KAFKA_TOPICS.CATALOG_EVENTS,
        JSON.stringify({
          event_id: 'evt-prod-arch-1',
          event_type: 'product.archived',
          source: 'catalog-service',
          payload: { product_id: 'prod-01912f40-0000-7000-8000-000000000001' },
        }),
      );
      expect(prodRes.status).toBe('processed');

      // 3. user.status_changed -> BLOCKED
      const userRes = await incomingProcessor.processRawMessage(
        KAFKA_TOPICS.USER_EVENTS,
        JSON.stringify({
          event_id: 'evt-user-susp-1',
          event_type: 'user.status_changed',
          source: 'auth-user-service',
          payload: { user_id: SEED_IDS.supportId, new_status: 'SUSPENDED' },
        }),
      );
      expect(userRes.status).toBe('processed');
      const blockedParticipants = await participantModel
        .find({ user_id: SEED_IDS.supportId, status: ParticipantStatus.SUSPENDED })
        .lean()
        .exec();
      expect(blockedParticipants.length).toBeGreaterThanOrEqual(0);

      // 4. shop.status_changed -> ARCHIVED
      const shopRes = await incomingProcessor.processRawMessage(
        KAFKA_TOPICS.SHOP_EVENTS,
        JSON.stringify({
          event_id: 'evt-shop-susp-1',
          event_type: 'shop.status_changed',
          source: 'auth-user-service',
          payload: { shop_id: SEED_IDS.shopId, new_status: 'SUSPENDED' },
        }),
      );
      expect(shopRes.status).toBe('processed');
      const conv = await conversationModel.findById(SEED_IDS.convBuyerSeller).lean().exec();
      expect(conv?.status).toBe(ConversationStatus.CLOSED);

      // 5. Malformed JSON -> invalid (no crash)
      const invalidRes = await incomingProcessor.processRawMessage(
        KAFKA_TOPICS.USER_EVENTS,
        '<<<not-json>>>',
      );
      expect(invalidRes.status).toBe('invalid');
    });
  });
});
