import {
  AttachmentStatus,
  ContextType,
  ConversationStatus,
  ConversationType,
  MessageStatus,
  ParticipantRole,
  ParticipantStatus,
  ProcessedEventStatus,
  buildDeterministicParticipantKey,
} from '../../domain/enums';

export const SEED_IDS = {
  buyerId: 'usr-01912f10-0000-7000-8000-000000000001',
  sellerId: 'usr-01912f20-0000-7000-8000-000000000002',
  supportId: 'usr-01912f30-0000-7000-8000-000000000003',
  shopId: 'shop-01912f31-0000-7000-8000-000000000001',
  orderId: 'order-01912f91-0000-7000-8000-000000000001',
  convBuyerSeller: 'cv-01912fc0-0000-7000-8000-000000000001',
  convSupport: 'cv-01912fc0-0000-7000-8000-000000000002',
  convOrderCtx: 'cv-01912fc0-0000-7000-8000-000000000003',
  convArchived: 'cv-01912fc0-0000-7000-8000-000000000004',
  attReady: 'att-01912fc7-0000-7000-8000-000000000001',
  attScanning: 'att-01912fc7-0000-7000-8000-000000000002',
  attRejected: 'att-01912fc7-0000-7000-8000-000000000003',
  attUploading: 'att-01912fc7-0000-7000-8000-000000000004',
  processedEventId: 'evt-seed-processed-0001',
};

/**
 * Minimum local/test seed fixture matching docs/db/message.md §6.2.
 * Neutral Vietnamese placeholders, zero real PII.
 */
