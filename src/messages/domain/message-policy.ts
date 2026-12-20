import { createHash } from 'node:crypto';
import { DomainException } from '../../common/errors/domain.exception';
import { ConversationStatus, MessageStatus } from '../../database/domain/enums';

export const DELETED_MESSAGE_PREVIEW = '[Tin nhắn đã được thu hồi]';
export const ATTACHMENT_ONLY_PREVIEW = '[Tệp đính kèm]';

export interface ValidatedMessagePayload {
  body: string | null;
  attachmentIds: string[];
  payloadHash: string;
}

export function computeIdempotencyPayloadHash(params: {
  body: string | null;
  attachmentIds: string[];
}): string {
  const canonical = JSON.stringify({
    body: params.body,
    attachment_ids: [...params.attachmentIds].sort(),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * Strips executable HTML/script payloads and dangerous URI schemes (M-SEC-02 XSS defense)
 * while preserving plain text, emojis, Vietnamese diacritics, and mathematical comparisons.
 */
export function sanitizeMessageBody(raw: string): string {
  return raw
    .replace(/<\s*(script|style|iframe|object|embed|svg|math)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*\/?\s*(?:[a-z][a-z0-9:-]*)(?:\s[^<>]*)?\s*\/?>/gi, '')
    .replace(/\b(?:javascript|vbscript)\s*:/gi, '')
    .replace(/\bdata\s*:\s*text\/html\b/gi, '')
    .trim();
}

export function validateMessagePayload(params: {
  body?: string | null;
  attachmentIds?: string[];
  maxLength: number;
  maxAttachments: number;
}): ValidatedMessagePayload {
  const rawBody = params.body ?? null;
  const trimmedBody = rawBody !== null ? sanitizeMessageBody(rawBody) : null;
  const normalizedBody = trimmedBody && trimmedBody.length > 0 ? trimmedBody : null;

  const cleanedAttachments = [
    ...new Set((params.attachmentIds ?? []).map((id) => id.trim()).filter(Boolean)),
  ];

  if (!normalizedBody && cleanedAttachments.length === 0) {
    throw DomainException.invalidInput(
      'Message must contain non-empty body or at least one attachment',
      { field: 'body' },
    );
  }

  if (normalizedBody && normalizedBody.length > params.maxLength) {
    throw DomainException.invalidInput(
      `Message body exceeds maximum length of ${params.maxLength} characters`,
      { max_length: params.maxLength, provided_length: normalizedBody.length },
    );
  }

  if (cleanedAttachments.length > params.maxAttachments) {
    throw DomainException.attachmentLimitExceeded(params.maxAttachments);
  }

  const payloadHash = computeIdempotencyPayloadHash({
    body: normalizedBody,
    attachmentIds: cleanedAttachments,
  });

  return {
    body: normalizedBody,
    attachmentIds: cleanedAttachments,
    payloadHash,
  };
}

export function assertConversationWritable(
  conversationId: string,
  status: ConversationStatus,
): void {
  if (status === ConversationStatus.CLOSED || status === ConversationStatus.BLOCKED) {
    throw DomainException.conversationClosed(conversationId);
  }
}

export function assertCanEditMessage(params: {
  senderId: string;
  actorUserId: string;
  status: MessageStatus;
  currentVersion: number;
  expectedVersion: number;
  createdAt: Date;
  now: Date;
  editWindowMinutes: number;
}): void {
  if (params.senderId !== params.actorUserId) {
    throw DomainException.forbidden('Only the message sender can edit this message');
  }

  if (params.status === MessageStatus.DELETED || params.status === MessageStatus.BLOCKED) {
    throw DomainException.editExpired(params.editWindowMinutes);
  }

  const elapsedMs = params.now.getTime() - params.createdAt.getTime();
  if (elapsedMs > params.editWindowMinutes * 60_000) {
    throw DomainException.editExpired(params.editWindowMinutes);
  }

  if (params.currentVersion !== params.expectedVersion) {
    throw DomainException.versionConflict(params.expectedVersion, params.currentVersion);
  }
}

export function assertCanDeleteMessage(params: {
  senderId: string;
  actorUserId: string;
  currentVersion: number;
  expectedVersion: number;
}): void {
  if (params.senderId !== params.actorUserId) {
    throw DomainException.forbidden('Only the message sender can delete this message');
  }

  if (params.currentVersion !== params.expectedVersion) {
    throw DomainException.versionConflict(params.expectedVersion, params.currentVersion);
  }
}

export function computeMonotonicReadCursors(params: {
  currentDelivered: number;
  currentRead: number;
  requestedDelivered?: number;
  requestedRead?: number;
  maxSequence: number;
}): { deliveredSequence: number; lastReadSequence: number; unreadCount: number } {
  const clamp = (v: number): number => Math.max(0, Math.min(v, params.maxSequence));

  const nextRead = Math.max(
    clamp(params.currentRead),
    params.requestedRead !== undefined ? clamp(params.requestedRead) : 0,
  );
  const nextDelivered = Math.max(
    clamp(params.currentDelivered),
    params.requestedDelivered !== undefined ? clamp(params.requestedDelivered) : 0,
    nextRead,
  );

  return {
    deliveredSequence: nextDelivered,
    lastReadSequence: nextRead,
    unreadCount: Math.max(0, params.maxSequence - nextRead),
  };
}

export function buildMessagePreview(body: string | null, attachmentCount: number): string {
  if (!body) {
    return attachmentCount > 0 ? ATTACHMENT_ONLY_PREVIEW : DELETED_MESSAGE_PREVIEW;
  }
  const singleLine = body.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= 120) {
    return singleLine;
  }
  return singleLine.slice(0, 119) + '…';
}
