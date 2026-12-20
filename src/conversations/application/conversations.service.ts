import { Inject, Injectable, Optional } from '@nestjs/common';
import { MessageAuditService } from '../../common/audit/message-audit.service';
import { DomainException } from '../../common/errors/domain.exception';
import { ActorContext } from '../../common/security/actor-context';
import { generateUuidV7 } from '../../common/utils/uuidv7';
import { loadAppConfig } from '../../config/app-config';
import {
  ConversationStatus,
  ParticipantStatus,
  buildDeterministicParticipantKey,
} from '../../database/domain/enums';
import {
  canViewConversation,
  isSupportOrAdmin,
  resolveParticipantRole,
  validateCreateConversationInput,
} from '../domain/conversation-policy';
import {
  CONVERSATION_REPOSITORY_PORT,
  IConversationRepository,
  ParticipantRecord,
  ReadStateRecord,
} from '../domain/conversation.repository.port';
import {
  ConversationSummaryView,
  PaginatedConversationsResult,
} from '../domain/conversation.types';
import { toConversationSummaryView } from './conversation.mapper';
import { CreateConversationDto } from './dto/create-conversation.dto';
import { ListConversationsQueryDto } from './dto/list-conversations.query.dto';

@Injectable()
export class ConversationsService {
  constructor(
    @Inject(CONVERSATION_REPOSITORY_PORT)
    private readonly repository: IConversationRepository,
    @Optional()
    private readonly auditService?: MessageAuditService,
  ) {}

  async listConversations(
    actor: ActorContext,
    query: ListConversationsQueryDto,
  ): Promise<PaginatedConversationsResult> {
    const page = query.page ?? 1;
    const size = query.size ?? 20;

    const repoResult = await this.repository.listForActor({
      actorUserId: actor.userId,
      shopScope: actor.shopScope,
      includeAllForSupport: isSupportOrAdmin(actor),
      status: query.status,
      type: query.type,
      q: query.q?.trim() || undefined,
      page,
      size,
    });

    const items = repoResult.conversations.map((conversation) =>
      toConversationSummaryView({
        conversation,
        participants: repoResult.participantsByConv.get(conversation._id) ?? [],
        actorReadState: repoResult.readStateByConv.get(conversation._id) ?? null,
      }),
    );

    const totalPages = repoResult.total === 0 ? 0 : Math.ceil(repoResult.total / size);

    return {
      items,
      page,
      size,
      total: repoResult.total,
      total_pages: totalPages,
    };
  }

  async getConversationById(
    actor: ActorContext,
    conversationId: string,
  ): Promise<ConversationSummaryView> {
    const trimmedId = conversationId.trim();
    if (!trimmedId) {
      throw DomainException.invalidInput('conversationId is required');
    }

    const found = await this.repository.findByIdForActor(trimmedId, actor.userId);
    if (!found) {
      throw DomainException.conversationNotFound(trimmedId);
    }

    const activeParticipantUserIds = found.participants
      .filter((p) => p.status === ParticipantStatus.ACTIVE)
      .map((p) => p.user_id);

    const allowed = canViewConversation({
      actor,
      conversationShopId: found.conversation.shop_id,
      activeParticipantUserIds,
    });

    if (!allowed) {
      throw DomainException.forbidden('Actor does not have access to this conversation', {
        conversation_id: trimmedId,
      });
    }

    const isDirectParticipant = activeParticipantUserIds.includes(actor.userId);
    if (
      !isDirectParticipant &&
      (actor.roles.includes('SUPPORT_AGENT') || actor.roles.includes('ADMIN'))
    ) {
      await this.auditService?.record({
        actorUserId: actor.userId,
        action: 'CONVERSATION_VIEWED_BY_SUPPORT',
        targetType: 'CONVERSATION',
        targetId: trimmedId,
        metadata: { roles: actor.roles },
      });
    }

    return toConversationSummaryView({
      conversation: found.conversation,
      participants: found.participants,
      actorReadState: found.actorReadState,
    });
  }

