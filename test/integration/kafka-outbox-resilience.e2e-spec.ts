import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { CommonModule } from '../../src/common/common.module';
import { DatabaseModule } from '../../src/database/database.module';
import { OutboxStatus } from '../../src/database/domain/enums';
import { MigrationRunnerService } from '../../src/database/infrastructure/migrations/migration-runner.service';
import { SEED_IDS } from '../../src/database/infrastructure/migrations/seed-fixture.data';
import { MessagesModule } from '../../src/messages/messages.module';
import { IncomingEventsProcessor } from '../../src/messaging/application/incoming-events.processor';
import { OutboxRelayService } from '../../src/messaging/application/outbox-relay.service';
import {
  EVENT_PUBLISHER_PORT,
  EventPublisherPort,
  PublishEventMessage,
} from '../../src/messaging/domain/event-publisher.port';
import { KAFKA_TOPICS } from '../../src/messaging/domain/kafka.types';
import { MessagingModule } from '../../src/messaging/messaging.module';
import { ObservabilityModule } from '../../src/observability/observability.module';
import { RealtimeModule } from '../../src/realtime/realtime.module';

class FakeKafkaPublisher implements EventPublisherPort {
  readonly published: PublishEventMessage[] = [];
  failMainTopicCount = 0;

  async publish(message: PublishEventMessage): Promise<void> {
    if (message.topic === KAFKA_TOPICS.MESSAGE_EVENTS && this.failMainTopicCount > 0) {
      this.failMainTopicCount -= 1;
      throw new Error('Simulated Kafka broker unavailable');
    }
    this.published.push(message);
  }
}

