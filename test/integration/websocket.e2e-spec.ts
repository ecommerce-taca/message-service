import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { WebSocket } from 'ws';
import { CommonModule } from '../../src/common/common.module';
import { MessageErrorCode } from '../../src/common/errors/error-codes';
import { DatabaseModule } from '../../src/database/database.module';
import { MigrationRunnerService } from '../../src/database/infrastructure/migrations/migration-runner.service';
import { SEED_IDS } from '../../src/database/infrastructure/migrations/seed-fixture.data';
import { MessagesModule } from '../../src/messages/messages.module';
import { RealtimeModule } from '../../src/realtime/realtime.module';

function createTestJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.test-signature`;
}

function waitForEvent(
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

function openWs(url: string, protocols?: string[]): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = protocols ? new WebSocket(url, protocols) : new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', (err) => reject(err));
  });
}

function expectWsRejected(url: string, protocols?: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = protocols ? new WebSocket(url, protocols) : new WebSocket(url);
    ws.once('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0);
    });
    ws.once('open', () => {
      ws.close();
      reject(new Error('Expected WebSocket upgrade to be rejected, but it opened'));
    });
    ws.once('error', () => {
      // Handled via unexpected-response
    });
  });
}

describe('WebSocket Realtime Gateway E2E (M-WS-01 to M-WS-06 and Flood Protection)', () => {
  let replSet: MongoMemoryReplSet;
  let app: INestApplication;
  let mongoUri: string;
  let baseUrl: string;
  let wsUrl: string;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    mongoUri = replSet.getUri();

    const conn = await mongoose.connect(mongoUri);
    const runner = new MigrationRunnerService();
    await runner.runAll(conn.connection.db!, { includeSeed: true });
    await conn.disconnect();

    const moduleRef = await Test.createTestingModule({
      imports: [DatabaseModule.forRoot(mongoUri), CommonModule, RealtimeModule, MessagesModule],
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
    await app.listen(0);
    const address = app.getHttpServer().address() as { port: number };
    baseUrl = `http://127.0.0.1:${address.port}`;
    wsUrl = `ws://127.0.0.1:${address.port}/ws/messages`;
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (replSet) {
      await replSet.stop();
    }
  });

  it('M-WS-03: upgrades 101 via Sec-WebSocket-Protocol: bearer, <jwt> and responds to ping/pong', async () => {
    const validJwt = createTestJwt({
      sub: SEED_IDS.buyerId,
      roles: ['BUYER'],
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const ws = await openWs(wsUrl, ['bearer', validJwt]);
    try {
      const pongPromise = waitForEvent(ws, 'pong');
      ws.send(JSON.stringify({ event: 'ping', data: {} }));
      const pong = await pongPromise;
      expect(pong.event).toBe('pong');
      expect(pong.trace_id).toBeTruthy();
    } finally {
      ws.close();
    }
  });

  it('M-WS-04: rejects missing/invalid token before upgrade and allows ?access_token= fallback', async () => {
    const statusMissing = await expectWsRejected(wsUrl);
    expect(statusMissing).toBe(401);

    const statusInvalid = await expectWsRejected(`${wsUrl}?access_token=invalid-token`);
    expect(statusInvalid).toBe(401);

    const validJwt = createTestJwt({
      sub: SEED_IDS.buyerId,
      roles: ['BUYER'],
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const ws = await openWs(`${wsUrl}?access_token=${validJwt}`);
    try {
      expect(ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      ws.close();
    }
  });

  it('M-WS-05: rejects expired JWT token on handshake', async () => {
    const expiredJwt = createTestJwt({
      sub: SEED_IDS.buyerId,
      roles: ['BUYER'],
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    const status = await expectWsRejected(wsUrl, ['bearer', expiredJwt]);
    expect(status).toBe(401);
  });

  it('M-WS-01 & M-WS-02: join, send, typing, leave, and recover missed messages via REST cursor & conversation.sync', async () => {
    const buyerWs = await openWs(`${wsUrl}?access_token=dev:${SEED_IDS.buyerId}`);
    const sellerWs = await openWs(`${wsUrl}?access_token=dev:${SEED_IDS.sellerId}`);

    try {
      // Join room
      const buyerJoin = waitForEvent(buyerWs, 'conversation.join');
      buyerWs.send(
        JSON.stringify({
          event: 'conversation.join',
          data: { conversation_id: SEED_IDS.convBuyerSeller },
        }),
      );
      await buyerJoin;

      const sellerJoin = waitForEvent(sellerWs, 'conversation.join');
      sellerWs.send(
        JSON.stringify({
          event: 'conversation.join',
          data: { conversation_id: SEED_IDS.convBuyerSeller },
        }),
      );
      await sellerJoin;

      // Typing indicator
      const typingPromise = waitForEvent(sellerWs, 'message.typing');
      buyerWs.send(
        JSON.stringify({
          event: 'message.typing',
          data: { conversation_id: SEED_IDS.convBuyerSeller, is_typing: true },
        }),
      );
      const typingEvt = await typingPromise;
      expect(typingEvt.data.user_id).toBe(SEED_IDS.buyerId);

      // Send message over WS -> Seller receives realtime message.created
      const sellerCreated = waitForEvent(sellerWs, 'message.created');
      buyerWs.send(
        JSON.stringify({
          event: 'message.send',
          data: {
            conversation_id: SEED_IDS.convBuyerSeller,
            body: 'WS E2E realtime message 1',
            idempotency_key: 'idem-ws-suite-001',
          },
        }),
      );
      const msg1 = await sellerCreated;
      const seq1 = Number(msg1.data.sequence);
      expect(seq1).toBeGreaterThan(0);

      // Seller leaves / disconnects, Buyer sends another message while Seller is offline
      const leavePromise = waitForEvent(sellerWs, 'conversation.left');
      sellerWs.send(
        JSON.stringify({
          event: 'conversation.leave',
          data: { conversation_id: SEED_IDS.convBuyerSeller },
        }),
      );
      await leavePromise;
      sellerWs.close();

      await request(baseUrl)
        .post(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .set('X-User-ID', SEED_IDS.buyerId)
        .set('X-User-Roles', 'BUYER')
        .set('Idempotency-Key', 'idem-ws-suite-offline-002')
        .send({ body: 'Sent while seller offline' })
        .expect(201);

      // M-WS-02: Seller recovers missed message via REST cursor after_sequence
      const restRecover = await request(baseUrl)
        .get(`/api/v1/conversations/${SEED_IDS.convBuyerSeller}/messages`)
        .query({ after_sequence: seq1, limit: 20 })
        .set('X-User-ID', SEED_IDS.sellerId)
        .set('X-User-Roles', 'SELLER')
        .expect(200);

      const rawItems = (
        Array.isArray(restRecover.body.data)
          ? restRecover.body.data
          : (restRecover.body.data?.items ?? restRecover.body.data?.messages ?? [])
      ) as Array<{ body: string }>;
      const recoveredBodies = rawItems.map((m) => m.body);
      expect(recoveredBodies).toContain('Sent while seller offline');

      // Also verify WS conversation.sync recovery
      const sellerReconnected = await openWs(`${wsUrl}?access_token=dev:${SEED_IDS.sellerId}`);
      try {
        const syncPromise = waitForEvent(sellerReconnected, 'conversation.sync');
        sellerReconnected.send(
          JSON.stringify({
            event: 'conversation.sync',
            data: {
              conversation_id: SEED_IDS.convBuyerSeller,
              after_sequence: seq1,
              limit: 20,
            },
          }),
        );
        const synced = await syncPromise;
        const syncedMsgs = synced.data.messages as Array<{ body: string }>;
        expect(syncedMsgs.some((m) => m.body === 'Sent while seller offline')).toBe(true);
      } finally {
        sellerReconnected.close();
      }
    } finally {
      buyerWs.close();
    }
  });

  it('M-WS-06: rejects non-participant message.send with MESSAGE_FORBIDDEN WS error frame', async () => {
    const outsiderWs = await openWs(`${wsUrl}?access_token=dev:usr-outsider-ws-999`);
    try {
      const errPromise = waitForEvent(outsiderWs, 'error');
      outsiderWs.send(
        JSON.stringify({
          event: 'message.send',
          data: {
            conversation_id: SEED_IDS.convBuyerSeller,
            body: 'Unauthorized send attempt',
            idempotency_key: 'idem-ws-outsider-001',
          },
        }),
      );
      const errEvt = await errPromise;
      expect(errEvt.data.code).toBe(MessageErrorCode.MESSAGE_FORBIDDEN);
      expect(errEvt.trace_id).toBeTruthy();
    } finally {
      outsiderWs.close();
    }
  });

  it('M-SEC-02: enforces WebSocket flood rate limit (> 60 events/min/conn)', async () => {
    const ws = await openWs(`${wsUrl}?access_token=dev:${SEED_IDS.buyerId}`);
    try {
      const rateLimitedPromise = waitForEvent(ws, 'error', 6000);
      for (let i = 0; i < 65; i += 1) {
        ws.send(JSON.stringify({ event: 'ping', data: {} }));
      }
      const errEvt = await rateLimitedPromise;
      expect(errEvt.data.code).toBe(MessageErrorCode.MESSAGE_RATE_LIMITED);
    } finally {
      ws.close();
    }
  });
});
