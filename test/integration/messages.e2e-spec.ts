import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { WebSocket } from 'ws';
import { CommonModule } from '../../src/common/common.module';
import { MessageErrorCode } from '../../src/common/errors/error-codes';
import { DatabaseModule } from '../../src/database/database.module';
import {
  ConversationStatus,
  MessageDeliveryStatus,
  MessageStatus,
} from '../../src/database/domain/enums';
import { MigrationRunnerService } from '../../src/database/infrastructure/migrations/migration-runner.service';
import { SEED_IDS } from '../../src/database/infrastructure/migrations/seed-fixture.data';
import { MessagesModule } from '../../src/messages/messages.module';
import { RealtimeModule } from '../../src/realtime/realtime.module';

function waitForWsEvent(
  ws: WebSocket,
  expectedEvent: string,
  timeoutMs = 5000,
): Promise<{ event: string; data: Record<string, unknown>; trace_id: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for WS event: ${expectedEvent}`));
    }, timeoutMs);

    const onMessage = (raw: Buffer | string) => {
      const parsed = JSON.parse(raw.toString()) as {
        event: string;
        data: Record<string, unknown>;
        trace_id: string;
      };
      if (parsed.event === expectedEvent) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(parsed);
      }
    };
    ws.on('message', onMessage);
  });
}

describe('Messages REST & WebSocket Integration (Phase 3 — Exhaustive Cases)', () => {
  let replSet: MongoMemoryReplSet;
  let app: INestApplication;
  let mongoUri: string;
  let baseUrl: string;
  let wsUrl: string;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    mongoUri = replSet.getUri('messagedb_msg_test');

    const seedConn = await mongoose.createConnection(mongoUri).asPromise();
    const runner = new MigrationRunnerService();
    await runner.runAll(seedConn.db!, { includeSeed: true });
    await seedConn.close();

    const moduleRef = await Test.createTestingModule({
      imports: [CommonModule, DatabaseModule.forRoot(mongoUri), RealtimeModule, MessagesModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsUrl = `ws://127.0.0.1:${addr.port}/ws/messages`;
  }, 60000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (replSet) {
      await replSet.stop();
    }
  });

  // ---------------------------------------------------------------------------
  // 1. GET /api/v1/conversations/:id/messages — History & Cursor Pagination
  // ---------------------------------------------------------------------------
  describe('GET /api/v1/conversations/:id/messages', () => {
    it('lists seeded messages in ascending order with delivery_status, edited_at, deleted placeholder, and READY attachment', async () => {
      const res = await request(baseUrl)
        .get(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .expect(200);

      expect(res.body.data).toHaveLength(4);
      expect(res.body.meta.has_more).toBe(false);
      expect(res.body.meta.next_after_sequence).toBe(4);

      const [m1, m2, m3, m4] = res.body.data;
      expect(m1.sequence).toBe(1);
      expect(m1.moderation_status).toBe(MessageStatus.ACCEPTED);
      expect(m1.delivery_status).toBe(MessageDeliveryStatus.READ);

      // m2 sent by seller -> viewer is buyer -> delivery_status MUST be null
      expect(m2.sequence).toBe(2);
      expect(m2.moderation_status).toBe(MessageStatus.EDITED);
      expect(m2.edited_at).toBeTruthy();
      expect(m2.delivery_status).toBeNull();

      // m3 is soft-deleted
      expect(m3.sequence).toBe(3);
      expect(m3.deleted).toBe(true);
      expect(m3.body).toBeNull();
      expect(m3.moderation_status).toBe(MessageStatus.DELETED);

      // m4 has READY attachment
      expect(m4.sequence).toBe(4);
      expect(m4.attachments).toHaveLength(1);
      expect(m4.attachments[0].attachment_id).toBe(SEED_IDS.attReady);
      expect(m4.attachments[0].url).toContain('https://cdn.taca.vn/');
    });

    it('supports forward cursor (after_sequence) and backward cursor (before_sequence)', async () => {
      const fwd = await request(baseUrl)
        .get(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages?after_sequence=1&limit=2`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .expect(200);

      expect(fwd.body.data.map((m: { sequence: number }) => m.sequence)).toEqual([2, 3]);
      expect(fwd.body.meta.has_more).toBe(true);
      expect(fwd.body.meta.next_after_sequence).toBe(3);

      const bwd = await request(baseUrl)
        .get(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages?before_sequence=4&limit=2`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .expect(200);

      expect(bwd.body.data.map((m: { sequence: number }) => m.sequence)).toEqual([2, 3]);
      expect(bwd.body.meta.has_more).toBe(true);
    });

    it('rejects invalid cursor range, limit>100, outsider 403, missing 404, and unauth 401', async () => {
      await request(baseUrl)
        .get(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .expect(401);

      await request(baseUrl)
        .get(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', 'usr-outsider-999')
        .expect(403);

      await request(baseUrl)
        .get('/api/v1/conversations/cv-missing-999/messages')
        .set('X-User-ID', SEED_IDS.buyerId)
        .expect(404);

      const badRange = await request(baseUrl)
        .get(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages?after_sequence=5&before_sequence=3`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .expect(400);
      expect(badRange.body.error.code).toBe(MessageErrorCode.MESSAGE_INVALID_INPUT);

      const badLimit = await request(baseUrl)
        .get(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages?limit=101`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .expect(400);
      expect(badLimit.body.error.code).toBe(MessageErrorCode.MESSAGE_INVALID_INPUT);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. POST /api/v1/conversations/:id/messages — Send, Idempotency & Validation
  // ---------------------------------------------------------------------------
  describe('POST /api/v1/conversations/:id/messages', () => {
    let sentMessageId: string;

    it('sends message atomically (201), deduplicates identical Idempotency-Key (200), and rejects payload conflict (409)', async () => {
      const sendRes = await request(baseUrl)
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .set('Idempotency-Key', 'idem-e2e-send-001')
        .send({
          client_message_id: 'tmp-client-001',
          body: 'Shop ơi kiểm tra giúp mình đơn giao hôm nay nhé!',
        })
        .expect(201);

      sentMessageId = sendRes.body.data.message_id;
      expect(sentMessageId).toMatch(/^msg-/);
      expect(sendRes.body.data.sequence).toBe(5);
      expect(sendRes.body.data.client_message_id).toBe('tmp-client-001');
      expect(sendRes.body.data.delivery_status).toBe(MessageDeliveryStatus.SENT);
      expect(sendRes.body.data.moderation_status).toBe(MessageStatus.ACCEPTED);

      // Retry with same Idempotency-Key and same payload -> 200 with SAME message_id & sequence
      const retryRes = await request(baseUrl)
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .set('Idempotency-Key', 'idem-e2e-send-001')
        .send({
          client_message_id: 'tmp-client-001',
          body: 'Shop ơi kiểm tra giúp mình đơn giao hôm nay nhé!',
        })
        .expect(200);
      expect(retryRes.body.data.message_id).toBe(sentMessageId);
      expect(retryRes.body.data.sequence).toBe(5);

      // Retry with same Idempotency-Key but DIFFERENT payload -> 409 MESSAGE_IDEMPOTENCY_CONFLICT
      const conflictRes = await request(baseUrl)
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .set('Idempotency-Key', 'idem-e2e-send-001')
        .send({ body: 'Nội dung khác hoàn toàn' })
        .expect(409);
      expect(conflictRes.body.error.code).toBe(MessageErrorCode.MESSAGE_IDEMPOTENCY_CONFLICT);
    });

    it('rejects missing Idempotency-Key, empty message, non-READY attachments, >6 attachments, and CLOSED conversation', async () => {
      // Missing Idempotency-Key
      await request(baseUrl)
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .send({ body: 'No key' })
        .expect(400);

      // Empty body & no attachments
      await request(baseUrl)
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .set('Idempotency-Key', 'idem-empty-01')
        .send({ body: '   ' })
        .expect(400);

      // SCANNING attachment -> 400 MESSAGE_ATTACHMENT_INVALID
      const scanRes = await request(baseUrl)
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .set('Idempotency-Key', 'idem-scan-01')
        .send({ attachment_ids: [SEED_IDS.attScanning] })
        .expect(400);
      expect(scanRes.body.error.code).toBe(MessageErrorCode.MESSAGE_ATTACHMENT_INVALID);

      // > 6 attachments -> 409 MESSAGE_ATTACHMENT_LIMIT_EXCEEDED
      const limitRes = await request(baseUrl)
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .set('Idempotency-Key', 'idem-att-limit-01')
        .send({ attachment_ids: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'] })
        .expect(409);
      expect(limitRes.body.error.code).toBe(MessageErrorCode.MESSAGE_ATTACHMENT_LIMIT_EXCEEDED);

      // CLOSED conversation -> 409 CONVERSATION_CLOSED
      const conn = await mongoose.createConnection(mongoUri).asPromise();
      await conn.db!.collection('conversations').updateOne(
        { _id: SEED_IDS.convArchived as never },
        { $set: { status: ConversationStatus.CLOSED } },
      );
      await conn.close();

      const closedRes = await request(baseUrl)
        .post(`/api/v1/conversations/${SEED_IDS.convArchived}/messages`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .set('Idempotency-Key', 'idem-closed-01')
        .send({ body: 'Should fail on closed' })
        .expect(409);
      expect(closedRes.body.error.code).toBe(MessageErrorCode.CONVERSATION_CLOSED);
    });
  });

  // ---------------------------------------------------------------------------
  // 3. PATCH & DELETE /api/v1/messages/:id — Edit Window, Optimistic Lock & Soft Delete
  // ---------------------------------------------------------------------------
  describe('PATCH & DELETE /api/v1/messages/:id', () => {
    it('edits within 15-min window, enforces version lock & sender ownership, then soft-deletes', async () => {
      const sendRes = await request(baseUrl)
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .set('Idempotency-Key', 'idem-edit-target-01')
        .send({ body: 'Tin nhắn ban đầu' })
        .expect(201);

      const msgId = sendRes.body.data.message_id;

      // Non-sender cannot edit -> 403
      await request(baseUrl)
        .patch(`/api/v1/messages/${msgId}`)
        .set('X-User-ID', SEED_IDS.sellerId)
        .send({ version: 1, body: 'Seller hack' })
        .expect(403);

      // Wrong version -> 409 MESSAGE_VERSION_CONFLICT
      const badVer = await request(baseUrl)
        .patch(`/api/v1/messages/${msgId}`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .send({ version: 99, body: 'Wrong version' })
        .expect(409);
      expect(badVer.body.error.code).toBe(MessageErrorCode.MESSAGE_VERSION_CONFLICT);

      // Valid edit -> 200, version=2, moderation_status=EDITED
      const editRes = await request(baseUrl)
        .patch(`/api/v1/messages/${msgId}`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .send({ version: 1, body: 'Tin nhắn đã chỉnh sửa chuẩn' })
        .expect(200);
      expect(editRes.body.data.version).toBe(2);
      expect(editRes.body.data.moderation_status).toBe(MessageStatus.EDITED);
      expect(editRes.body.data.edited_at).toBeTruthy();

      // Soft delete with stale version=1 -> 409
      await request(baseUrl)
        .delete(`/api/v1/messages/${msgId}`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .send({ version: 1 })
        .expect(409);

      // Soft delete with current version=2 -> 200, deleted=true, body=null
      const delRes = await request(baseUrl)
        .delete(`/api/v1/messages/${msgId}`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .send({ version: 2 })
        .expect(200);
      expect(delRes.body.data.deleted).toBe(true);
      expect(delRes.body.data.body).toBeNull();
      expect(delRes.body.data.version).toBe(3);

      // Missing message -> 404
      await request(baseUrl)
        .delete('/api/v1/messages/msg-missing-999')
        .set('X-User-ID', SEED_IDS.buyerId)
        .send({ version: 1 })
        .expect(404);
    });

    it('rejects editing a message older than 15 minutes with 409 MESSAGE_EDIT_EXPIRED', async () => {
      // Seed message msg-seed-01 was created at 2026-12-19T12:00:00Z (older than 15 mins)
      const res = await request(baseUrl)
        .patch('/api/v1/messages/msg-seed-01')
        .set('X-User-ID', SEED_IDS.buyerId)
        .send({ version: 1, body: 'Too late to edit' })
        .expect(409);

      expect(res.body.error.code).toBe(MessageErrorCode.MESSAGE_EDIT_EXPIRED);
    });
  });

  // ---------------------------------------------------------------------------
  // 4. PATCH /api/v1/conversations/:id/read — Monotonic ReadState
  // ---------------------------------------------------------------------------
  describe('PATCH /api/v1/conversations/:id/read', () => {
    it('advances cursors monotonically and auto-raises delivered_sequence >= last_read_sequence', async () => {
      const res = await request(baseUrl)
        .patch(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/read`)
        .set('X-User-ID', SEED_IDS.sellerId)
        .send({ last_read_sequence: 6 })
        .expect(200);

      expect(res.body.data.last_read_sequence).toBe(6);
      expect(res.body.data.delivered_sequence).toBe(6);
      expect(res.body.data.unread_count).toBe(0);

      // Attempt to regress cursor -> stays at 6
      const reg = await request(baseUrl)
        .patch(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/read`)
        .set('X-User-ID', SEED_IDS.sellerId)
        .send({ last_read_sequence: 2, delivered_sequence: 2 })
        .expect(200);

      expect(reg.body.data.last_read_sequence).toBe(6);
      expect(reg.body.data.delivered_sequence).toBe(6);

      // Empty body -> 400
      await request(baseUrl)
        .patch(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/read`)
        .set('X-User-ID', SEED_IDS.sellerId)
        .send({})
        .expect(400);
    });
  });

  // ---------------------------------------------------------------------------
  // 5. WebSocket /ws/messages — Handshake Auth, Join, Send, Typing, Read, Sync
  // ---------------------------------------------------------------------------
  describe('WebSocket /ws/messages', () => {
    it('rejects unauthenticated WS handshake with 401', async () => {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        ws.on('unexpected-response', (_req, res) => {
          expect(res.statusCode).toBe(401);
          resolve();
        });
        ws.on('open', () => {
          ws.close();
          reject(new Error('Expected 401 rejection on unauthenticated WS upgrade'));
        });
        ws.on('error', () => {
          // handled by unexpected-response
        });
      });
    });

    it('streams message.created, message.typing, message.read, and conversation.sync between Buyer and Seller', async () => {
      const buyerWs = new WebSocket(wsUrl, {
        headers: { 'X-User-ID': SEED_IDS.buyerId, 'X-User-Roles': 'BUYER' },
      });
      const sellerWs = new WebSocket(wsUrl, ['bearer', `dev.${SEED_IDS.sellerId}`]);

      await Promise.all([
        new Promise<void>((res) => buyerWs.once('open', () => res())),
        new Promise<void>((res) => sellerWs.once('open', () => res())),
      ]);

      try {
        // Both join conversation
        const pBuyerJoin = waitForWsEvent(buyerWs, 'conversation.join');
        const pSellerJoin = waitForWsEvent(sellerWs, 'conversation.join');
        buyerWs.send(
          JSON.stringify({
            event: 'conversation.join',
            data: { conversation_id: SEED_IDS.convBuyerSeller },
          }),
        );
        sellerWs.send(
          JSON.stringify({
            event: 'conversation.join',
            data: { conversation_id: SEED_IDS.convBuyerSeller },
          }),
        );
        await Promise.all([pBuyerJoin, pSellerJoin]);

        // Buyer sends message over WS -> Buyer gets message.ack, Seller gets message.created
        const pAck = waitForWsEvent(buyerWs, 'message.ack');
        const pCreated = waitForWsEvent(sellerWs, 'message.created');
        buyerWs.send(
          JSON.stringify({
            event: 'message.send',
            data: {
              conversation_id: SEED_IDS.convBuyerSeller,
              idempotency_key: 'idem-ws-e2e-001',
              client_message_id: 'ws-tmp-001',
              body: 'Tin nhắn realtime qua WebSocket!',
            },
          }),
        );
        const [ackEv, createdEv] = await Promise.all([pAck, pCreated]);
        expect(ackEv.data.body).toBe('Tin nhắn realtime qua WebSocket!');
        expect(createdEv.data.body).toBe('Tin nhắn realtime qua WebSocket!');
        expect(createdEv.data.delivery_status).toBeNull();

        // Seller typing -> Buyer receives message.typing
        const pTyping = waitForWsEvent(buyerWs, 'message.typing');
        sellerWs.send(
          JSON.stringify({
            event: 'message.typing',
            data: { conversation_id: SEED_IDS.convBuyerSeller, is_typing: true },
          }),
        );
        const typingEv = await pTyping;
        expect(typingEv.data.user_id).toBe(SEED_IDS.sellerId);
        expect(typingEv.data.is_typing).toBe(true);

        // Seller syncs missed messages after_sequence=5
        const pSync = waitForWsEvent(sellerWs, 'conversation.sync');
        sellerWs.send(
          JSON.stringify({
            event: 'conversation.sync',
            data: { conversation_id: SEED_IDS.convBuyerSeller, after_sequence: 5, limit: 10 },
          }),
        );
        const syncEv = await pSync;
        expect(Array.isArray(syncEv.data.messages)).toBe(true);
        expect((syncEv.data.messages as unknown[]).length).toBeGreaterThanOrEqual(2);
      } finally {
        buyerWs.close();
        sellerWs.close();
      }
    });
  });
});