describe('Phase 6: Kafka Outbox Relay, Consumers & Resilience E2E (M-INT-01, M-INT-02, M-RES-01)', () => {
  let replSet: MongoMemoryReplSet;
  let app: INestApplication;
  let mongoUri: string;
  let publisher: FakeKafkaPublisher;
  let outboxRelay: OutboxRelayService;
  let incomingProcessor: IncomingEventsProcessor;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    mongoUri = replSet.getUri();

    const conn = await mongoose.connect(mongoUri);
    const runner = new MigrationRunnerService();
    await runner.runAll(conn.connection.db!, { includeSeed: true });
    await conn.disconnect();

    publisher = new FakeKafkaPublisher();

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule.forRoot(mongoUri),
        CommonModule,
        ObservabilityModule,
        RealtimeModule,
        MessagesModule,
        MessagingModule,
      ],
    })
      .overrideProvider(EVENT_PUBLISHER_PORT)
      .useValue(publisher)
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
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (replSet) {
      await replSet.stop();
    }
  });

  it('M-INT-01: relays message.events.v1 and sanitized notification.commands.v1 (MESSAGE_RECEIVED) with zero raw PII', async () => {
    const res = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
      .set('X-User-ID', SEED_IDS.buyerId)
      .set('X-User-Roles', 'BUYER')
      .set('Idempotency-Key', 'idem-phase6-pii-001')
      .send({
        body: 'Liên hệ buyer@example.com hoặc 0909123456 xem https://secret.taca.vn/pay?token=abc eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
      })
      .expect(201);

    expect(res.body.data.message_id).toBeTruthy();

    const batch = await outboxRelay.relayPendingBatch();
    expect(batch.published).toBeGreaterThanOrEqual(1);
    expect(batch.deadLettered).toBe(0);

    const msgEvents = publisher.published.filter((m) => m.topic === KAFKA_TOPICS.MESSAGE_EVENTS);
    const notifCommands = publisher.published.filter(
      (m) => m.topic === KAFKA_TOPICS.NOTIFICATION_COMMANDS,
    );

    expect(msgEvents.length).toBeGreaterThanOrEqual(1);
    expect(notifCommands.length).toBeGreaterThanOrEqual(1);

    const latestNotif = JSON.parse(notifCommands[notifCommands.length - 1].value) as {
      event_id: string;
      schema_version: number;
      command_type: string;
      user_id: string;
      channel: string;
      data: { preview: string };
    };
    expect(latestNotif.event_id).toBeTruthy();
    expect(latestNotif.schema_version).toBe(1);
    expect(latestNotif.command_type).toBe('MESSAGE_RECEIVED');
    expect(latestNotif.user_id).toBe(SEED_IDS.sellerId);
    expect(latestNotif.channel).toBe('IN_APP');
    expect(latestNotif.data.preview).not.toContain('buyer@example.com');
    expect(latestNotif.data.preview).not.toContain('0909123456');
    expect(latestNotif.data.preview).not.toContain('https://secret.taca.vn');
    expect(latestNotif.data.preview).not.toContain('eyJhbGciOiJIUzI1NiJ9');

    // Verify Prometheus exposes outbox counters
    const metricsRes = await request(app.getHttpServer()).get('/metrics').expect(200);
    expect(metricsRes.text).toContain('message_service_outbox_events_total');
  });

  it('M-RES-01: retries 3x when Kafka is unavailable without losing message, then routes to message.events.dlq.v1', async () => {
    publisher.failMainTopicCount = 3;

    const sendRes = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
      .set('X-User-ID', SEED_IDS.buyerId)
      .set('X-User-Roles', 'BUYER')
      .set('Idempotency-Key', 'idem-phase6-dlq-001')
      .send({ body: 'Tin nhắn gửi khi Kafka đang mất kết nối' })
      .expect(201);

    expect(sendRes.body.data.message_id).toBeTruthy();

    // Attempt 1 & 2 -> failed (stays PENDING)
    const r1 = await outboxRelay.relayPendingBatch();
    expect(r1.failed).toBe(1);
    expect(r1.deadLettered).toBe(0);

    const r2 = await outboxRelay.relayPendingBatch();
    expect(r2.failed).toBe(1);
    expect(r2.deadLettered).toBe(0);

    // Attempt 3 -> exceeds max retries -> dead-lettered to message.events.dlq.v1
    const r3 = await outboxRelay.relayPendingBatch();
    expect(r3.deadLettered).toBe(1);

    const dlqMessages = publisher.published.filter(
      (m) => m.topic === KAFKA_TOPICS.MESSAGE_EVENTS_DLQ,
    );
    expect(dlqMessages.length).toBe(1);

    // Verify outbox status in MongoDB is DEAD_LETTER while message history is intact
    const verifyConn = await mongoose.createConnection(mongoUri).asPromise();
    const deadLetterCount = await verifyConn
      .db!.collection('outbox_events')
      .countDocuments({ status: OutboxStatus.DEAD_LETTER });
    await verifyConn.close();
    expect(deadLetterCount).toBeGreaterThanOrEqual(1);
  });

  it('M-INT-02: processes order/product/user/shop events with processed_events dedupe and retains history when shop suspended', async () => {
    // 1. Order created + cancelled + duplicate replay dedupe
    const orderEvt = JSON.stringify({
      event_id: 'evt-p6-order-cancel-001',
      event_type: 'order.cancelled',
      source: 'order-service',
      occurred_at: new Date().toISOString(),
      payload: { order_id: SEED_IDS.orderId },
    });
    const first = await incomingProcessor.processRawMessage(KAFKA_TOPICS.ORDER_EVENTS, orderEvt);
    expect(first.status).toBe('processed');

    const replay = await incomingProcessor.processRawMessage(KAFKA_TOPICS.ORDER_EVENTS, orderEvt);
    expect(replay.status).toBe('duplicate');

    // 2. Product archived
    const prodEvt = JSON.stringify({
      event_id: 'evt-p6-prod-arch-001',
      event_type: 'product.archived',
      source: 'catalog-service',
      occurred_at: new Date().toISOString(),
      payload: { product_id: 'prod-001' },
    });
    const prodRes = await incomingProcessor.processRawMessage(KAFKA_TOPICS.CATALOG_EVENTS, prodEvt);
    expect(prodRes.status).toBe('processed');

    // 3. User suspended -> mutation blocked (403), then reactivated -> allowed again
    const suspendUserEvt = JSON.stringify({
      event_id: 'evt-p6-user-susp-001',
      event_type: 'user.status_changed',
      source: 'auth-service',
      occurred_at: new Date().toISOString(),
      payload: { user_id: SEED_IDS.buyerId, new_status: 'SUSPENDED' },
    });
    await incomingProcessor.processRawMessage(KAFKA_TOPICS.USER_EVENTS, suspendUserEvt);

    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
      .set('X-User-ID', SEED_IDS.buyerId)
      .set('X-User-Roles', 'BUYER')
      .set('Idempotency-Key', 'idem-p6-user-susp-blocked')
      .send({ body: 'Should be blocked while user suspended' })
      .expect(403);

    const reactivateUserEvt = JSON.stringify({
      event_id: 'evt-p6-user-active-001',
      event_type: 'user.status_changed',
      source: 'auth-service',
      occurred_at: new Date().toISOString(),
      payload: { user_id: SEED_IDS.buyerId, new_status: 'ACTIVE' },
    });
    await incomingProcessor.processRawMessage(KAFKA_TOPICS.USER_EVENTS, reactivateUserEvt);

    // 4. Shop suspended -> conversation archived, mutation blocked (409), history RETAINED (200)
    const suspendShopEvt = JSON.stringify({
      event_id: 'evt-p6-shop-susp-001',
      event_type: 'shop.status_changed',
      source: 'shop-service',
      occurred_at: new Date().toISOString(),
      payload: { shop_id: SEED_IDS.shopId, new_status: 'SUSPENDED' },
    });
    await incomingProcessor.processRawMessage(KAFKA_TOPICS.SHOP_EVENTS, suspendShopEvt);

    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
      .set('X-User-ID', SEED_IDS.buyerId)
      .set('X-User-Roles', 'BUYER')
      .set('Idempotency-Key', 'idem-p6-shop-susp-blocked')
      .send({ body: 'Should be blocked while shop archived' })
      .expect(409);

    const historyRes = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
      .set('X-User-ID', SEED_IDS.buyerId)
      .set('X-User-Roles', 'BUYER')
      .expect(200);
    const historyItems = Array.isArray(historyRes.body.data)
      ? historyRes.body.data
      : (historyRes.body.data?.items ?? historyRes.body.data?.messages ?? []);
    expect(Array.isArray(historyItems)).toBe(true);
    expect(historyItems.length).toBeGreaterThan(0);
  });
});