  async createOrGetConversation(
    actor: ActorContext,
    dto: CreateConversationDto,
    idempotencyKey?: string,
  ): Promise<{ created: boolean; conversation: ConversationSummaryView }> {
    const config = loadAppConfig();
    const validated = validateCreateConversationInput({
      actor,
      type: dto.type,
      participantUserIds: dto.participant_user_ids,
      shopId: dto.shop_id,
      shopName: dto.shop_name,
      contextType: dto.context_type,
      contextId: dto.context_id,
      contextLabel: dto.context_label,
      maxParticipants: config.conversationParticipantMax,
    });

    const participantKey = buildDeterministicParticipantKey({
      type: validated.type,
      participantUserIds: validated.participantUserIds,
      shopId: validated.shopId,
      contextType: validated.contextType,
      contextId: validated.contextId,
    });

    // Fast path: deterministic deduplication
    const existing = await this.repository.findByParticipantKey(participantKey);
    if (existing) {
      const activeUserIds = existing.participants
        .filter((p) => p.status === ParticipantStatus.ACTIVE)
        .map((p) => p.user_id);

      if (
        !canViewConversation({
          actor,
          conversationShopId: existing.conversation.shop_id,
          activeParticipantUserIds: activeUserIds,
        })
      ) {
        throw DomainException.forbidden('Actor cannot access existing conversation');
      }

      const hydrated = await this.repository.findByIdForActor(
        existing.conversation._id,
        actor.userId,
      );
      return {
        created: false,
        conversation: toConversationSummaryView({
          conversation: existing.conversation,
          participants: existing.participants,
          actorReadState: hydrated?.actorReadState ?? null,
        }),
      };
    }

    const now = new Date();
    const conversationId = `cv-${generateUuidV7()}`;
    const participants: ParticipantRecord[] = validated.participantUserIds.map((userId) => ({
      _id: `pt-${generateUuidV7()}`,
      conversation_id: conversationId,
      user_id: userId,
      display_name: null,
      shop_id: validated.shopId,
      role: resolveParticipantRole({
        userId,
        actor,
        conversationType: validated.type,
        shopId: validated.shopId,
      }),
      status: ParticipantStatus.ACTIVE,
      joined_at: now,
      left_at: null,
    }));

    const readStates: ReadStateRecord[] = validated.participantUserIds.map((userId) => ({
      _id: `rs-${generateUuidV7()}`,
      conversation_id: conversationId,
      user_id: userId,
      delivered_sequence: 0,
      last_read_sequence: 0,
      updated_at: now,
    }));

    const eventId = `evt-${generateUuidV7()}`;
    const result = await this.repository.createAtomic({
      conversation: {
        _id: conversationId,
        type: validated.type,
        status: ConversationStatus.ACTIVE,
        participant_key: participantKey,
        context_type: validated.contextType,
        context_id: validated.contextId,
        context_label: validated.contextLabel,
        shop_id: validated.shopId,
        shop_name: validated.shopName,
        shop_logo_url: null,
        last_message_sequence: 0,
        last_message_preview: null,
        last_message_sender_id: null,
        last_message_at: null,
        created_by: actor.userId,
      },
      participants,
      readStates,
      outboxEvent: {
        _id: eventId,
        event_id: eventId,
        aggregate_id: conversationId,
        event_type: 'conversation.created',
        topic: process.env.KAFKA_TOPIC_MESSAGE_EVENTS || 'message.events.v1',
        payload: {
          event_id: eventId,
          conversation_id: conversationId,
          type: validated.type,
          shop_id: validated.shopId,
          participant_user_ids: validated.participantUserIds,
          created_by: actor.userId,
          ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
          occurred_at: now.toISOString(),
        },
      },
    });

    return {
      created: result.created,
      conversation: toConversationSummaryView({
        conversation: result.conversation,
        participants: result.participants,
        actorReadState: null,
      }),
    };
  }
}
