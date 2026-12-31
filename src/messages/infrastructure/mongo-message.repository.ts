import { Injectable, Optional } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { DomainException } from '../../common/errors/domain.exception';
import { buildPublicAttachmentUrl } from '../../attachments/domain/attachment-policy';
import { generateUuidV7 } from '../../common/utils/uuidv7';

const prefixedUuidV7 = (prefix: string): string => `${prefix}-${generateUuidV7()}`;
import {
  AttachmentStatus,
  ConversationStatus,
  ConversationType,
  MessageStatus,
  OutboxStatus,
  ParticipantStatus,
  ReadCursorSnapshot,
} from '../../database/domain/enums';
import {
  Conversation,
  ConversationDocument,
  Message,
  MessageAttachment,
  MessageAttachmentDocument,
  MessageDocument,
  OutboxEvent,
  OutboxEventDocument,
  Participant,
  ParticipantDocument,
  ReadState,
  ReadStateDocument,
} from '../../database/infrastructure/schemas';
import { WRITABLE_CONVERSATION_STATUSES } from '../../conversations/domain/conversation-policy';
import {
  DELETED_MESSAGE_PREVIEW,
  computeMonotonicReadCursors,
} from '../domain/message-policy';
import {
  DeleteMessageCommand,
  EditMessageCommand,
  ListMessagesPageRecord,
  ListMessagesQuery,
  MessageRepositoryPort,
  SendMessageCommand,
} from '../domain/message.repository.port';
import {
  ConversationAccessRecord,
  PersistedAttachmentRecord,
  PersistedMessageRecord,
  ReadStateView,
  SendMessageOutcome,
} from '../domain/message.types';

function isMongoDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

function toPersistedMessage(doc: {
  _id: string;
  conversation_id: string;
  sequence: number;
  sender_id: string;
  body: string | null;
  attachment_ids?: string[];
  status: MessageStatus;
  version: number;
  idempotency_key: string;
  idempotency_payload_hash?: string | null;
  client_message_id?: string | null;
  created_at?: Date;
  updated_at?: Date;
}): PersistedMessageRecord {
  const now = new Date();
  return {
    _id: doc._id,
    conversation_id: doc.conversation_id,
    sequence: doc.sequence,
    sender_id: doc.sender_id,
    body: doc.body ?? null,
    attachment_ids: doc.attachment_ids ?? [],
    status: doc.status,
    version: doc.version,
    idempotency_key: doc.idempotency_key,
    idempotency_payload_hash: doc.idempotency_payload_hash ?? null,
    client_message_id: doc.client_message_id ?? null,
    created_at: doc.created_at ? new Date(doc.created_at) : now,
    updated_at: doc.updated_at ? new Date(doc.updated_at) : now,
  };
}

function toPersistedAttachment(doc: {
  _id: string;
  conversation_id: string;
  object_key: string;
  content_type: string;
  size_bytes: number;
  status: AttachmentStatus;
}): PersistedAttachmentRecord {
  return {
    _id: doc._id,
    conversation_id: doc.conversation_id,
    content_type: doc.content_type,
    size_bytes: doc.size_bytes,
    status: doc.status,
    public_url:
      doc.status === AttachmentStatus.READY ? buildPublicAttachmentUrl(doc.object_key) : null,
  };
}

@Injectable()
export class MongoMessageRepository implements MessageRepositoryPort {
  constructor(
    @Optional() @InjectConnection() private readonly connection?: Connection,
    @Optional()
    @InjectModel(Conversation.name)
    private readonly conversationModel?: Model<ConversationDocument>,
    @Optional()
    @InjectModel(Participant.name)
    private readonly participantModel?: Model<ParticipantDocument>,
    @Optional()
    @InjectModel(Message.name)
    private readonly messageModel?: Model<MessageDocument>,
    @Optional()
    @InjectModel(MessageAttachment.name)
    private readonly attachmentModel?: Model<MessageAttachmentDocument>,
    @Optional()
    @InjectModel(ReadState.name)
    private readonly readStateModel?: Model<ReadStateDocument>,
    @Optional()
    @InjectModel(OutboxEvent.name)
    private readonly outboxModel?: Model<OutboxEventDocument>,
  ) {}

