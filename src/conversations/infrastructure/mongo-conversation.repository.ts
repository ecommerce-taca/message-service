import { Injectable, Optional } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, FilterQuery, Model } from 'mongoose';
import { DomainException } from '../../common/errors/domain.exception';
import { OutboxStatus, ParticipantStatus } from '../../database/domain/enums';
import {
  Conversation,
  ConversationDocument,
  OutboxEvent,
  OutboxEventDocument,
  Participant,
  ParticipantDocument,
  ReadState,
  ReadStateDocument,
} from '../../database/infrastructure/schemas';
import {
  ConversationRecord,
  CreateConversationCommand,
  IConversationRepository,
  ListConversationsFilter,
  ListConversationsRepoResult,
  ParticipantRecord,
  ReadStateRecord,
} from '../domain/conversation.repository.port';

function isMongoDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

function isMongoConnectivityError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return /Mongo(Network|ServerSelection|TopologyClosed|NotConnected|PoolCleared|Timeout)/i.test(
    err.name,
  );
}

@Injectable()
export class MongoConversationRepository implements IConversationRepository {
  constructor(
    @Optional() @InjectConnection() private readonly connection?: Connection,
    @Optional()
    @InjectModel(Conversation.name)
    private readonly conversationModel?: Model<ConversationDocument>,
    @Optional()
    @InjectModel(Participant.name)
    private readonly participantModel?: Model<ParticipantDocument>,
    @Optional()
    @InjectModel(ReadState.name)
    private readonly readStateModel?: Model<ReadStateDocument>,
    @Optional()
    @InjectModel(OutboxEvent.name)
    private readonly outboxModel?: Model<OutboxEventDocument>,
  ) {}

  private requireDeps() {
    if (
      !this.connection ||
      !this.conversationModel ||
      !this.participantModel ||
      !this.readStateModel ||
      !this.outboxModel
    ) {
      throw DomainException.dependencyUnavailable({
        dependency: 'mongodb',
        reason: 'MongoDB connection is not configured',
      });
    }
    return {
      connection: this.connection,
      conversationModel: this.conversationModel,
      participantModel: this.participantModel,
      readStateModel: this.readStateModel,
      outboxModel: this.outboxModel,
    };
  }

  async listForActor(filter: ListConversationsFilter): Promise<ListConversationsRepoResult> {
    const { conversationModel, participantModel, readStateModel } = this.requireDeps();
    try {
      const mongoFilter: FilterQuery<ConversationDocument> = {};
      if (filter.status) {
        mongoFilter.status = filter.status;
      }
      if (filter.type) {
        mongoFilter.type = filter.type;
      }

      if (!filter.includeAllForSupport) {
        const actorParticipations = await participantModel
          .find({
            user_id: filter.actorUserId,
            status: ParticipantStatus.ACTIVE,
          })
          .select({ conversation_id: 1 })
          .lean()
          .exec();

        const participantConvIds = actorParticipations.map((p) => p.conversation_id);
        const orClauses: FilterQuery<ConversationDocument>[] = [];
        if (participantConvIds.length > 0) {
          orClauses.push({ _id: { $in: participantConvIds } });
        }
        if (filter.shopScope.length > 0) {
          orClauses.push({ shop_id: { $in: filter.shopScope } });
        }

        if (orClauses.length === 0) {
          return {
            conversations: [],
            participantsByConv: new Map(),
            readStateByConv: new Map(),
            total: 0,
          };
        }
        mongoFilter.$or = orClauses;
      }

      if (filter.q && filter.q.trim().length > 0) {
        const escaped = filter.q.trim().replace(/[.*+?^$()|[\]\\]/g, '\\$&');
        const regex = new RegExp(escaped, 'i');
        const searchOr: FilterQuery<ConversationDocument>[] = [
          { shop_name: regex },
          { context_label: regex },
          { context_id: regex },
          { last_message_preview: regex },
        ];
        if (mongoFilter.$or) {
          const accessOr = mongoFilter.$or;
          delete mongoFilter.$or;
          mongoFilter.$and = [{ $or: accessOr }, { $or: searchOr }];
        } else {
          mongoFilter.$or = searchOr;
        }
      }

      const skip = (filter.page - 1) * filter.size;
      const [total, conversations] = await Promise.all([
        conversationModel.countDocuments(mongoFilter).exec(),
        conversationModel
          .find(mongoFilter)
          .sort({ last_message_at: -1, created_at: -1 })
          .skip(skip)
          .limit(filter.size)
          .lean<ConversationRecord[]>()
          .exec(),
      ]);

      if (conversations.length === 0) {
        return {
          conversations: [],
          participantsByConv: new Map(),
          readStateByConv: new Map(),
          total,
        };
      }

      const convIds = conversations.map((c) => c._id);
      const [allParticipants, actorReadStates] = await Promise.all([
        participantModel
          .find({ conversation_id: { $in: convIds } })
          .lean<ParticipantRecord[]>()
          .exec(),
        readStateModel
          .find({
            conversation_id: { $in: convIds },
            user_id: filter.actorUserId,
          })
          .lean<ReadStateRecord[]>()
          .exec(),
      ]);

      const participantsByConv = new Map<string, ParticipantRecord[]>();
      for (const p of allParticipants) {
        const list = participantsByConv.get(p.conversation_id) ?? [];
        list.push(p);
        participantsByConv.set(p.conversation_id, list);
      }

      const readStateByConv = new Map<string, ReadStateRecord>();
      for (const rs of actorReadStates) {
        readStateByConv.set(rs.conversation_id, rs);
      }

      return {
        conversations,
        participantsByConv,
        readStateByConv,
        total,
      };
    } catch (err) {
      throw this.translateError(err);
    }
  }

