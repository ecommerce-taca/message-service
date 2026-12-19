import {
  ContextType,
  ConversationStatus,
  ConversationType,
  ParticipantRole,
} from '../../database/domain/enums';

export interface ConversationShopView {
  shop_id: string;
  shop_name: string | null;
  logo_url: string | null;
}

/**
 * Strictly PII-free participant projection (docs/api/message.md §3.1).
 * NEVER include email, phone, address, or private account fields.
 */
export interface ConversationParticipantView {
  user_id: string;
  display_name: string | null;
  role: ParticipantRole;
}

export interface ConversationContextView {
  type: ContextType;
  id: string;
  label: string | null;
}

export interface ConversationLastMessageView {
  sequence: number;
  preview: string | null;
  sender_user_id: string | null;
  created_at: string | null;
}

export interface ConversationSummaryView {
  conversation_id: string;
  type: ConversationType;
  status: ConversationStatus;
  shop: ConversationShopView | null;
  participants: ConversationParticipantView[];
  context: ConversationContextView | null;
  last_message: ConversationLastMessageView | null;
  unread_count: number;
}

export interface PaginatedConversationsResult {
  items: ConversationSummaryView[];
  page: number;
  size: number;
  total: number;
  total_pages: number;
}