  private ensureAvailable(): {
    connection: Connection;
    conversationModel: Model<ConversationDocument>;
    participantModel: Model<ParticipantDocument>;
    messageModel: Model<MessageDocument>;
    attachmentModel: Model<MessageAttachmentDocument>;
    readStateModel: Model<ReadStateDocument>;
    outboxModel: Model<OutboxEventDocument>;
  } {
    if (
      !this.connection ||
      !this.conversationModel ||
      !this.participantModel ||
      !this.messageModel ||
      !this.attachmentModel ||
      !this.readStateModel ||
      !this.outboxModel
    ) {
      throw DomainException.dependencyUnavailable({ dependency: 'mongodb' });
    }
    return {
      connection: this.connection,
      conversationModel: this.conversationModel,
      participantModel: this.participantModel,
      messageModel: this.messageModel,
      attachmentModel: this.attachmentModel,
      readStateModel: this.readStateModel,
      outboxModel: this.outboxModel,
    };
  }

  private wrapDbError(err: unknown): never {
    if (err instanceof DomainException) {
      throw err;
    }
    throw DomainException.dependencyUnavailable({ dependency: 'mongodb' }, err);
  }

  private async getRecipientReadState(
    conversationId: string,
    viewerId: string,
  ): Promise<ReadCursorSnapshot | null> {
    const { readStateModel } = this.ensureAvailable();
    const others = await readStateModel
      .find({ conversation_id: conversationId, user_id: { $ne: viewerId } })
      .lean()
      .exec();

    if (others.length === 0) {
      return null;
    }

    let maxDelivered = 0;
    let maxRead = 0;
    for (const rs of others) {
      if (rs.delivered_sequence > maxDelivered) {
        maxDelivered = rs.delivered_sequence;
      }
      if (rs.last_read_sequence > maxRead) {
        maxRead = rs.last_read_sequence;
      }
    }
    return { delivered_sequence: maxDelivered, last_read_sequence: maxRead };
  }

  async findConversationAccess(conversationId: string): Promise<ConversationAccessRecord | null> {
    const { conversationModel, participantModel } = this.ensureAvailable();
    try {
      const conv = await conversationModel.findById(conversationId).lean().exec();
      if (!conv) {
        return null;
      }
      const participants = await participantModel
        .find({ conversation_id: conversationId, status: ParticipantStatus.ACTIVE })
        .select('user_id')
        .lean()
        .exec();

      return {
        _id: conv._id,
        type: conv.type as ConversationType,
        status: conv.status as ConversationStatus,
        shop_id: conv.shop_id ?? null,
        last_message_sequence: conv.last_message_sequence ?? 0,
        activeParticipantUserIds: participants.map((p) => p.user_id),
      };
    } catch (err) {
      this.wrapDbError(err);
    }
  }

  async findMessageById(messageId: string): Promise<PersistedMessageRecord | null> {
    const { messageModel } = this.ensureAvailable();
    try {
      const doc = await messageModel.findById(messageId).lean().exec();
      return doc ? toPersistedMessage(doc) : null;
    } catch (err) {
      this.wrapDbError(err);
    }
  }

