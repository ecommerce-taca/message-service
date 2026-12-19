import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { CommonModule } from '../../src/common/common.module';
import { MessageErrorCode } from '../../src/common/errors/error-codes';
import { ConversationsModule } from '../../src/conversations/conversations.module';
import { DatabaseModule } from '../../src/database/database.module';
import { ConversationStatus, ConversationType } from '../../src/database/domain/enums';
import { MigrationRunnerService } from '../../src/database/infrastructure/migrations/migration-runner.service';
import { SEED_IDS } from '../../src/database/infrastructure/migrations/seed-fixture.data';

describe('Conversations REST API Integration (Phase 2)', () => {
  let replSet: MongoMemoryReplSet;
  let app: INestApplication;
  let mongoUri: string;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    mongoUri = replSet.getUri('messagedb_conv_test');

    // Run Phase 1 migrations + seed fixture
    const seedConn = await mongoose.connect(mongoUri);
    const runner = new MigrationRunnerService();
    await runner.runAll(seedConn.connection.db!, { includeSeed: true });
    await mongoose.disconnect();

    const moduleRef = await Test.createTestingModule({
      imports: [CommonModule, DatabaseModule.forRoot(mongoUri), ConversationsModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  }, 60000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (replSet) {
      await replSet.stop();
    }
  });

  it('rejects unauthenticated requests with 401 MESSAGE_UNAUTHENTICATED', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/conversations')
      .expect(401);

    expect(res.body.error.code).toBe(MessageErrorCode.MESSAGE_UNAUTHENTICATED);
    expect(res.body.error.trace_id).toMatch(/^[0-9a-f]{32}$/);
  });

  it('GET /api/v1/conversations lists actor conversations with pagination, unread_count, and PII-free participants', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/conversations?status=ACTIVE&page=1&size=10')
      .set('X-User-ID', SEED_IDS.buyerId)
      .set('X-User-Roles', 'BUYER')
      .expect(200);

    expect(res.body.meta).toEqual({
      request_id: expect.any(String),
      page: 1,
      size: 10,
      total: 3,
      total_pages: 1,
    });
    expect(res.body.data).toHaveLength(3);

    const buyerSeller = res.body.data.find(
      (c: { conversation_id: string }) => c.conversation_id === SEED_IDS.convBuyerSeller,
    );
    expect(buyerSeller).toBeDefined();
    expect(buyerSeller.type).toBe(ConversationType.BUYER_SELLER);
    expect(buyerSeller.status).toBe(ConversationStatus.ACTIVE);
    expect(buyerSeller.shop).toEqual({
      shop_id: SEED_IDS.shopId,
      shop_name: 'Cửa hàng mẫu Taca',
      logo_url: null,
    });
    expect(buyerSeller.participants.length).toBeGreaterThanOrEqual(2);
    for (const p of buyerSeller.participants) {
      expect(Object.keys(p).sort()).toEqual(['display_name', 'role', 'user_id']);
    }
    expect(typeof buyerSeller.unread_count).toBe('number');
  });

  it('GET /api/v1/conversations/:id returns detail for authorized participant and 403 for outsider', async () => {
    const okRes = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}`)
      .set('X-User-ID', SEED_IDS.buyerId)
      .expect(200);

    expect(okRes.body.data.conversation_id).toBe(SEED_IDS.convBuyerSeller);
    expect(okRes.body.meta.request_id).toBeTruthy();

    const forbiddenRes = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}`)
      .set('X-User-ID', 'usr-outsider-999')
      .set('X-User-Roles', 'BUYER')
      .expect(403);

    expect(forbiddenRes.body.error.code).toBe(MessageErrorCode.MESSAGE_FORBIDDEN);

    // Support scope can view
    const supportRes = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}`)
      .set('X-User-ID', 'usr-support-audit')
      .set('X-User-Roles', 'SUPPORT_AGENT')
      .expect(200);
    expect(supportRes.body.data.conversation_id).toBe(SEED_IDS.convBuyerSeller);
  });

  it('GET /api/v1/conversations/:id returns 404 CONVERSATION_NOT_FOUND for missing thread', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/conversations/cv-does-not-exist-999')
      .set('X-User-ID', SEED_IDS.buyerId)
      .expect(404);

    expect(res.body.error.code).toBe(MessageErrorCode.CONVERSATION_NOT_FOUND);
  });

  it('POST /api/v1/conversations creates new thread atomically with outbox event and deduplicates deterministically', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/conversations')
      .set('X-User-ID', 'usr-new-buyer-01')
      .set('X-User-Roles', 'BUYER')
      .set('Idempotency-Key', 'idem-conv-create-001')
      .send({
        type: ConversationType.BUYER_SELLER,
        participant_user_ids: ['usr-new-seller-01'],
        shop_id: 'shop-new-01',
        shop_name: 'Shop Test Phase 2',
      })
      .expect(201);

    const createdId = createRes.body.data.conversation_id;
    expect(createdId).toMatch(/^cv-/);
    expect(createRes.body.data.participants).toHaveLength(2);
    expect(createRes.body.data.unread_count).toBe(0);

    // Retry with same participants (including actor explicitly) returns 200 and SAME conversation_id
    const dupRes = await request(app.getHttpServer())
      .post('/api/v1/conversations')
      .set('X-User-ID', 'usr-new-buyer-01')
      .set('X-User-Roles', 'BUYER')
      .set('Idempotency-Key', 'idem-conv-create-002')
      .send({
        type: ConversationType.BUYER_SELLER,
        participant_user_ids: ['usr-new-buyer-01', 'usr-new-seller-01'],
        shop_id: 'shop-new-01',
      })
      .expect(200);

    expect(dupRes.body.data.conversation_id).toBe(createdId);

    // Verify outbox_events row was persisted atomically
    const verifyConn = await mongoose.connect(mongoUri);
    const outboxCount = await verifyConn.connection.db!
      .collection('outbox_events')
      .countDocuments({ aggregate_id: createdId, event_type: 'conversation.created' });
    await mongoose.disconnect();
    expect(outboxCount).toBe(1);
  });

  it('POST /api/v1/conversations returns 400 MESSAGE_INVALID_INPUT when shop_id is missing for BUYER_SELLER', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/conversations')
      .set('X-User-ID', 'usr-new-buyer-02')
      .send({
        type: ConversationType.BUYER_SELLER,
        participant_user_ids: ['usr-new-seller-02'],
      })
      .expect(400);

    expect(res.body.error.code).toBe(MessageErrorCode.MESSAGE_INVALID_INPUT);
  });
});
