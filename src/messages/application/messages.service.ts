import { Inject, Injectable, Optional } from '@nestjs/common';
import { MessageAuditService } from '../../common/audit/message-audit.service';
import { DomainException } from '../../common/errors/domain.exception';
import { extractOrCreateTraceContext } from '../../common/observability/trace-context';
import { ActorContext } from '../../common/security/actor-context';
import { loadAppConfig } from '../../config/app-config';
import {
  canViewConversation,
  canWriteConversation,
  isSupportOrAdmin,
} from '../../conversations/domain/conversation-policy';
import {
  REALTIME_BROADCASTER_PORT,
  RealtimeBroadcasterPort,
} from '../../realtime/domain/realtime-broadcaster.port';
import {
  assertCanDeleteMessage,
  assertCanEditMessage,
  assertConversationWritable,
  buildMessagePreview,
  validateMessagePayload,
} from '../domain/message-policy';
import {
  MESSAGE_REPOSITORY_PORT,
  MessageRepositoryPort,
} from '../domain/message.repository.port';
import {
  ConversationAccessRecord,
  ListMessagesResult,
  MessageView,
  ReadStateView,
} from '../domain/message.types';
import { DeleteMessageDto } from './dto/delete-message.dto';
import { EditMessageDto } from './dto/edit-message.dto';
import { ListMessagesQueryDto } from './dto/list-messages.query.dto';
import { MarkReadDto } from './dto/mark-read.dto';
import { SendMessageDto } from './dto/send-message.dto';
import { mapMessageToView } from './message.mapper';

@Injectable()
export class MessagesService {
  private readonly config = loadAppConfig();

  constructor(
    @Inject(MESSAGE_REPOSITORY_PORT)
    private readonly repo: MessageRepositoryPort,
    @Optional()
    @Inject(REALTIME_BROADCASTER_PORT)
    private readonly broadcaster?: RealtimeBroadcasterPort,
    @Optional()
    private readonly auditService?: MessageAuditService,
  ) {}

  async assertCanAccessConversation(
    actor: ActorContext,
    conversationId: string,
  ): Promise<ConversationAccessRecord> {
    const conv = await this.repo.findConversationAccess(conversationId);
    if (!conv) {
      throw DomainException.conversationNotFound(conversationId);
    }

    const allowed = canViewConversation({
      actor,
      conversationShopId: conv.shop_id,
      activeParticipantUserIds: conv.activeParticipantUserIds,
    });
    if (!allowed) {
      throw DomainException.forbidden('Actor does not have access to this conversation', {
        conversation_id: conversationId,
      });
    }
    return conv;
  }

  async assertCanWriteConversation(
    actor: ActorContext,
    conversationId: string,
  ): Promise<ConversationAccessRecord> {
    const conv = await this.repo.findConversationAccess(conversationId);
    if (!conv) {
      throw DomainException.conversationNotFound(conversationId);
    }

    const allowed = canWriteConversation({
      actor,
      conversationType: conv.type,
      conversationShopId: conv.shop_id,
      activeParticipantUserIds: conv.activeParticipantUserIds,
    });
    if (!allowed) {
      throw DomainException.forbidden('Actor does not have write access to this conversation', {
        conversation_id: conversationId,
      });
    }
    return conv;
  }

  async listMessages(
    actor: ActorContext,
    conversationId: string,
    query: ListMessagesQueryDto,
  ): Promise<ListMessagesResult> {
    const conv = await this.assertCanAccessConversation(actor, conversationId);
    const isDirectParticipant = conv.activeParticipantUserIds.includes(actor.userId);
    const isShopScoped = conv.shop_id !== null && actor.shopScope.includes(conv.shop_id);
    if (!isDirectParticipant && !isShopScoped && isSupportOrAdmin(actor)) {
      await this.auditService?.record({
        actorUserId: actor.userId,
        action: 'CONVERSATION_VIEWED_BY_SUPPORT',
        targetType: 'CONVERSATION',
        targetId: conversationId,
        metadata: {
          roles: actor.roles,
          shop_id: conv.shop_id,
          surface: 'list_messages',
        },
      });
    }

    if (
      query.after_sequence !== undefined &&
      query.before_sequence !== undefined &&
      query.after_sequence >= query.before_sequence
    ) {
      throw DomainException.invalidInput(
        'after_sequence must be strictly less than before_sequence',
        {
          after_sequence: query.after_sequence,
          before_sequence: query.before_sequence,
        },
      );
    }

    const page = await this.repo.listMessages(
      {
        conversationId,
        afterSequence: query.after_sequence,
        beforeSequence: query.before_sequence,
        limit: query.limit ?? 50,
      },
      actor.userId,
    );

    const items: MessageView[] = page.messages.map((msg) => {
      const attachments = msg.attachment_ids
        .map((id) => page.attachmentsById.get(id))
        .filter((a): a is NonNullable<typeof a> => a !== undefined);
      return mapMessageToView({
        message: msg,
        attachments,
        viewerId: actor.userId,
        recipientReadState: page.recipientReadState,
      });
    });

    const lastItem = items.length > 0 ? items[items.length - 1] : null;
    return {
      items,
      has_more: page.hasMore,
      next_after_sequence: lastItem ? lastItem.sequence : (query.after_sequence ?? null),
    };
  }