  async listMessages(
    query: ListMessagesQuery,
    viewerId: string,
  ): Promise<ListMessagesPageRecord> {
    const { messageModel, attachmentModel } = this.ensureAvailable();
    try {
      const filter: Record<string, unknown> = { conversation_id: query.conversationId };
      const seqCond: Record<string, number> = {};
      if (query.afterSequence !== undefined) {
        seqCond.$gt = query.afterSequence;
      }
      if (query.beforeSequence !== undefined) {
        seqCond.$lt = query.beforeSequence;
      }
      if (Object.keys(seqCond).length > 0) {
        filter.sequence = seqCond;
      }

      const fetchLimit = query.limit + 1;
      let docs;
      if (query.beforeSequence !== undefined && query.afterSequence === undefined) {
        // Backward cursor: fetch latest N before cursor, then reverse to ascending sequence
        docs = await messageModel
          .find(filter)
          .sort({ sequence: -1 })
          .limit(fetchLimit)
          .lean()
          .exec();
        const hasMore = docs.length > query.limit;
        const sliced = hasMore ? docs.slice(0, query.limit) : docs;
        sliced.reverse();
        docs = sliced;

        const allAttIds = [...new Set(docs.flatMap((m) => m.attachment_ids ?? []))];
        const [attDocs, recipientReadState] = await Promise.all([
          allAttIds.length > 0
            ? attachmentModel.find({ _id: { $in: allAttIds } }).lean().exec()
            : Promise.resolve([]),
          this.getRecipientReadState(query.conversationId, viewerId),
        ]);

        const attachmentsById = new Map<string, PersistedAttachmentRecord>();
        for (const a of attDocs) {
          attachmentsById.set(a._id, toPersistedAttachment(a));
        }

        return {
          messages: docs.map(toPersistedMessage),
          attachmentsById,
          recipientReadState,
          hasMore,
        };
      }

      // Forward cursor (default or after_sequence): ascending sequence
      const forwardDocs = await messageModel
        .find(filter)
        .sort({ sequence: 1 })
        .limit(fetchLimit)
        .lean()
        .exec();

      const hasMore = forwardDocs.length > query.limit;
      const sliced = hasMore ? forwardDocs.slice(0, query.limit) : forwardDocs;

      const allAttIds = [...new Set(sliced.flatMap((m) => m.attachment_ids ?? []))];
      const [attDocs, recipientReadState] = await Promise.all([
        allAttIds.length > 0
          ? attachmentModel.find({ _id: { $in: allAttIds } }).lean().exec()
          : Promise.resolve([]),
        this.getRecipientReadState(query.conversationId, viewerId),
      ]);

      const attachmentsById = new Map<string, PersistedAttachmentRecord>();
      for (const a of attDocs) {
        attachmentsById.set(a._id, toPersistedAttachment(a));
      }

      return {
        messages: sliced.map(toPersistedMessage),
        attachmentsById,
        recipientReadState,
        hasMore,
      };
    } catch (err) {
      this.wrapDbError(err);
    }
  }

  private async validateReadyAttachments(
    conversationId: string,
    attachmentIds: string[],
  ): Promise<PersistedAttachmentRecord[]> {
    if (attachmentIds.length === 0) {
      return [];
    }
    const { attachmentModel } = this.ensureAvailable();
    const found = await attachmentModel
      .find({ _id: { $in: attachmentIds }, conversation_id: conversationId })
      .lean()
      .exec();

    if (found.length !== attachmentIds.length) {
      throw DomainException.attachmentInvalid(
        'One or more attachments do not exist in this conversation',
        { attachment_ids: attachmentIds },
      );
    }

    const notReady = found.filter((a) => a.status !== AttachmentStatus.READY);
    if (notReady.length > 0) {
      throw DomainException.attachmentInvalid(
        'All attachments must be in READY status before sending',
        {
          invalid_attachments: notReady.map((a) => ({
            attachment_id: a._id,
            status: a.status,
          })),
        },
      );
    }

    return found.map(toPersistedAttachment);
  }

