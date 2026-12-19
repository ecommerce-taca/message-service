import { ParticipantStatus } from '../../database/domain/enums';
import { computeUnreadCount, truncatePreview } from '../domain/conversation-policy';
import {
  ConversationRecord,
  ParticipantRecord,
  ReadStateRecord,
} from '../domain/conversation.repository.port';
import { ConversationSummaryView } from '../domain/conversation.types';

/**
 * Pure mapper converting persistence records into strictly PII-free API views
 * matching docs/api/message.md §3.1.
 */
export function toConversationSummaryView(params: {
  conversation: ConversationRecord;
  participants: ParticipantRecord[];
  actorReadState?: ReadStateRecord | null;
}): ConversationSummaryView {
  const { conversation, participants, actorReadState } = params;

  const activeParticipants = participants
    .filter((p) => p.status === ParticipantStatus.ACTIVE)
    .map((p) => ({
      user_id: p.user_id,
      display_name: p.display_name ?? null,
      role: p.role,
    }));

  const shop = conversation.shop_id
    ? {
        shop_id: conversation.shop_id,
        shop_name: conversation.shop_name ?? null,
        logo_url: conversation.shop_logo_url ?? null,
      }
    : null;

  const context =
    conversation.context_type && conversation.context_id
      ? {
          type: conversation.context_type,
          id: conversation.context_id,
          label: conversation.context_label ?? null,
        }
      : null;

  const lastMessage =
    conversation.last_message_sequence > 0
      ? {
          sequence: conversation.last_message_sequence,
          preview: truncatePreview(conversation.last_message_preview, 120),
          sender_user_id: conversation.last_message_sender_id ?? null,
          created_at: conversation.last_message_at
            ? new Date(conversation.last_message_at).toISOString()
            : null,
        }
      : null;

  const lastReadSeq = actorReadState?.last_read_sequence ?? 0;

  return {
    conversation_id: conversation._id,
    type: conversation.type,
    status: conversation.status,
    shop,
    participants: activeParticipants,
    context,
    last_message: lastMessage,
    unread_count: computeUnreadCount(conversation.last_message_sequence, lastReadSeq),
  };
}
