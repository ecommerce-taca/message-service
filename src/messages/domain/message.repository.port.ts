import { ReadCursorSnapshot } from '../../database/domain/enums';
import {
  ConversationAccessRecord,
  PersistedAttachmentRecord,
  PersistedMessageRecord,
  ReadStateView,
  SendMessageOutcome,
} from './message.types';

export const MESSAGE_REPOSITORY_PORT = Symbol('MESSAGE_REPOSITORY_PORT');

export interface ListMessagesQuery {
  conversationId: string;
  afterSequence?: number;
  beforeSequence?: number;
  limit: number;
}

export interface ListMessagesPageRecord {
  messages: PersistedMessageRecord[];
  attachmentsById: Map<string, PersistedAttachmentRecord>;
  recipientReadState: ReadCursorSnapshot | null;
  hasMore: boolean;
}

export interface SendMessageCommand {
  conversationId: string;
  senderId: string;
  body: string | null;
  attachmentIds: string[];
  idempotencyKey: string;
  payloadHash: string;
  clientMessageId: string | null;
  preview: string;
  traceId: string;
}

export interface EditMessageCommand {
  messageId: string;
  conversationId: string;
  expectedVersion: number;
  body: string | null;
  attachmentIds: string[];
  preview: string;
  traceId: string;
}

export interface DeleteMessageCommand {
  messageId: string;
  conversationId: string;
  expectedVersion: number;
  traceId: string;
}

export interface MessageRepositoryPort {
  findConversationAccess(conversationId: string): Promise<ConversationAccessRecord | null>;
  findMessageById(messageId: string): Promise<PersistedMessageRecord | null>;
  listMessages(query: ListMessagesQuery, viewerId: string): Promise<ListMessagesPageRecord>;
  sendMessageAtomically(cmd: SendMessageCommand): Promise<SendMessageOutcome>;
  editMessageAtomically(cmd: EditMessageCommand): Promise<{
    message: PersistedMessageRecord;
    attachments: PersistedAttachmentRecord[];
    recipientReadState: ReadCursorSnapshot | null;
  }>;
  softDeleteMessageAtomically(cmd: DeleteMessageCommand): Promise<{
    message: PersistedMessageRecord;
    recipientReadState: ReadCursorSnapshot | null;
  }>;
  markReadMonotonically(params: {
    conversationId: string;
    userId: string;
    requestedDelivered?: number;
    requestedRead?: number;
    maxSequence: number;
  }): Promise<ReadStateView>;
}
