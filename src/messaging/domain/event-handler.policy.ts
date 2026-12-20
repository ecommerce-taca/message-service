import { IncomingKafkaEventEnvelope, NotificationCommandPayload } from './kafka.types';

const URL_REGEX = /https?:\/\/\S+/gi;
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const LONG_DIGITS_REGEX = /\b\d{9,}\b/g;
const BEARER_OR_JWT_REGEX =
  /\b(?:Bearer\s+[A-Za-z0-9._-]+|eyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)*[….]?)/gi;

export function sanitizeNotificationPreview(
  raw: string | null | undefined,
  maxLength = 120,
): string {
  if (!raw || typeof raw !== 'string') {
    return 'You have a new message';
  }
  const redacted = raw
    .replace(BEARER_OR_JWT_REGEX, '[redacted]')
    .replace(URL_REGEX, '[link]')
    .replace(EMAIL_REGEX, '[email]')
    .replace(LONG_DIGITS_REGEX, '[number]')
    .replace(/\s+/g, ' ')
    .trim();

  if (!redacted) {
    return 'You have a new message';
  }
  if (redacted.length <= maxLength) {
    return redacted;
  }
  return `${redacted.slice(0, Math.max(1, maxLength - 3))}...`;
}

export function buildNotificationCommand(params: {
  recipientUserId: string;
  conversationId: string;
  messageId: string;
  senderUserId: string;
  rawPreview?: string | null;
  createdAt?: string;
}): NotificationCommandPayload {
  return {
    command_type: 'MESSAGE_RECEIVED',
    template: 'message-received-v1',
    dedupe_key: `message:${params.messageId}:recipient:${params.recipientUserId}`,
    recipient_user_id: params.recipientUserId,
    conversation_id: params.conversationId,
    message_id: params.messageId,
    sender_user_id: params.senderUserId,
    preview: sanitizeNotificationPreview(params.rawPreview),
    created_at: params.createdAt ?? new Date().toISOString(),
  };
}

export function parseIncomingKafkaEvent(
  rawValue: string,
  fallbackSource: string,
): IncomingKafkaEventEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(rawValue);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    const eventId = typeof obj.event_id === 'string' ? obj.event_id.trim() : '';
    const eventType = typeof obj.event_type === 'string' ? obj.event_type.trim() : '';
    if (!eventId || !eventType) {
      return null;
    }
    const source =
      typeof obj.source === 'string' && obj.source.trim().length > 0
        ? obj.source.trim()
        : fallbackSource;
    const occurredAt =
      typeof obj.occurred_at === 'string' && obj.occurred_at.trim().length > 0
        ? obj.occurred_at.trim()
        : new Date().toISOString();
    const payload =
      obj.payload && typeof obj.payload === 'object' && !Array.isArray(obj.payload)
        ? (obj.payload as Record<string, unknown>)
        : {};
    const traceId = typeof obj.trace_id === 'string' ? obj.trace_id : undefined;

    return {
      event_id: eventId,
      event_type: eventType,
      source,
      occurred_at: occurredAt,
      trace_id: traceId,
      payload,
    };
  } catch {
    return null;
  }
}
