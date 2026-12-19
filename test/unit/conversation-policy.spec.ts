import { MessageErrorCode } from '../../src/common/errors/error-codes';
import { DomainException } from '../../src/common/errors/domain.exception';
import { ActorContext } from '../../src/common/security/actor-context';
import {
  ContextType,
  ConversationType,
  ParticipantRole,
} from '../../src/database/domain/enums';
import {
  canViewConversation,
  computeUnreadCount,
  isSupportOrAdmin,
  resolveParticipantRole,
  truncatePreview,
  validateCreateConversationInput,
} from '../../src/conversations/domain/conversation-policy';

describe('Conversation Policy (Unit)', () => {
  const buyer: ActorContext = {
    userId: 'usr-buyer-1',
    roles: ['BUYER'],
    permissions: [],
    shopScope: [],
  };

  const seller: ActorContext = {
    userId: 'usr-seller-1',
    roles: ['SELLER'],
    permissions: [],
    shopScope: ['shop-1'],
  };

  const support: ActorContext = {
    userId: 'usr-support-1',
    roles: ['SUPPORT_AGENT'],
    permissions: ['message:support:read'],
    shopScope: [],
  };

  const outsider: ActorContext = {
    userId: 'usr-outsider-9',
    roles: ['BUYER'],
    permissions: [],
    shopScope: [],
  };

  it('detects support/admin roles and permissions accurately', () => {
    expect(isSupportOrAdmin(buyer)).toBe(false);
    expect(isSupportOrAdmin(seller)).toBe(false);
    expect(isSupportOrAdmin(support)).toBe(true);
    expect(
      isSupportOrAdmin({
        userId: 'u',
        roles: [],
        permissions: ['message:support:read'],
        shopScope: [],
      }),
    ).toBe(true);
  });

  it('enforces participant, shop-scope, and support authorization', () => {
    expect(
      canViewConversation({
        actor: buyer,
        conversationShopId: 'shop-1',
        activeParticipantUserIds: ['usr-buyer-1', 'usr-seller-1'],
      }),
    ).toBe(true);

    expect(
      canViewConversation({
        actor: seller,
        conversationShopId: 'shop-1',
        activeParticipantUserIds: ['usr-buyer-1', 'usr-other-staff'],
      }),
    ).toBe(true);

    expect(
      canViewConversation({
        actor: support,
        conversationShopId: 'shop-1',
        activeParticipantUserIds: ['usr-buyer-1', 'usr-seller-1'],
      }),
    ).toBe(true);

    expect(
      canViewConversation({
        actor: outsider,
        conversationShopId: 'shop-1',
        activeParticipantUserIds: ['usr-buyer-1', 'usr-seller-1'],
      }),
    ).toBe(false);
  });

  it('validates create conversation rules and deduplicates actor + participants', () => {
    const validated = validateCreateConversationInput({
      actor: buyer,
      type: ConversationType.BUYER_SELLER,
      participantUserIds: ['usr-seller-1', 'usr-buyer-1', 'usr-seller-1'],
      shopId: 'shop-1',
      maxParticipants: 20,
    });
    expect(validated.participantUserIds).toEqual(['usr-buyer-1', 'usr-seller-1']);
    expect(validated.shopId).toBe('shop-1');

    // Reject single participant (only self)
    expect(() =>
      validateCreateConversationInput({
        actor: buyer,
        type: ConversationType.BUYER_SELLER,
        participantUserIds: ['usr-buyer-1'],
        shopId: 'shop-1',
        maxParticipants: 20,
      }),
    ).toThrow(DomainException);

    // Reject BUYER_SELLER without shop_id
    try {
      validateCreateConversationInput({
        actor: buyer,
        type: ConversationType.BUYER_SELLER,
        participantUserIds: ['usr-seller-1'],
        maxParticipants: 20,
      });
      fail('Expected DomainException');
    } catch (err) {
      expect(err).toBeInstanceOf(DomainException);
      expect((err as DomainException).code).toBe(MessageErrorCode.MESSAGE_INVALID_INPUT);
    }

    // Reject ORDER_CONTEXT without context_type=ORDER
    expect(() =>
      validateCreateConversationInput({
        actor: buyer,
        type: ConversationType.ORDER_CONTEXT,
        participantUserIds: ['usr-seller-1'],
        shopId: 'shop-1',
        contextType: ContextType.PRODUCT,
        contextId: 'prod-1',
        maxParticipants: 20,
      }),
    ).toThrow(DomainException);

    // Reject exceeding maxParticipants
    expect(() =>
      validateCreateConversationInput({
        actor: buyer,
        type: ConversationType.SUPPORT,
        participantUserIds: ['u2', 'u3', 'u4'],
        maxParticipants: 3,
      }),
    ).toThrow(DomainException);
  });

  it('assigns participant roles safely without allowing arbitrary ADMIN injection', () => {
    expect(
      resolveParticipantRole({
        userId: buyer.userId,
        actor: buyer,
        conversationType: ConversationType.BUYER_SELLER,
        shopId: 'shop-1',
      }),
    ).toBe(ParticipantRole.BUYER);

    expect(
      resolveParticipantRole({
        userId: seller.userId,
        actor: buyer,
        conversationType: ConversationType.BUYER_SELLER,
        shopId: 'shop-1',
      }),
    ).toBe(ParticipantRole.SELLER);

    expect(
      resolveParticipantRole({
        userId: 'usr-support-1',
        actor: buyer,
        conversationType: ConversationType.SUPPORT,
        shopId: null,
      }),
    ).toBe(ParticipantRole.SUPPORT_AGENT);
  });

  it('truncates preview to <=120 chars and computes non-negative unread count', () => {
    expect(truncatePreview(null)).toBeNull();
    expect(truncatePreview('   ')).toBeNull();
    expect(truncatePreview('Xin chào shop')).toBe('Xin chào shop');

    const longText = 'a'.repeat(150);
    const truncated = truncatePreview(longText, 120);
    expect(truncated).not.toBeNull();
    expect(truncated!.length).toBe(120);
    expect(truncated!.endsWith('…')).toBe(true);

    expect(computeUnreadCount(10, 4)).toBe(6);
    expect(computeUnreadCount(4, 4)).toBe(0);
    expect(computeUnreadCount(2, 5)).toBe(0);
  });
});
