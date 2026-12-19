import {
  ConversationType,
  MessageDeliveryStatus,
  MessageStatus,
  buildDeterministicParticipantKey,
  deriveDeliveryStatus,
} from '../../src/database/domain/enums';

describe('Database Enums, Delivery Status O(1), & Participant Key', () => {
  it('separates moderation_status (MessageStatus) from delivery_status', () => {
    expect(Object.values(MessageStatus)).toEqual(['ACCEPTED', 'EDITED', 'DELETED', 'BLOCKED']);
    expect(Object.values(MessageDeliveryStatus)).toEqual(['SENT', 'DELIVERED', 'READ']);
  });

  it('derives delivery_status O(1) for sender and returns null for recipient viewer', () => {
    expect(
      deriveDeliveryStatus({
        messageSequence: 4,
        senderId: 'buyer-1',
        viewerId: 'seller-1',
        recipientReadState: { delivered_sequence: 4, last_read_sequence: 4 },
      }),
    ).toBeNull();

    expect(
      deriveDeliveryStatus({
        messageSequence: 4,
        senderId: 'buyer-1',
        viewerId: 'buyer-1',
        recipientReadState: null,
      }),
    ).toBe(MessageDeliveryStatus.SENT);

    expect(
      deriveDeliveryStatus({
        messageSequence: 4,
        senderId: 'buyer-1',
        viewerId: 'buyer-1',
        recipientReadState: { delivered_sequence: 4, last_read_sequence: 2 },
      }),
    ).toBe(MessageDeliveryStatus.DELIVERED);

    expect(
      deriveDeliveryStatus({
        messageSequence: 2,
        senderId: 'buyer-1',
        viewerId: 'buyer-1',
        recipientReadState: { delivered_sequence: 4, last_read_sequence: 2 },
      }),
    ).toBe(MessageDeliveryStatus.READ);
  });

  it('builds identical deterministic participant_key regardless of user order', () => {
    const k1 = buildDeterministicParticipantKey({
      type: ConversationType.BUYER_SELLER,
      participantUserIds: ['usr-b', 'usr-a', 'usr-b'],
      shopId: 'shop-1',
    });
    const k2 = buildDeterministicParticipantKey({
      type: ConversationType.BUYER_SELLER,
      participantUserIds: ['usr-a', 'usr-b'],
      shopId: 'shop-1',
    });
    expect(k1).toBe(k2);
    expect(k1).toBe('BUYER_SELLER|usr-a,usr-b|shop:shop-1');
  });
});
