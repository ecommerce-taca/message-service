import { DomainException } from '../../common/errors/domain.exception';
import { ActorContext } from '../../common/security/actor-context';
import {
  ContextType,
  ConversationStatus,
  ConversationType,
  ParticipantRole,
} from '../../database/domain/enums';

export const WRITABLE_CONVERSATION_STATUSES: readonly ConversationStatus[] = [
  ConversationStatus.ACTIVE,
];

export function isConversationWritable(status: ConversationStatus): boolean {
  return WRITABLE_CONVERSATION_STATUSES.includes(status);
}

export function assertConversationWritable(
  conversationId: string,
  status: ConversationStatus,
): void {
  if (!isConversationWritable(status)) {
    throw DomainException.conversationClosed(conversationId);
  }
}

const SUPPORT_ROLES = new Set(['SUPPORT', 'SUPPORT_AGENT', 'ADMIN', 'SUPER_ADMIN']);
const SUPPORT_PERMISSIONS = new Set([
  'message:support:read',
  'message:support:write',
  'message:admin:read',
  'message:admin:write',
]);

export function isSupportOrAdmin(actor: ActorContext): boolean {
  return (
    actor.roles.some((r) => SUPPORT_ROLES.has(r.toUpperCase())) ||
    actor.permissions.some((p) => SUPPORT_PERMISSIONS.has(p.toLowerCase()))
  );
}

export function canViewConversation(params: {
  actor: ActorContext;
  conversationShopId: string | null;
  activeParticipantUserIds: string[];
}): boolean {
  const { actor, conversationShopId, activeParticipantUserIds } = params;
  if (activeParticipantUserIds.includes(actor.userId)) {
    return true;
  }
  if (isSupportOrAdmin(actor)) {
    return true;
  }
  if (conversationShopId && actor.shopScope.includes(conversationShopId)) {
    return true;
  }
  return false;
}

export function canWriteConversation(params: {
  actor: ActorContext;
  conversationType?: ConversationType;
  conversationShopId: string | null;
  activeParticipantUserIds: string[];
}): boolean {
  const { actor, conversationType, conversationShopId, activeParticipantUserIds } = params;
  if (activeParticipantUserIds.includes(actor.userId)) {
    return true;
  }
  if (conversationShopId && actor.shopScope.includes(conversationShopId)) {
    return true;
  }
  if (conversationType === ConversationType.SUPPORT && isSupportOrAdmin(actor)) {
    return true;
  }
  return false;
}

export interface ValidatedCreateConversationInput {
  type: ConversationType;
  participantUserIds: string[];
  shopId: string | null;
  shopName: string | null;
  contextType: ContextType | null;
  contextId: string | null;
  contextLabel: string | null;
}

export function validateCreateConversationInput(params: {
  actor: ActorContext;
  type: ConversationType;
  participantUserIds: string[];
  shopId?: string;
  shopName?: string;
  contextType?: ContextType;
  contextId?: string;
  contextLabel?: string;
  maxParticipants: number;
}): ValidatedCreateConversationInput {
  const cleaned = [
    ...new Set(
      [params.actor.userId, ...params.participantUserIds]
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];

  if (cleaned.length < 2) {
    throw DomainException.invalidInput(
      'A conversation requires at least 2 distinct participants including the actor',
      { participant_count: cleaned.length },
    );
  }

  if (cleaned.length > params.maxParticipants) {
    throw DomainException.invalidInput(
      `Maximum ${params.maxParticipants} participants allowed per conversation`,
      { max_participants: params.maxParticipants, provided: cleaned.length },
    );
  }

  const shopId = params.shopId?.trim() || null;
  const shopName = params.shopName?.trim() || null;

  if (
    (params.type === ConversationType.BUYER_SELLER ||
      params.type === ConversationType.ORDER_CONTEXT) &&
    !shopId
  ) {
    throw DomainException.invalidInput(
      'shop_id is required for BUYER_SELLER and ORDER_CONTEXT conversations',
      { field: 'shop_id' },
    );
  }

  const contextType = params.contextType ?? null;
  const contextId = params.contextId?.trim() || null;
  const contextLabel = params.contextLabel?.trim() || null;

  if ((contextType && !contextId) || (!contextType && contextId)) {
    throw DomainException.invalidInput(
      'context_type and context_id must both be provided together',
      { context_type: contextType, context_id: contextId },
    );
  }

  if (params.type === ConversationType.ORDER_CONTEXT && contextType !== ContextType.ORDER) {
    throw DomainException.invalidInput(
      'ORDER_CONTEXT conversation requires context_type=ORDER and context_id',
      { context_type: contextType },
    );
  }

  return {
    type: params.type,
    participantUserIds: cleaned,
    shopId,
    shopName,
    contextType,
    contextId,
    contextLabel,
  };
}

/**
 * Assigns safe participant roles without allowing arbitrary ADMIN injection (docs/api/message.md §3.1).
 */
export function resolveParticipantRole(params: {
  userId: string;
  actor: ActorContext;
  conversationType: ConversationType;
  shopId: string | null;
}): ParticipantRole {
  const { userId, actor, conversationType, shopId } = params;
  const isActor = userId === actor.userId;

  if (conversationType === ConversationType.SUPPORT) {
    if (isActor && isSupportOrAdmin(actor)) {
      return ParticipantRole.SUPPORT_AGENT;
    }
    return isActor ? ParticipantRole.BUYER : ParticipantRole.SUPPORT_AGENT;
  }

  // BUYER_SELLER or ORDER_CONTEXT
  if (isActor) {
    const isSellerForShop =
      (shopId !== null && actor.shopScope.includes(shopId)) ||
      actor.roles.some((r) => r.toUpperCase() === 'SELLER');
    return isSellerForShop ? ParticipantRole.SELLER : ParticipantRole.BUYER;
  }

  // Counterparty
  const actorIsSeller =
    (shopId !== null && actor.shopScope.includes(shopId)) ||
    actor.roles.some((r) => r.toUpperCase() === 'SELLER');
  return actorIsSeller ? ParticipantRole.BUYER : ParticipantRole.SELLER;
}

export function truncatePreview(preview: string | null | undefined, maxLength = 120): string | null {
  if (preview === null || preview === undefined) {
    return null;
  }
  const trimmed = preview.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxLength - 1)}…`;
}

export function computeUnreadCount(lastMessageSequence: number, lastReadSequence: number): number {
  const unread = lastMessageSequence - lastReadSequence;
  return unread > 0 ? unread : 0;
}