  async sendMessage(
    actor: ActorContext,
    conversationId: string,
    dto: SendMessageDto,
    idempotencyKey: string | undefined,
  ): Promise<{ created: boolean; message: MessageView }> {
    const cleanIdemKey = idempotencyKey?.trim();
    if (!cleanIdemKey) {
      throw DomainException.invalidInput('Idempotency-Key header is required', {
        header: 'Idempotency-Key',
      });
    }

    const conv = await this.assertCanWriteConversation(actor, conversationId);
    assertConversationWritable(conversationId, conv.status);

    const validated = validateMessagePayload({
      body: dto.body,
      attachmentIds: dto.attachment_ids,
      maxLength: this.config.messageMaxLength,
      maxAttachments: this.config.attachmentMaxCount,
    });

    const traceId = extractOrCreateTraceContext({}).traceId;
    const outcome = await this.repo.sendMessageAtomically({
      conversationId,
      senderId: actor.userId,
      body: validated.body,
      attachmentIds: validated.attachmentIds,
      idempotencyKey: cleanIdemKey,
      payloadHash: validated.payloadHash,
      clientMessageId: dto.client_message_id?.trim() || null,
      preview: buildMessagePreview(validated.body, validated.attachmentIds.length),
      traceId,
    });

    const view = mapMessageToView({
      message: outcome.message,
      attachments: outcome.attachments,
      viewerId: actor.userId,
      recipientReadState: outcome.recipientReadState,
    });

    if (outcome.created && this.broadcaster) {
      const recipientView: MessageView = { ...view, delivery_status: null };
      const nowIso = new Date().toISOString();
      this.broadcaster.broadcastToConversation(
        conversationId,
        {
          event: 'message.created',
          data: recipientView as unknown as Record<string, unknown>,
          trace_id: traceId,
          timestamp: nowIso,
        },
        actor.userId,
      );
      this.broadcaster.broadcastToUsersAndShop?.({
        userIds: conv.activeParticipantUserIds,
        shopId: conv.shop_id,
        excludeUserId: actor.userId,
        envelope: {
          event: 'conversation.updated',
          data: {
            conversation_id: conversationId,
            shop_id: conv.shop_id,
            last_message_id: view.message_id,
            last_message_sequence: view.sequence,
            last_message_preview: buildMessagePreview(validated.body, validated.attachmentIds.length),
            last_message_sender_id: actor.userId,
            last_message_at: view.created_at,
          },
          trace_id: traceId,
          timestamp: nowIso,
        },
      });
    }

    return { created: outcome.created, message: view };
  }

