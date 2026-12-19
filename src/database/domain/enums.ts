export enum ConversationType {
  BUYER_SELLER = 'BUYER_SELLER',
  SUPPORT = 'SUPPORT',
  ORDER_CONTEXT = 'ORDER_CONTEXT',
}

export enum ConversationStatus {
  ACTIVE = 'ACTIVE',
  ARCHIVED = 'ARCHIVED',
  CLOSED = 'CLOSED',
  BLOCKED = 'BLOCKED',
}

/**
 * Content/moderation lifecycle stored on the messages collection.
 * Exposed as `moderation_status` in API responses.
 * NEVER store delivery states (SENT/DELIVERED/READ) in this enum.
 */
export enum MessageStatus {
  ACCEPTED = 'ACCEPTED',
  EDITED = 'EDITED',
  DELETED = 'DELETED',
  BLOCKED = 'BLOCKED',
}

/**
 * Delivery status derived O(1) at read time from `read_states`.
 * Client-side states (QUEUED/SENDING/FAILED) do not belong here.
 */
export enum MessageDeliveryStatus {
  SENT = 'SENT',
  DELIVERED = 'DELIVERED',
  READ = 'READ',
}

export enum AttachmentStatus {
  UPLOADING = 'UPLOADING',
  SCANNING = 'SCANNING',
  READY = 'READY',
  REJECTED = 'REJECTED',
  DELETED = 'DELETED',
}

export enum ParticipantRole {
  BUYER = 'BUYER',
  SELLER = 'SELLER',
  SUPPORT_AGENT = 'SUPPORT_AGENT',
  ADMIN = 'ADMIN',
}

export enum ParticipantStatus {
  ACTIVE = 'ACTIVE',
  LEFT = 'LEFT',
  SUSPENDED = 'SUSPENDED',
}

export enum ContextType {
  ORDER = 'ORDER',
  PRODUCT = 'PRODUCT',
  SHOP = 'SHOP',
  SUPPORT_TICKET = 'SUPPORT_TICKET',
}

export enum OutboxStatus {
  PENDING = 'PENDING',
  PUBLISHED = 'PUBLISHED',
  DEAD_LETTER = 'DEAD_LETTER',
}

export enum ProcessedEventStatus {
  PROCESSED = 'PROCESSED',
  FAILED = 'FAILED',
}

export interface ReadCursorSnapshot {
  delivered_sequence: number;
  last_read_sequence: number;
}

/**
 * Derives `delivery_status` in O(1) time per viewer (docs/api/message.md §3.2 & docs/lld/message.md §5).
 * Returns `null` when the viewer is not the sender.
 */
export function deriveDeliveryStatus(params: {
  messageSequence: number;
  senderId: string;
  viewerId: string;
  recipientReadState?: ReadCursorSnapshot | null;
}): MessageDeliveryStatus | null {
  if (params.viewerId !== params.senderId) {
    return null;
  }

  const state = params.recipientReadState;
  if (!state) {
    return MessageDeliveryStatus.SENT;
  }

  const effectiveDelivered = Math.max(state.delivered_sequence, state.last_read_sequence);
  if (state.last_read_sequence >= params.messageSequence) {
    return MessageDeliveryStatus.READ;
  }
  if (effectiveDelivered >= params.messageSequence) {
    return MessageDeliveryStatus.DELIVERED;
  }
  return MessageDeliveryStatus.SENT;
}

/**
 * Builds a deterministic, collision-free `participant_key` for active thread deduplication.
 */
export function buildDeterministicParticipantKey(params: {
  type: ConversationType;
  participantUserIds: string[];
  shopId?: string | null;
  contextType?: string | null;
  contextId?: string | null;
}): string {
  const sortedUsers = [...new Set(params.participantUserIds.map((u) => u.trim()).filter(Boolean))].sort();
  const parts = [params.type, sortedUsers.join(',')];
  if (params.shopId) {
    parts.push(`shop:${params.shopId.trim()}`);
  }
  if (params.contextType && params.contextId) {
    parts.push(`ctx:${params.contextType.trim()}:${params.contextId.trim()}`);
  }
  return parts.join('|');
}