  async sendMessageAtomically(cmd: SendMessageCommand): Promise<SendMessageOutcome> {
    const {
      connection,
      conversationModel,
      messageModel,
      attachmentModel,
      readStateModel,
      outboxModel,
    } = this.ensureAvailable();

    try {
      // Fast-path idempotency check
      const existing = await messageModel
        .findOne({
          sender_id: cmd.senderId,
          conversation_id: cmd.conversationId,
          idempotency_key: cmd.idempotencyKey,
        })
        .lean()
        .exec();

      if (existing) {
        if (
          existing.idempotency_payload_hash &&
          existing.idempotency_payload_hash !== cmd.payloadHash
        ) {
          throw DomainException.idempotencyConflict({
            idempotency_key: cmd.idempotencyKey,
          });
        }
        const [attDocs, recipientReadState] = await Promise.all([
          existing.attachment_ids?.length
            ? attachmentModel.find({ _id: { $in: existing.attachment_ids } }).lean().exec()
            : Promise.resolve([]),
          this.getRecipientReadState(cmd.conversationId, cmd.senderId),
        ]);
        return {
          created: false,
          message: toPersistedMessage(existing),
          attachments: attDocs.map(toPersistedAttachment),
          recipientReadState,
        };
      }

      // Validate READY attachments before starting write transaction
      const validatedAttachments = await this.validateReadyAttachments(
        cmd.conversationId,
        cmd.attachmentIds,
      );

      const session = await connection.startSession();
      let createdDoc: PersistedMessageRecord | null = null;

      try {
        await session.withTransaction(async () => {
          const now = new Date();
          const updatedConv = await conversationModel
            .findOneAndUpdate(
              {
                _id: cmd.conversationId,
                status: { $in: [...WRITABLE_CONVERSATION_STATUSES] },
              },
              {
                $inc: { last_message_sequence: 1 },
                $set: {
                  last_message_preview: cmd.preview,
                  last_message_sender_id: cmd.senderId,
                  last_message_at: now,
                  updated_at: now,
                },
              },
              { new: true, session },
            )
            .lean()
            .exec();

          if (!updatedConv) {
            throw DomainException.conversationClosed(cmd.conversationId);
          }

          const sequence = updatedConv.last_message_sequence;
          const messageId = prefixedUuidV7('msg');

          await messageModel.create(
            [
              {
                _id: messageId,
                conversation_id: cmd.conversationId,
                sequence,
                sender_id: cmd.senderId,
                body: cmd.body,
                attachment_ids: cmd.attachmentIds,
                status: MessageStatus.ACCEPTED,
                version: 1,
                idempotency_key: cmd.idempotencyKey,
                idempotency_payload_hash: cmd.payloadHash,
                client_message_id: cmd.clientMessageId,
                created_at: now,
                updated_at: now,
              },
            ],
            { session },
          );

          if (cmd.attachmentIds.length > 0) {
            await attachmentModel.updateMany(
              { _id: { $in: cmd.attachmentIds }, conversation_id: cmd.conversationId },
              { $set: { message_id: messageId, updated_at: now } },
              { session },
            );
          }

          // Sender has implicitly delivered & read their own message
          await readStateModel.updateOne(
            { conversation_id: cmd.conversationId, user_id: cmd.senderId },
            {
              $max: { delivered_sequence: sequence, last_read_sequence: sequence },
              $set: { delivered_at: now, read_at: now, updated_at: now },
            },
            { upsert: true, session },
          );

          await outboxModel.create(
            [
              {
                _id: prefixedUuidV7('out'),
                event_id: prefixedUuidV7('evt'),
                event_type: 'message.created',
                aggregate_type: 'message',
                aggregate_id: messageId,
                topic: 'message.events.v1',
                partition_key: cmd.conversationId,
                payload: {
                  message_id: messageId,
                  conversation_id: cmd.conversationId,
                  sequence,
                  sender_id: cmd.senderId,
                  sender_user_id: cmd.senderId,
                  preview: cmd.preview,
                  has_attachments: cmd.attachmentIds.length > 0,
                  created_at: now.toISOString(),
                },
                status: OutboxStatus.PENDING,
                retry_count: 0,
                next_retry_at: now,
                trace_id: cmd.traceId,
              },
            ],
            { session },
          );

          createdDoc = {
            _id: messageId,
            conversation_id: cmd.conversationId,
            sequence,
            sender_id: cmd.senderId,
            body: cmd.body,
            attachment_ids: cmd.attachmentIds,
            status: MessageStatus.ACCEPTED,
            version: 1,
            idempotency_key: cmd.idempotencyKey,
            idempotency_payload_hash: cmd.payloadHash,
            client_message_id: cmd.clientMessageId,
            created_at: now,
            updated_at: now,
          };
        });
      } catch (txErr) {
        if (isMongoDuplicateKeyError(txErr)) {
          // Concurrent identical Idempotency-Key race recovery
          const winner = await messageModel
            .findOne({
              sender_id: cmd.senderId,
              conversation_id: cmd.conversationId,
              idempotency_key: cmd.idempotencyKey,
            })
            .lean()
            .exec();
          if (winner) {
            if (
              winner.idempotency_payload_hash &&
              winner.idempotency_payload_hash !== cmd.payloadHash
            ) {
              throw DomainException.idempotencyConflict({
                idempotency_key: cmd.idempotencyKey,
              });
            }
            const recipientReadState = await this.getRecipientReadState(
              cmd.conversationId,
              cmd.senderId,
            );
            return {
              created: false,
              message: toPersistedMessage(winner),
              attachments: validatedAttachments,
              recipientReadState,
            };
          }
        }
        throw txErr;
      } finally {
        await session.endSession();
      }

      if (!createdDoc) {
        throw DomainException.internalError();
      }

      const recipientReadState = await this.getRecipientReadState(
        cmd.conversationId,
        cmd.senderId,
      );

      return {
        created: true,
        message: createdDoc,
        attachments: validatedAttachments,
        recipientReadState,
      };
    } catch (err) {
      this.wrapDbError(err);
    }
  }