  async findById(conversationId: string): Promise<{
    conversation: ConversationRecord;
    participants: ParticipantRecord[];
    actorReadState: ReadStateRecord | null;
  } | null> {
    return this.findByIdForActor(conversationId, '');
  }

  async findByIdForActor(
    conversationId: string,
    actorUserId: string,
  ): Promise<{
    conversation: ConversationRecord;
    participants: ParticipantRecord[];
    actorReadState: ReadStateRecord | null;
  } | null> {
    const { conversationModel, participantModel, readStateModel } = this.requireDeps();
    try {
      const conversation = await conversationModel
        .findById(conversationId)
        .lean<ConversationRecord>()
        .exec();

      if (!conversation) {
        return null;
      }

      const [participants, actorReadState] = await Promise.all([
        participantModel
          .find({ conversation_id: conversationId })
          .lean<ParticipantRecord[]>()
          .exec(),
        actorUserId
          ? readStateModel
              .findOne({ conversation_id: conversationId, user_id: actorUserId })
              .lean<ReadStateRecord>()
              .exec()
          : Promise.resolve(null),
      ]);

      return {
        conversation,
        participants,
        actorReadState: actorReadState ?? null,
      };
    } catch (err) {
      throw this.translateError(err);
    }
  }

  async findByParticipantKey(participantKey: string): Promise<{
    conversation: ConversationRecord;
    participants: ParticipantRecord[];
  } | null> {
    const { conversationModel, participantModel } = this.requireDeps();
    try {
      const conversation = await conversationModel
        .findOne({ participant_key: participantKey })
        .lean<ConversationRecord>()
        .exec();

      if (!conversation) {
        return null;
      }

      const participants = await participantModel
        .find({ conversation_id: conversation._id })
        .lean<ParticipantRecord[]>()
        .exec();

      return { conversation, participants };
    } catch (err) {
      throw this.translateError(err);
    }
  }

  async createAtomic(cmd: CreateConversationCommand): Promise<{
    created: boolean;
    conversation: ConversationRecord;
    participants: ParticipantRecord[];
  }> {
    const { connection, conversationModel, participantModel, readStateModel, outboxModel } = this.requireDeps();
    const session = await connection.startSession();
    try {
      await session.withTransaction(async () => {
        await conversationModel.create([cmd.conversation], { session });
        await participantModel.insertMany(cmd.participants, { session });
        await readStateModel.insertMany(cmd.readStates, { session });
        await outboxModel.create(
          [
            {
              ...cmd.outboxEvent,
              status: OutboxStatus.PENDING,
              retry_count: 0,
              created_at: new Date(),
              published_at: null,
            },
          ],
          { session },
        );
      });

      return {
        created: true,
        conversation: cmd.conversation,
        participants: cmd.participants,
      };
    } catch (err) {
      if (isMongoDuplicateKeyError(err)) {
        const existing = await this.findByParticipantKey(cmd.conversation.participant_key);
        if (existing) {
          return {
            created: false,
            conversation: existing.conversation,
            participants: existing.participants,
          };
        }
      }
      throw this.translateError(err);
    } finally {
      await session.endSession();
    }
  }

  private translateError(err: unknown): Error {
    if (err instanceof DomainException) {
      return err;
    }
    if (isMongoConnectivityError(err)) {
      return DomainException.dependencyUnavailable({ dependency: 'mongodb' }, err);
    }
    return DomainException.internalError(err);
  }
}
