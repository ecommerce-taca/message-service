import {
  AttachmentStatus,
  ConversationStatus,
  ConversationType,
  MessageDeliveryStatus,
  MessageStatus,
  ReadCursorSnapshot,
} from '../../database/domain/enums';

export interface MessageAttachmentView {
  attachment_id: string;
  content_type: string;
  size_bytes: number;
  status: AttachmentStatus;
  url: string | null;
}

export interface MessageView {
  message_id: string;
  client_message_id: string | null;
  conversation_id: string;
  sequence: number;
  sender_user_id: string;
  body: string | null;
  attachments: MessageAttachmentView[];
  moderation_status: MessageStatus;
  delivery_status: MessageDeliveryStatus | null;
  version: number;
  edited_at: string | null;
  deleted: boolean;
  created_at: string;
}

export interface ListMessagesResult {
  items: MessageView[];
  has_more: boolean;
  next_after_sequence: number | null;
}

export interface ReadStateView {
  conversation_id: string;
  last_read_sequence: number;
  delivered_sequence: number;
  unread_count: number;
}

export interface ConversationAccessRecord {
  _id: string;
  type?: ConversationType;
  status: ConversationStatus;
  shop_id: string | null;
  last_message_sequence: number;
  activeParticipantUserIds: string[];
}

export interface PersistedMessageRecord {
  _id: string;
  conversation_id: string;
  sequence: number;
  sender_id: string;
  body: string | null;
  attachment_ids: string[];
  status: MessageStatus;
  version: number;
  idempotency_key: string;
  idempotency_payload_hash: string | null;
  client_message_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface PersistedAttachmentRecord {
  _id: string;
  conversation_id: string;
  content_type: string;
  size_bytes: number;
  status: AttachmentStatus;
  public_url: string | null;
}

export interface SendMessageOutcome {
  created: boolean;
  message: PersistedMessageRecord;
  attachments: PersistedAttachmentRecord[];
  recipientReadState: ReadCursorSnapshot | null;
}