  async editMessageAtomically(cmd: EditMessageCommand): Promise<{
    message: PersistedMessageRecord;
    attachments: PersistedAttachmentRecord[];
    recipientReadState: ReadCursorSnapshot | null;
  }> {
    const { connection, conversationModel, messageModel, outboxModel } = this.ensureAvailable();
    try {
      const validatedAttachments = await this.validateReadyAttachments(
        cmd.conversationId,
        cmd.attachmentIds,
      );

      const session = await connection.startSession();
      let updatedDoc = null as PersistedMessageRecord | null;

      try {
        await session.withTransaction(async () => {
          const now = new Date();
          const res = await messageModel
            .findOneAndUpdate(
              {
                _id: cmd.messageId,
                version: cmd.expectedVersion,
                status: { $nin: [MessageStatus.DELETED, MessageStatus.BLOCKED] },
              },
              {
                $set: {
                  body: cmd.body,
                  attachment_ids: cmd.attachmentIds,
                  status: MessageStatus.EDITED,
                  updated_at: now,
                },
                $inc: { version: 1 },
              },
              { new: true, session },
            )
            .lean()
            .exec();

          if (!res) {
            throw DomainException.versionConflict(cmd.expectedVersion);
          }

          // Update conversation preview if editing the latest message
          await conversationModel.updateOne(
            { _id: cmd.conversationId, last_message_sequence: res.sequence },
            { $set: { last_message_preview: cmd.preview, updated_at: now } },
            { session },
          );

          await outboxModel.create(
            [
              {
                _id: prefixedUuidV7('out'),
                event_id: prefixedUuidV7('evt'),
                event_type: 'message.edited',
                aggregate_type: 'message',
                aggregate_id: cmd.messageId,
                topic: 'message.events.v1',
                partition_key: cmd.conversationId,
                payload: {
                  message_id: cmd.messageId,
                  conversation_id: cmd.conversationId,
                  sequence: res.sequence,
                  version: res.version,
                  edited_at: now.toISOString(),
                },
                status: OutboxStatus.PENDING,
                retry_count: 0,
                next_retry_at: now,
                trace_id: cmd.traceId,
              },
            ],
            { session },
          );

          updatedDoc = toPersistedMessage(res);
        });
      } finally {
        await session.endSession();
      }

      if (!updatedDoc) {
        throw DomainException.versionConflict(cmd.expectedVersion);
      }

      const recipientReadState = await this.getRecipientReadState(
        cmd.conversationId,
        updatedDoc.sender_id,
      );
      return {
        message: updatedDoc,
        attachments: validatedAttachments,
        recipientReadState,
      };
    } catch (err) {
      this.wrapDbError(err);
    }
  }

