import { IncomingMessage } from 'node:http';
import { MessageErrorCode } from '../../src/common/errors/error-codes';
import { ConversationStatus, MessageStatus } from '../../src/database/domain/enums';
import {
  ATTACHMENT_ONLY_PREVIEW,
  DELETED_MESSAGE_PREVIEW,
  assertCanDeleteMessage,
  assertCanEditMessage,
  assertConversationWritable,
  buildMessagePreview,
  computeIdempotencyPayloadHash,
  computeMonotonicReadCursors,
  sanitizeMessageBody,
  validateMessagePayload,
} from '../../src/messages/domain/message-policy';
import { resolveWsHandshakeActor } from '../../src/messages/presentation/messages-ws.gateway';
import { InMemoryRealtimeHub } from '../../src/realtime/infrastructure/in-memory-realtime-hub';

describe('Message Domain Policy & Realtime Hub (Unit)', () => {
  it('validates message payload and computes order-independent idempotency hash', () => {
    const a = validateMessagePayload({
      body: '  Xin chào shop  ',
      attachmentIds: ['att-2', 'att-1', 'att-2'],
      maxLength: 5000,
      maxAttachments: 6,
    });
    const b = computeIdempotencyPayloadHash({
      body: 'Xin chào shop',
      attachmentIds: ['att-1', 'att-2'],
    });
    expect(a.body).toBe('Xin chào shop');
    expect(a.attachmentIds).toEqual(['att-2', 'att-1']);
    expect(a.payloadHash).toBe(b);

    expect(() =>
      validateMessagePayload({ body: '   ', attachmentIds: [], maxLength: 5000, maxAttachments: 6 }),
    ).toThrow(expect.objectContaining({ code: MessageErrorCode.MESSAGE_INVALID_INPUT }));

    expect(() =>
      validateMessagePayload({ body: 'a'.repeat(5001), maxLength: 5000, maxAttachments: 6 }),
    ).toThrow(expect.objectContaining({ code: MessageErrorCode.MESSAGE_INVALID_INPUT }));

    expect(() =>
      validateMessagePayload({
        attachmentIds: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'],
        maxLength: 5000,
        maxAttachments: 6,
      }),
    ).toThrow(expect.objectContaining({ code: MessageErrorCode.MESSAGE_ATTACHMENT_LIMIT_EXCEEDED }));
  });

  it('blocks writes to CLOSED or BLOCKED conversations', () => {
    expect(() => assertConversationWritable('cv-1', ConversationStatus.ACTIVE)).not.toThrow();
    expect(() => assertConversationWritable('cv-1', ConversationStatus.ARCHIVED)).not.toThrow();
    expect(() => assertConversationWritable('cv-1', ConversationStatus.CLOSED)).toThrow(
      expect.objectContaining({ code: MessageErrorCode.CONVERSATION_CLOSED }),
    );
    expect(() => assertConversationWritable('cv-1', ConversationStatus.BLOCKED)).toThrow(
      expect.objectContaining({ code: MessageErrorCode.CONVERSATION_CLOSED }),
    );
  });

  it('enforces sender, 15-minute edit window, and optimistic lock version on edit/delete', () => {
    const createdAt = new Date('2026-12-19T12:00:00.000Z');
    const withinWindow = new Date('2026-12-19T12:10:00.000Z');
    const expired = new Date('2026-12-19T12:16:00.000Z');

    expect(() =>
      assertCanEditMessage({
        senderId: 'u1',
        actorUserId: 'u1',
        status: MessageStatus.ACCEPTED,
        currentVersion: 1,
        expectedVersion: 1,
        createdAt,
        now: withinWindow,
        editWindowMinutes: 15,
      }),
    ).not.toThrow();

    expect(() =>
      assertCanEditMessage({
        senderId: 'u1',
        actorUserId: 'u2',
        status: MessageStatus.ACCEPTED,
        currentVersion: 1,
        expectedVersion: 1,
        createdAt,
        now: withinWindow,
        editWindowMinutes: 15,
      }),
    ).toThrow(expect.objectContaining({ code: MessageErrorCode.MESSAGE_FORBIDDEN }));

    expect(() =>
      assertCanEditMessage({
        senderId: 'u1',
        actorUserId: 'u1',
        status: MessageStatus.ACCEPTED,
        currentVersion: 1,
        expectedVersion: 1,
        createdAt,
        now: expired,
        editWindowMinutes: 15,
      }),
    ).toThrow(expect.objectContaining({ code: MessageErrorCode.MESSAGE_EDIT_EXPIRED }));

    expect(() =>
      assertCanEditMessage({
        senderId: 'u1',
        actorUserId: 'u1',
        status: MessageStatus.ACCEPTED,
        currentVersion: 2,
        expectedVersion: 1,
        createdAt,
        now: withinWindow,
        editWindowMinutes: 15,
      }),
    ).toThrow(expect.objectContaining({ code: MessageErrorCode.MESSAGE_VERSION_CONFLICT }));

    expect(() =>
      assertCanDeleteMessage({
        senderId: 'u1',
        actorUserId: 'u2',
        currentVersion: 1,
        expectedVersion: 1,
      }),
    ).toThrow(expect.objectContaining({ code: MessageErrorCode.MESSAGE_FORBIDDEN }));

    expect(() =>
      assertCanDeleteMessage({
        senderId: 'u1',
        actorUserId: 'u1',
        currentVersion: 2,
        expectedVersion: 1,
      }),
    ).toThrow(expect.objectContaining({ code: MessageErrorCode.MESSAGE_VERSION_CONFLICT }));
  });

  it('computes monotonic read cursors and preview truncation', () => {
    const res = computeMonotonicReadCursors({
      currentDelivered: 5,
      currentRead: 3,
      requestedRead: 10,
      maxSequence: 12,
    });
    expect(res).toEqual({ deliveredSequence: 10, lastReadSequence: 10, unreadCount: 2 });

    // Regression attempt never decreases
    const reg = computeMonotonicReadCursors({
      currentDelivered: 10,
      currentRead: 10,
      requestedDelivered: 4,
      requestedRead: 2,
      maxSequence: 12,
    });
    expect(reg).toEqual({ deliveredSequence: 10, lastReadSequence: 10, unreadCount: 2 });

    expect(buildMessagePreview(null, 0)).toBe(DELETED_MESSAGE_PREVIEW);
    expect(buildMessagePreview(null, 2)).toBe(ATTACHMENT_ONLY_PREVIEW);
    expect(buildMessagePreview('a'.repeat(150), 0)).toHaveLength(120);
  });

  it('resolves WS handshake actors from headers, Sec-WebSocket-Protocol, or query token', () => {
    const fromHeader = resolveWsHandshakeActor({
      headers: { 'x-user-id': 'usr-1', 'x-user-roles': 'BUYER' },
      url: '/ws/messages',
    } as unknown as IncomingMessage);
    expect(fromHeader?.userId).toBe('usr-1');

    const fromProto = resolveWsHandshakeActor({
      headers: { 'sec-websocket-protocol': 'bearer, dev:usr-proto-2' },
      url: '/ws/messages',
    } as unknown as IncomingMessage);
    expect(fromProto?.userId).toBe('usr-proto-2');

    const fromQuery = resolveWsHandshakeActor({
      headers: {},
      url: '/ws/messages?access_token=dev:usr-query-3',
    } as unknown as IncomingMessage);
    expect(fromQuery?.userId).toBe('usr-query-3');

    const none = resolveWsHandshakeActor({
      headers: {},
      url: '/ws/messages',
    } as unknown as IncomingMessage);
    expect(none).toBeNull();
  });

  it('rejects untrusted WS identity in production', () => {
    const previousEnv = process.env.NODE_ENV;
    const previousToken = process.env.MESSAGE_WS_GATEWAY_TOKEN;
    process.env.NODE_ENV = 'production';
    process.env.MESSAGE_WS_GATEWAY_TOKEN = 'gateway-secret-for-test';
    try {
      const forgedJwt = `x.${Buffer.from(JSON.stringify({ sub: 'attacker' })).toString('base64url')}.x`;
      const request = (headers: Record<string, string>, url = '/ws/messages') =>
        ({ headers, url }) as unknown as IncomingMessage;
      expect(resolveWsHandshakeActor(request({ 'x-user-id': 'attacker' }))).toBeNull();
      expect(resolveWsHandshakeActor(request({ 'sec-websocket-protocol': `bearer, ${forgedJwt}` }))).toBeNull();
      expect(resolveWsHandshakeActor(request({}, '/ws/messages?access_token=dev:attacker'))).toBeNull();
      expect(resolveWsHandshakeActor(request({ 'x-user-id': 'attacker', 'x-message-gateway-token': 'wrong' }))).toBeNull();
      expect(resolveWsHandshakeActor(request({ 'x-user-id': 'buyer-1', 'x-message-gateway-token': 'gateway-secret-for-test' }))?.userId).toBe('buyer-1');
      delete process.env.MESSAGE_WS_GATEWAY_TOKEN;
      expect(resolveWsHandshakeActor(request({ 'x-user-id': 'buyer-1', 'x-message-gateway-token': 'gateway-secret-for-test' }))).toBeNull();
    } finally {
      if (previousEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousEnv;
      if (previousToken === undefined) delete process.env.MESSAGE_WS_GATEWAY_TOKEN;
      else process.env.MESSAGE_WS_GATEWAY_TOKEN = previousToken;
    }
  });

  it('enforces sliding-window socket rate limit in InMemoryRealtimeHub', () => {
    const hub = new InMemoryRealtimeHub();
    const fakeSocket = { readyState: 1, send: jest.fn(), close: jest.fn() } as never;
    hub.registerClient(fakeSocket, 'usr-rl');
    expect(hub.checkRateLimit(fakeSocket, 2, 1000)).toBe(true);
    expect(hub.checkRateLimit(fakeSocket, 2, 2000)).toBe(true);
    expect(hub.checkRateLimit(fakeSocket, 2, 3000)).toBe(false);
    // After 60s window expires, allowed again
    expect(hub.checkRateLimit(fakeSocket, 2, 62_000)).toBe(true);
    hub.joinRoom(fakeSocket, 'conv-1');
    hub.leaveRoom(fakeSocket, 'conv-1');
    hub.unregisterClient(fakeSocket);
  });

  it('sanitizes XSS script/HTML tags and dangerous URI schemes while keeping safe text (M-SEC-02)', () => {
    expect(sanitizeMessageBody('<script>alert(1)</script>')).toBe('');
    expect(sanitizeMessageBody('Chào <img src=x onerror=alert(1)> shop!')).toBe('Chào  shop!');
    expect(sanitizeMessageBody('Click javascript:alert(1) now')).toBe('Click alert(1) now');
    expect(sanitizeMessageBody('Giá 1 < 2 và 5 > 3 nhé!')).toBe('Giá 1 < 2 và 5 > 3 nhé!');
    expect(() =>
      validateMessagePayload({
        body: '<script>evil()</script>',
        attachmentIds: [],
        maxLength: 5000,
        maxAttachments: 6,
      }),
    ).toThrow();
  });
});
