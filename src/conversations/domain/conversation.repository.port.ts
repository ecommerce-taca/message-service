import {
  ContextType,
  ConversationStatus,
  ConversationType,
  ParticipantRole,
  ParticipantStatus,
} from '../../database/domain/enums';

export const CONVERSATION_REPOSITORY_PORT = Symbol('CONVERSATION_REPOSITORY_PORT');

export interface ConversationRecord {
  _id: string;
  type: ConversationType;
  status: ConversationStatus;
  participant_key: string;
  context_type: ContextType | null;
  context_id: string | null;
  context_label: string | null;
  shop_id: string | null;
  shop_name: string | null;
  shop_logo_url: string | null;
  last_message_sequence: number;
  last_message_preview: string | null;
  last_message_sender_id: string | null;
  last_message_at: Date | null;
  created_by: string;
  created_at?: Date;
  updated_at?: Date;
}

export interface ParticipantRecord {
  _id: string;
  conversation_id: string;
  user_id: string;
  display_name: string | null;
  shop_id: string | null;
  role: ParticipantRole;
  status: ParticipantStatus;
  joined_at: Date;
  left_at: Date | null;
}

export interface ReadStateRecord {
  _id: string;
  conversation_id: string;
  user_id: string;
  delivered_sequence: number;
  last_read_sequence: number;
  updated_at: Date;
}

export interface CreateConversationCommand {
  conversation: Omit<ConversationRecord, 'created_at' | 'updated_at'>;
  participants: ParticipantRecord[];
  readStates: ReadStateRecord[];
  outboxEvent: {
    _id: string;
    event_id: string;
    aggregate_id: string;
    event_type: string;
    topic: string;
    payload: Record<string, unknown>;
  };
}

export interface ListConversationsFilter {
  actorUserId: string;
  shopScope: string[];
  includeAllForSupport: boolean;
  status?: ConversationStatus;
  type?: ConversationType;
  q?: string;
  page: number;
  size: number;
}

export interface ListConversationsRepoResult {
  conversations: ConversationRecord[];
  participantsByConv: Map<string, ParticipantRecord[]>;
  readStateByConv: Map<string, ReadStateRecord>;
  total: number;
}

export interface IConversationRepository {
  listForActor(filter: ListConversationsFilter): Promise<ListConversationsRepoResult>;
  findById(conversationId: string): Promise<{
    conversation: ConversationRecord;
    participants: ParticipantRecord[];
    actorReadState: ReadStateRecord | null;
  } | null>;
  findByIdForActor(
    conversationId: string,
    actorUserId: string,
  ): Promise<{
    conversation: ConversationRecord;
    participants: ParticipantRecord[];
    actorReadState: ReadStateRecord | null;
  } | null>;
  findByParticipantKey(participantKey: string): Promise<{
    conversation: ConversationRecord;
    participants: ParticipantRecord[];
  } | null>;
  createAtomic(cmd: CreateConversationCommand): Promise<{
    created: boolean;
    conversation: ConversationRecord;
    participants: ParticipantRecord[];
  }>;
}