  async softDeleteMessageAtomically(cmd: DeleteMessageCommand): Promise<{
    message: PersistedMessageRecord;
    recipientReadState: ReadCursorSnapshot | null;
  }> {
    const { connection, conversationModel, messageModel, outboxModel } = this.ensureAvailable();
    try {
      const session = await connection.startSession();
      let deletedDoc = null as PersistedMessageRecord | null;

      try {
        await session.withTransaction(async () => {
          const now = new Date();
          const res = await messageModel
            .findOneAndUpdate(
              { _id: cmd.messageId, version: cmd.expectedVersion },
              {
                $set: {
                  body: null,
                  attachment_ids: [],
                  status: MessageStatus.DELETED,
                  updated_at: now,
                },
                $inc: { version: 1 },
              },
              { new: true, session },
            )
            .lean()
            .exec();

          if (!res) {
            throw DomainException.versionConflict(cmd.expectedVersion);
          }

          // Redact conversation preview if deleting the latest message
          await conversationModel.updateOne(
            { _id: cmd.conversationId, last_message_sequence: res.sequence },
            { $set: { last_message_preview: DELETED_MESSAGE_PREVIEW, updated_at: now } },
            { session },
          );

          await outboxModel.create(
            [
              {
                _id: prefixedUuidV7('out'),
                event_id: prefixedUuidV7('evt'),
                event_type: 'message.deleted',
                aggregate_type: 'message',
                aggregate_id: cmd.messageId,
                topic: 'message.events.v1',
                partition_key: cmd.conversationId,
                payload: {
                  message_id: cmd.messageId,
                  conversation_id: cmd.conversationId,
                  sequence: res.sequence,
                  version: res.version,
                  deleted_at: now.toISOString(),
                },
                status: OutboxStatus.PENDING,
                retry_count: 0,
                next_retry_at: now,
                trace_id: cmd.traceId,
              },
            ],
            { session },
          );

          deletedDoc = toPersistedMessage(res);
        });
      } finally {
        await session.endSession();
      }

      if (!deletedDoc) {
        throw DomainException.versionConflict(cmd.expectedVersion);
      }

      const recipientReadState = await this.getRecipientReadState(
        cmd.conversationId,
        deletedDoc.sender_id,
      );
      return {
        message: deletedDoc,
        recipientReadState,
      };
    } catch (err) {
      this.wrapDbError(err);
    }
  }

  async markReadMonotonically(params: {
    conversationId: string;
    userId: string;
    requestedDelivered?: number;
    requestedRead?: number;
    maxSequence: number;
  }): Promise<ReadStateView> {
    const { readStateModel } = this.ensureAvailable();
    try {
      const current = await readStateModel
        .findOne({ conversation_id: params.conversationId, user_id: params.userId })
        .lean()
        .exec();

      const next = computeMonotonicReadCursors({
        currentDelivered: current?.delivered_sequence ?? 0,
        currentRead: current?.last_read_sequence ?? 0,
        requestedDelivered: params.requestedDelivered,
        requestedRead: params.requestedRead,
        maxSequence: params.maxSequence,
      });

      const now = new Date();
      await readStateModel.updateOne(
        { conversation_id: params.conversationId, user_id: params.userId },
        {
          $max: {
            delivered_sequence: next.deliveredSequence,
            last_read_sequence: next.lastReadSequence,
          },
          $set: {
            delivered_at: now,
            ...(params.requestedRead !== undefined ? { read_at: now } : {}),
            updated_at: now,
          },
        },
        { upsert: true },
      );

      return {
        conversation_id: params.conversationId,
        last_read_sequence: next.lastReadSequence,
        delivered_sequence: next.deliveredSequence,
        unread_count: next.unreadCount,
      };
    } catch (err) {
      this.wrapDbError(err);
    }
  }
}