export function buildSeedFixture(now: Date = new Date('2026-12-19T12:00:00.000Z')) {
  const conversations = [
    {
      _id: SEED_IDS.convBuyerSeller,
      type: ConversationType.BUYER_SELLER,
      status: ConversationStatus.ACTIVE,
      participant_key: buildDeterministicParticipantKey({
        type: ConversationType.BUYER_SELLER,
        participantUserIds: [SEED_IDS.buyerId, SEED_IDS.sellerId],
        shopId: SEED_IDS.shopId,
      }),
      context_type: null,
      context_id: null,
      context_label: null,
      shop_id: SEED_IDS.shopId,
      shop_name: 'Cửa hàng mẫu Taca',
      shop_logo_url: null,
      last_message_sequence: 4,
      last_message_preview: 'Cảm ơn shop đã xác nhận đơn hàng.',
      last_message_sender_id: SEED_IDS.buyerId,
      last_message_at: now,
      created_by: SEED_IDS.buyerId,
      created_at: now,
      updated_at: now,
    },
    {
      _id: SEED_IDS.convSupport,
      type: ConversationType.SUPPORT,
      status: ConversationStatus.ACTIVE,
      participant_key: buildDeterministicParticipantKey({
        type: ConversationType.SUPPORT,
        participantUserIds: [SEED_IDS.buyerId, SEED_IDS.supportId],
      }),
      context_type: ContextType.SUPPORT_TICKET,
      context_id: 'ticket-seed-001',
      context_label: 'Yêu cầu hỗ trợ mẫu #001',
      shop_id: null,
      shop_name: null,
      shop_logo_url: null,
      last_message_sequence: 3,
      last_message_preview: 'Bộ phận hỗ trợ đã tiếp nhận yêu cầu.',
      last_message_sender_id: SEED_IDS.supportId,
      last_message_at: now,
      created_by: SEED_IDS.buyerId,
      created_at: now,
      updated_at: now,
    },
    {
      _id: SEED_IDS.convOrderCtx,
      type: ConversationType.ORDER_CONTEXT,
      status: ConversationStatus.ACTIVE,
      participant_key: buildDeterministicParticipantKey({
        type: ConversationType.ORDER_CONTEXT,
        participantUserIds: [SEED_IDS.buyerId, SEED_IDS.sellerId],
        shopId: SEED_IDS.shopId,
        contextType: ContextType.ORDER,
        contextId: SEED_IDS.orderId,
      }),
      context_type: ContextType.ORDER,
      context_id: SEED_IDS.orderId,
      context_label: 'Đơn hàng mẫu TC-20261219-0001',
      shop_id: SEED_IDS.shopId,
      shop_name: 'Cửa hàng mẫu Taca',
      shop_logo_url: null,
      last_message_sequence: 3,
      last_message_preview: 'Đơn hàng đang được đóng gói.',
      last_message_sender_id: SEED_IDS.sellerId,
      last_message_at: now,
      created_by: SEED_IDS.buyerId,
      created_at: now,
      updated_at: now,
    },
    {
      _id: SEED_IDS.convArchived,
      type: ConversationType.BUYER_SELLER,
      status: ConversationStatus.ARCHIVED,
      participant_key: buildDeterministicParticipantKey({
        type: ConversationType.BUYER_SELLER,
        participantUserIds: [SEED_IDS.buyerId, SEED_IDS.sellerId],
        shopId: 'shop-archived-001',
      }),
      context_type: null,
      context_id: null,
      context_label: null,
      shop_id: 'shop-archived-001',
      shop_name: 'Cửa hàng đã lưu trữ',
      shop_logo_url: null,
      last_message_sequence: 3,
      last_message_preview: 'Hội thoại đã hoàn tất.',
      last_message_sender_id: SEED_IDS.sellerId,
      last_message_at: now,
      created_by: SEED_IDS.buyerId,
      created_at: now,
      updated_at: now,
    },
  ];

  const participants = [
    // BUYER_SELLER
    { _id: 'pt-seed-01', conversation_id: SEED_IDS.convBuyerSeller, user_id: SEED_IDS.buyerId, display_name: 'Người mua mẫu', shop_id: null, role: ParticipantRole.BUYER, status: ParticipantStatus.ACTIVE, joined_at: now, left_at: null },
    { _id: 'pt-seed-02', conversation_id: SEED_IDS.convBuyerSeller, user_id: SEED_IDS.sellerId, display_name: 'Cửa hàng mẫu Taca', shop_id: SEED_IDS.shopId, role: ParticipantRole.SELLER, status: ParticipantStatus.ACTIVE, joined_at: now, left_at: null },
    // SUPPORT
    { _id: 'pt-seed-03', conversation_id: SEED_IDS.convSupport, user_id: SEED_IDS.buyerId, display_name: 'Người mua mẫu', shop_id: null, role: ParticipantRole.BUYER, status: ParticipantStatus.ACTIVE, joined_at: now, left_at: null },
    { _id: 'pt-seed-04', conversation_id: SEED_IDS.convSupport, user_id: SEED_IDS.supportId, display_name: 'Hỗ trợ viên Taca', shop_id: null, role: ParticipantRole.SUPPORT_AGENT, status: ParticipantStatus.ACTIVE, joined_at: now, left_at: null },
    // ORDER_CONTEXT
    { _id: 'pt-seed-05', conversation_id: SEED_IDS.convOrderCtx, user_id: SEED_IDS.buyerId, display_name: 'Người mua mẫu', shop_id: null, role: ParticipantRole.BUYER, status: ParticipantStatus.ACTIVE, joined_at: now, left_at: null },
    { _id: 'pt-seed-06', conversation_id: SEED_IDS.convOrderCtx, user_id: SEED_IDS.sellerId, display_name: 'Cửa hàng mẫu Taca', shop_id: SEED_IDS.shopId, role: ParticipantRole.SELLER, status: ParticipantStatus.ACTIVE, joined_at: now, left_at: null },
    // ARCHIVED
    { _id: 'pt-seed-07', conversation_id: SEED_IDS.convArchived, user_id: SEED_IDS.buyerId, display_name: 'Người mua mẫu', shop_id: null, role: ParticipantRole.BUYER, status: ParticipantStatus.ACTIVE, joined_at: now, left_at: null },
    { _id: 'pt-seed-08', conversation_id: SEED_IDS.convArchived, user_id: SEED_IDS.sellerId, display_name: 'Cửa hàng đã lưu trữ', shop_id: 'shop-archived-001', role: ParticipantRole.SELLER, status: ParticipantStatus.ACTIVE, joined_at: now, left_at: null },
  ];

  const messages = [
    // convBuyerSeller (4 messages: ACCEPTED, EDITED, DELETED with body:null, ACCEPTED with READY attachment)
    { _id: 'msg-seed-01', conversation_id: SEED_IDS.convBuyerSeller, sequence: 1, sender_id: SEED_IDS.buyerId, body: 'Xin chào shop, sản phẩm này còn hàng không ạ?', attachment_ids: [], status: MessageStatus.ACCEPTED, version: 1, idempotency_key: 'idem-seed-01', idempotency_payload_hash: null, client_message_id: null, created_at: now, updated_at: now },
    { _id: 'msg-seed-02', conversation_id: SEED_IDS.convBuyerSeller, sequence: 2, sender_id: SEED_IDS.sellerId, body: 'Chào bạn, sản phẩm vẫn còn hàng sẵn kho ạ (đã chỉnh sửa).', attachment_ids: [], status: MessageStatus.EDITED, version: 2, idempotency_key: 'idem-seed-02', idempotency_payload_hash: null, client_message_id: null, created_at: now, updated_at: now },
    { _id: 'msg-seed-03', conversation_id: SEED_IDS.convBuyerSeller, sequence: 3, sender_id: SEED_IDS.buyerId, body: null, attachment_ids: [], status: MessageStatus.DELETED, version: 2, idempotency_key: 'idem-seed-03', idempotency_payload_hash: null, client_message_id: null, created_at: now, updated_at: now },
    { _id: 'msg-seed-04', conversation_id: SEED_IDS.convBuyerSeller, sequence: 4, sender_id: SEED_IDS.buyerId, body: 'Cảm ơn shop đã xác nhận đơn hàng.', attachment_ids: [SEED_IDS.attReady], status: MessageStatus.ACCEPTED, version: 1, idempotency_key: 'idem-seed-04', idempotency_payload_hash: null, client_message_id: null, created_at: now, updated_at: now },
    // convSupport (3 messages)
    { _id: 'msg-seed-05', conversation_id: SEED_IDS.convSupport, sequence: 1, sender_id: SEED_IDS.buyerId, body: 'Tôi cần hỗ trợ kiểm tra trạng thái đơn hàng.', attachment_ids: [], status: MessageStatus.ACCEPTED, version: 1, idempotency_key: 'idem-seed-05', idempotency_payload_hash: null, client_message_id: null, created_at: now, updated_at: now },
    { _id: 'msg-seed-06', conversation_id: SEED_IDS.convSupport, sequence: 2, sender_id: SEED_IDS.supportId, body: 'Chào bạn, vui lòng cung cấp mã đơn hàng.', attachment_ids: [], status: MessageStatus.ACCEPTED, version: 1, idempotency_key: 'idem-seed-06', idempotency_payload_hash: null, client_message_id: null, created_at: now, updated_at: now },
    { _id: 'msg-seed-07', conversation_id: SEED_IDS.convSupport, sequence: 3, sender_id: SEED_IDS.supportId, body: 'Bộ phận hỗ trợ đã tiếp nhận yêu cầu.', attachment_ids: [], status: MessageStatus.ACCEPTED, version: 1, idempotency_key: 'idem-seed-07', idempotency_payload_hash: null, client_message_id: null, created_at: now, updated_at: now },
    // convOrderCtx (3 messages)
    { _id: 'msg-seed-08', conversation_id: SEED_IDS.convOrderCtx, sequence: 1, sender_id: SEED_IDS.buyerId, body: 'Shop cho hỏi đơn này khi nào giao ạ?', attachment_ids: [], status: MessageStatus.ACCEPTED, version: 1, idempotency_key: 'idem-seed-08', idempotency_payload_hash: null, client_message_id: null, created_at: now, updated_at: now },
    { _id: 'msg-seed-09', conversation_id: SEED_IDS.convOrderCtx, sequence: 2, sender_id: SEED_IDS.sellerId, body: 'Shop đang chuẩn bị hàng trong hôm nay ạ.', attachment_ids: [], status: MessageStatus.ACCEPTED, version: 1, idempotency_key: 'idem-seed-09', idempotency_payload_hash: null, client_message_id: null, created_at: now, updated_at: now },
    { _id: 'msg-seed-10', conversation_id: SEED_IDS.convOrderCtx, sequence: 3, sender_id: SEED_IDS.sellerId, body: 'Đơn hàng đang được đóng gói.', attachment_ids: [], status: MessageStatus.ACCEPTED, version: 1, idempotency_key: 'idem-seed-10', idempotency_payload_hash: null, client_message_id: null, created_at: now, updated_at: now },
    // convArchived (3 messages)
    { _id: 'msg-seed-11', conversation_id: SEED_IDS.convArchived, sequence: 1, sender_id: SEED_IDS.buyerId, body: 'Xin chào shop.', attachment_ids: [], status: MessageStatus.ACCEPTED, version: 1, idempotency_key: 'idem-seed-11', idempotency_payload_hash: null, client_message_id: null, created_at: now, updated_at: now },
    { _id: 'msg-seed-12', conversation_id: SEED_IDS.convArchived, sequence: 2, sender_id: SEED_IDS.sellerId, body: 'Cảm ơn bạn đã mua hàng.', attachment_ids: [], status: MessageStatus.ACCEPTED, version: 1, idempotency_key: 'idem-seed-12', idempotency_payload_hash: null, client_message_id: null, created_at: now, updated_at: now },
    { _id: 'msg-seed-13', conversation_id: SEED_IDS.convArchived, sequence: 3, sender_id: SEED_IDS.sellerId, body: 'Hội thoại đã hoàn tất.', attachment_ids: [], status: MessageStatus.ACCEPTED, version: 1, idempotency_key: 'idem-seed-13', idempotency_payload_hash: null, client_message_id: null, created_at: now, updated_at: now },
  ];

  const attachments = [
    { _id: SEED_IDS.attReady, media_id: 'media-seed-01', conversation_id: SEED_IDS.convBuyerSeller, message_id: 'msg-seed-04', uploader_id: SEED_IDS.buyerId, object_key: 'conversations/seed/att-ready.webp', content_type: 'image/webp', size_bytes: 102400, sha256: 'a'.repeat(64), status: AttachmentStatus.READY, sort_order: 0, created_at: now, updated_at: now },
    { _id: SEED_IDS.attScanning, media_id: 'media-seed-02', conversation_id: SEED_IDS.convBuyerSeller, message_id: null, uploader_id: SEED_IDS.buyerId, object_key: 'conversations/seed/att-scanning.png', content_type: 'image/png', size_bytes: 204800, sha256: 'b'.repeat(64), status: AttachmentStatus.SCANNING, sort_order: 0, created_at: now, updated_at: now },
    { _id: SEED_IDS.attRejected, media_id: 'media-seed-03', conversation_id: SEED_IDS.convBuyerSeller, message_id: null, uploader_id: SEED_IDS.buyerId, object_key: 'conversations/seed/att-rejected.bin', content_type: 'application/octet-stream', size_bytes: 512, sha256: 'c'.repeat(64), status: AttachmentStatus.REJECTED, sort_order: 0, created_at: now, updated_at: now },
    { _id: SEED_IDS.attUploading, media_id: 'media-seed-04', conversation_id: SEED_IDS.convBuyerSeller, message_id: null, uploader_id: SEED_IDS.sellerId, object_key: 'conversations/seed/att-uploading.jpg', content_type: 'image/jpeg', size_bytes: 51200, sha256: 'd'.repeat(64), status: AttachmentStatus.UPLOADING, sort_order: 0, created_at: now, updated_at: now },
  ];

  // §6.2: 1 pair delivered == last_read (READ), 1 pair last_read < delivered (DELIVERED vs READ)
  const readStates = [
    { _id: 'rs-seed-01', conversation_id: SEED_IDS.convBuyerSeller, user_id: SEED_IDS.buyerId, delivered_sequence: 4, last_read_sequence: 4, updated_at: now },
    { _id: 'rs-seed-02', conversation_id: SEED_IDS.convBuyerSeller, user_id: SEED_IDS.sellerId, delivered_sequence: 4, last_read_sequence: 2, updated_at: now },
  ];

  const processedEvents = [
    {
      _id: 'pe-seed-01',
      event_id: SEED_IDS.processedEventId,
      event_type: 'order.created',
      source: 'order-service',
      status: ProcessedEventStatus.PROCESSED,
      processed_at: now,
    },
  ];

  return { conversations, participants, messages, attachments, readStates, processedEvents };
}