  async editMessage(
    actor: ActorContext,
    messageId: string,
    dto: EditMessageDto,
  ): Promise<MessageView> {
    const existing = await this.repo.findMessageById(messageId);
    if (!existing) {
      throw DomainException.messageNotFound(messageId);
    }

    const conv = await this.assertCanWriteConversation(actor, existing.conversation_id);
    assertConversationWritable(existing.conversation_id, conv.status);

    assertCanEditMessage({
      senderId: existing.sender_id,
      actorUserId: actor.userId,
      status: existing.status,
      currentVersion: existing.version,
      expectedVersion: dto.version,
      createdAt: existing.created_at,
      now: new Date(),
      editWindowMinutes: this.config.editWindowMinutes,
    });

    const validated = validateMessagePayload({
      body: dto.body !== undefined ? dto.body : existing.body,
      attachmentIds: dto.attachment_ids !== undefined ? dto.attachment_ids : existing.attachment_ids,
      maxLength: this.config.messageMaxLength,
      maxAttachments: this.config.attachmentMaxCount,
    });

    const traceId = extractOrCreateTraceContext({}).traceId;
    const updated = await this.repo.editMessageAtomically({
      messageId,
      conversationId: existing.conversation_id,
      expectedVersion: dto.version,
      body: validated.body,
      attachmentIds: validated.attachmentIds,
      preview: buildMessagePreview(validated.body, validated.attachmentIds.length),
      traceId,
    });

    await this.auditService?.record({
      actorUserId: actor.userId,
      action: 'MESSAGE_EDITED',
      targetType: 'MESSAGE',
      targetId: messageId,
      metadata: {
        conversation_id: existing.conversation_id,
        version: updated.message.version,
      },
    });

    const view = mapMessageToView({
      message: updated.message,
      attachments: updated.attachments,
      viewerId: actor.userId,
      recipientReadState: updated.recipientReadState,
    });

    if (this.broadcaster) {
      this.broadcaster.broadcastToConversation(
        existing.conversation_id,
        {
          event: 'message.edited',
          data: { ...view, delivery_status: null },
          trace_id: traceId,
          timestamp: new Date().toISOString(),
        },
        actor.userId,
      );
    }

    return view;
  }

  async deleteMessage(
    actor: ActorContext,
    messageId: string,
    dto: DeleteMessageDto,
  ): Promise<MessageView> {
    const existing = await this.repo.findMessageById(messageId);
    if (!existing) {
      throw DomainException.messageNotFound(messageId);
    }

    const conv = await this.assertCanWriteConversation(actor, existing.conversation_id);
    assertConversationWritable(existing.conversation_id, conv.status);

    assertCanDeleteMessage({
      senderId: existing.sender_id,
      actorUserId: actor.userId,
      currentVersion: existing.version,
      expectedVersion: dto.version,
    });

    const traceId = extractOrCreateTraceContext({}).traceId;
    const deleted = await this.repo.softDeleteMessageAtomically({
      messageId,
      conversationId: existing.conversation_id,
      expectedVersion: dto.version,
      traceId,
    });

    await this.auditService?.record({
      actorUserId: actor.userId,
      action: 'MESSAGE_DELETED',
      targetType: 'MESSAGE',
      targetId: messageId,
      metadata: {
        conversation_id: existing.conversation_id,
        roles: actor.roles,
      },
    });

    const view = mapMessageToView({
      message: deleted.message,
      attachments: [],
      viewerId: actor.userId,
      recipientReadState: deleted.recipientReadState,
    });

    if (this.broadcaster) {
      this.broadcaster.broadcastToConversation(
        existing.conversation_id,
        {
          event: 'message.deleted',
          data: { ...view, delivery_status: null },
          trace_id: traceId,
          timestamp: new Date().toISOString(),
        },
        actor.userId,
      );
    }

    return view;
  }

  async markRead(
    actor: ActorContext,
    conversationId: string,
    dto: MarkReadDto,
  ): Promise<ReadStateView> {
    if (dto.last_read_sequence === undefined && dto.delivered_sequence === undefined) {
      throw DomainException.invalidInput(
        'At least one of last_read_sequence or delivered_sequence is required',
      );
    }

    const conv = await this.assertCanAccessConversation(actor, conversationId);

    const state = await this.repo.markReadMonotonically({
      conversationId,
      userId: actor.userId,
      requestedDelivered: dto.delivered_sequence,
      requestedRead: dto.last_read_sequence,
      maxSequence: conv.last_message_sequence,
    });

    const traceId = extractOrCreateTraceContext({}).traceId;
    if (this.broadcaster) {
      if (dto.last_read_sequence !== undefined) {
        this.broadcaster.broadcastToConversation(
          conversationId,
          {
            event: 'message.read',
            data: {
              conversation_id: conversationId,
              user_id: actor.userId,
              last_read_sequence: state.last_read_sequence,
              delivered_sequence: state.delivered_sequence,
            },
            trace_id: traceId,
            timestamp: new Date().toISOString(),
          },
          actor.userId,
        );
      } else if (dto.delivered_sequence !== undefined) {
        this.broadcaster.broadcastToConversation(
          conversationId,
          {
            event: 'message.delivered',
            data: {
              conversation_id: conversationId,
              user_id: actor.userId,
              delivered_sequence: state.delivered_sequence,
            },
            trace_id: traceId,
            timestamp: new Date().toISOString(),
          },
          actor.userId,
        );
      }
    }

    return state;
  }
}
