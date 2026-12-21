import { ConfigService } from '@nestjs/config';
import {
  assertAttachmentCompletable,
  buildAttachmentObjectKey,
  buildPublicAttachmentUrl,
  validateUploadUrlRequest,
  verifyCompletedAttachmentMatch,
} from '../../src/attachments/domain/attachment-policy';
import { MessageErrorCode } from '../../src/common/errors/error-codes';
import { AttachmentStatus } from '../../src/database/domain/enums';
import {
  buildNotificationCommand,
  parseIncomingKafkaEvent,
  sanitizeNotificationPreview,
} from '../../src/messaging/domain/event-handler.policy';
import { InMemoryRealtimeHub } from '../../src/realtime/infrastructure/in-memory-realtime-hub';
import { RedisRealtimeBridge } from '../../src/realtime/infrastructure/redis-realtime-bridge';

const VALID_SHA = 'a'.repeat(64);

describe('Phase 4 Unit — Attachment Policy, Kafka Policy & Redis Bridge', () => {
  describe('Attachment Policy', () => {
    it('validates allowed MIME, size bounds, and sha256', () => {
      const res = validateUploadUrlRequest({
        contentType: 'IMAGE/PNG',
        sizeBytes: 1024,
        sha256: VALID_SHA.toUpperCase(),
        maxSizeBytes: 20 * 1024 * 1024,
      });
      expect(res).toEqual({
        contentType: 'image/png',
        extension: '.png',
        sizeBytes: 1024,
        sha256: VALID_SHA,
      });
    });

    it('rejects unsupported MIME type', () => {
      expect(() =>
        validateUploadUrlRequest({
          contentType: 'application/x-msdownload',
          sizeBytes: 1024,
          sha256: VALID_SHA,
          maxSizeBytes: 20 * 1024 * 1024,
        }),
      ).toThrow(expect.objectContaining({ code: MessageErrorCode.MESSAGE_ATTACHMENT_INVALID }));
    });

    it('rejects size > maxSizeBytes or <= 0', () => {
      expect(() =>
        validateUploadUrlRequest({
          contentType: 'image/jpeg',
          sizeBytes: 20 * 1024 * 1024 + 1,
          sha256: VALID_SHA,
          maxSizeBytes: 20 * 1024 * 1024,
        }),
      ).toThrow(expect.objectContaining({ code: MessageErrorCode.MESSAGE_ATTACHMENT_INVALID }));

      expect(() =>
        validateUploadUrlRequest({
          contentType: 'image/jpeg',
          sizeBytes: 0,
          sha256: VALID_SHA,
          maxSizeBytes: 20 * 1024 * 1024,
        }),
      ).toThrow(expect.objectContaining({ code: MessageErrorCode.MESSAGE_ATTACHMENT_INVALID }));
    });

    it('rejects invalid sha256 digest', () => {
      expect(() =>
        validateUploadUrlRequest({
          contentType: 'image/jpeg',
          sizeBytes: 512,
          sha256: 'not-a-sha256',
          maxSizeBytes: 20 * 1024 * 1024,
        }),
      ).toThrow(expect.objectContaining({ code: MessageErrorCode.MESSAGE_ATTACHMENT_INVALID }));
    });

    it('builds private object key and public CDN url', () => {
      const key = buildAttachmentObjectKey('cv-1', 'att-1', '.png');
      expect(key).toBe('conversations/cv-1/att-1.png');
      expect(buildPublicAttachmentUrl(key)).toBe('https://cdn.taca.vn/conversations/cv-1/att-1.png');
    });

    it('verifies completed attachment metadata against HEAD response', () => {
      const ok = verifyCompletedAttachmentMatch({
        expectedObjectKey: 'conversations/cv-1/att-1.png',
        providedObjectKey: 'conversations/cv-1/att-1.png',
        expectedSha256: VALID_SHA,
        providedSha256: VALID_SHA,
        expectedSizeBytes: 2048,
        expectedContentType: 'image/png',
        head: { contentLength: 2048, contentType: 'image/png; charset=binary', etag: '"e1"' },
      });
      expect(ok).toEqual({ ok: true });

      const missing = verifyCompletedAttachmentMatch({
        expectedObjectKey: 'conversations/cv-1/att-1.png',
        providedObjectKey: 'conversations/cv-1/att-1.png',
        expectedSha256: VALID_SHA,
        providedSha256: VALID_SHA,
        expectedSizeBytes: 2048,
        expectedContentType: 'image/png',
        head: null,
      });
      expect(missing.ok).toBe(false);

      const wrongSize = verifyCompletedAttachmentMatch({
        expectedObjectKey: 'conversations/cv-1/att-1.png',
        providedObjectKey: 'conversations/cv-1/att-1.png',
        expectedSha256: VALID_SHA,
        providedSha256: VALID_SHA,
        expectedSizeBytes: 2048,
        expectedContentType: 'image/png',
        head: { contentLength: 999, contentType: 'image/png', etag: null },
      });
      expect(wrongSize.ok).toBe(false);
    });

    it('blocks completion on REJECTED or DELETED attachments', () => {
      expect(() => assertAttachmentCompletable(AttachmentStatus.REJECTED)).toThrow(
        expect.objectContaining({ code: MessageErrorCode.MESSAGE_ATTACHMENT_INVALID }),
      );
      expect(() => assertAttachmentCompletable(AttachmentStatus.DELETED)).toThrow(
        expect.objectContaining({ code: MessageErrorCode.MESSAGE_ATTACHMENT_INVALID }),
      );
      expect(() => assertAttachmentCompletable(AttachmentStatus.UPLOADING)).not.toThrow();
    });
  });

  describe('Kafka Event & Notification Policy', () => {
    it('redacts URLs, emails, phone numbers, and JWT/Bearer [REDACTED] from preview', () => {
      const dirty =
        'Lien he test@example.com hoac 0901234567 tai https://s3.internal/secret.png voi Bearer secret_tok_123';
      const clean = sanitizeNotificationPreview(dirty);
      expect(clean).not.toContain('test@example.com');
      expect(clean).not.toContain('0901234567');
      expect(clean).not.toContain('https://s3.internal');
      expect(clean).not.toContain('secret_tok_123');
      expect(clean).toContain('[email]');
      expect(clean).toContain('[number]');
      expect(clean).toContain('[link]');
      expect(clean).toContain('[redacted]');
    });

    it('builds allowlisted MESSAGE_RECEIVED notification command with dedupe_key', () => {
      const cmd = buildNotificationCommand({
        recipientUserId: 'usr-2',
        conversationId: 'cv-1',
        messageId: 'msg-1',
        senderUserId: 'usr-1',
        rawPreview: 'Xin chao shop',
      });
      expect(cmd.event_id).toBeTruthy();
      expect(cmd.schema_version).toBe(1);
      expect(cmd.command_type).toBe('MESSAGE_RECEIVED');
      expect(cmd.user_id).toBe('usr-2');
      expect(cmd.channel).toBe('IN_APP');
      expect(cmd.template).toBe('message-received-v1');
      expect(cmd.dedupe_key).toBe('message:msg-1:recipient:usr-2');
      expect(cmd.data).toEqual({
        conversation_id: 'cv-1',
        message_id: 'msg-1',
        sender_user_id: 'usr-1',
        preview: 'Xin chao shop',
      });
    });

    it('parses valid incoming Kafka events and safely rejects invalid JSON', () => {
      const parsed = parseIncomingKafkaEvent(
        JSON.stringify({
          event_id: 'evt-1',
          event_type: 'order.cancelled',
          payload: { order_id: 'ord-1' },
        }),
        'order.events.v1',
      );
      expect(parsed).toMatchObject({
        event_id: 'evt-1',
        event_type: 'order.cancelled',
        source: 'order.events.v1',
        payload: { order_id: 'ord-1' },
      });

      expect(parseIncomingKafkaEvent('not-json', 'order.events.v1')).toBeNull();
      expect(parseIncomingKafkaEvent(JSON.stringify({ event_type: 'x' }), 't')).toBeNull();

      // Supports Debezium Kafka header `id` fallback for catalog.events.v1
      const debeziumParsed = parseIncomingKafkaEvent(
        JSON.stringify({
          event_type: 'product.archived',
          payload: { product_id: 'prod-1' },
        }),
        'catalog.events.v1',
        { id: Buffer.from('deb-evt-001') },
      );
      expect(debeziumParsed?.event_id).toBe('deb-evt-001');
      expect(debeziumParsed?.event_type).toBe('product.archived');
    });
  });

  describe('RedisRealtimeBridge', () => {
    it('delivers remote pod events and ignores malformed payloads', () => {
      const hub = new InMemoryRealtimeHub();
      const convSpy = jest.spyOn(hub, 'broadcastToConversation');
      const usersSpy = jest.spyOn(hub, 'broadcastToUsers');
      const cfg = { get: () => 'test' } as unknown as ConfigService;
      const bridge = new RedisRealtimeBridge(hub, cfg);

      const envelope = {
        event: 'message.created',
        data: { message_id: 'm1' },
        trace_id: 't1',
      };

      const handledConv = bridge.handleIncomingPubSubMessage(
        JSON.stringify({
          origin_instance_id: 'pod-remote-1',
          target: 'conversation',
          conversation_id: 'cv-1',
          exclude_user_id: 'usr-1',
          envelope,
        }),
      );
      expect(handledConv).toBe(true);
      expect(convSpy).toHaveBeenCalledWith('cv-1', envelope, 'usr-1');

      const handledUsers = bridge.handleIncomingPubSubMessage(
        JSON.stringify({
          origin_instance_id: 'pod-remote-2',
          target: 'users',
          user_ids: ['usr-2'],
          envelope,
        }),
      );
      expect(handledUsers).toBe(true);
      expect(usersSpy).toHaveBeenCalledWith(['usr-2'], envelope);

      expect(bridge.handleIncomingPubSubMessage('{invalid')).toBe(false);
    });
  });
});
