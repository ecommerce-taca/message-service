import {
  MessageStatus,
  ReadCursorSnapshot,
  deriveDeliveryStatus,
} from '../../database/domain/enums';
import {
  MessageAttachmentView,
  MessageView,
  PersistedAttachmentRecord,
  PersistedMessageRecord,
} from '../domain/message.types';

export function mapMessageToView(params: {
  message: PersistedMessageRecord;
  attachments: PersistedAttachmentRecord[];
  viewerId: string;
  recipientReadState: ReadCursorSnapshot | null;
}): MessageView {
  const { message, attachments, viewerId, recipientReadState } = params;
  const isDeleted = message.status === MessageStatus.DELETED;

  const attachmentViews: MessageAttachmentView[] = isDeleted
    ? []
    : attachments.map((att) => ({
        attachment_id: att._id,
        content_type: att.content_type,
        size_bytes: att.size_bytes,
        status: att.status,
        url: att.public_url,
      }));

  return {
    message_id: message._id,
    client_message_id: message.client_message_id ?? null,
    conversation_id: message.conversation_id,
    sequence: message.sequence,
    sender_user_id: message.sender_id,
    body: isDeleted ? null : message.body,
    attachments: attachmentViews,
    moderation_status: message.status,
    delivery_status: deriveDeliveryStatus({
      messageSequence: message.sequence,
      senderId: message.sender_id,
      viewerId,
      recipientReadState,
    }),
    version: message.version,
    edited_at:
      message.status === MessageStatus.EDITED
        ? message.updated_at.toISOString()
        : null,
    deleted: isDeleted,
    created_at: message.created_at.toISOString(),
  };
}
