import { Injectable, Logger, Optional } from '@nestjs/common';
import { MetricsService } from '../../observability/application/metrics.service';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { generateUuidV7 } from '../../common/utils/uuidv7';
import {
  ContextType,
  ConversationStatus,
  ParticipantStatus,
  ProcessedEventStatus,
} from '../../database/domain/enums';
import {
  Conversation,
  ConversationDocument,
} from '../../database/infrastructure/schemas/conversation.schema';
import {
  Participant,
  ParticipantDocument,
} from '../../database/infrastructure/schemas/participant.schema';
import {
  ProcessedEvent,
  ProcessedEventDocument,
} from '../../database/infrastructure/schemas/processed-event.schema';
import { parseIncomingKafkaEvent } from '../domain/event-handler.policy';
import { KafkaHeaders } from '../domain/kafka.types';

export interface ProcessEventOutcome {
  status: 'processed' | 'duplicate' | 'ignored' | 'invalid';
  event_id?: string;
  event_type?: string;
}

@Injectable()
export class IncomingEventsProcessor {
  private readonly logger = new Logger(IncomingEventsProcessor.name);

  constructor(
    @InjectModel(ProcessedEvent.name)
    private readonly processedEventModel: Model<ProcessedEventDocument>,
    @InjectModel(Participant.name)
    private readonly participantModel: Model<ParticipantDocument>,
    @InjectModel(Conversation.name)
    private readonly conversationModel: Model<ConversationDocument>,
    @Optional()
    private readonly metrics?: MetricsService,
  ) {}

  async processRawMessage(
    topic: string,
    rawValue: string,
    headers?: KafkaHeaders,
  ): Promise<ProcessEventOutcome> {
    const envelope = parseIncomingKafkaEvent(rawValue, topic, headers);
    if (!envelope) {
      this.logger.warn(`Ignored malformed Kafka message on topic ${topic}`);
      this.metrics?.recordKafkaConsumed('invalid');
      return { status: 'invalid' };
    }

    const existing = await this.processedEventModel
      .findOne({ event_id: envelope.event_id })
      .select({ _id: 1 })
      .lean()
      .exec();
    if (existing) {
      this.metrics?.recordKafkaConsumed('duplicate');
      return {
        status: 'duplicate',
        event_id: envelope.event_id,
        event_type: envelope.event_type,
      };
    }

    const handled = await this.applyDomainProjection(envelope.event_type, envelope.payload);

    try {
      await this.processedEventModel.create({
        _id: `pe-${generateUuidV7()}`,
        event_id: envelope.event_id,
        event_type: envelope.event_type,
        source: envelope.source,
        status: ProcessedEventStatus.PROCESSED,
        processed_at: new Date(),
      });
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? (err as { code?: number }).code
          : undefined;
      if (code === 11000) {
        return {
          status: 'duplicate',
          event_id: envelope.event_id,
          event_type: envelope.event_type,
        };
      }
      throw err;
    }

    return {
      status: handled ? 'processed' : 'ignored',
      event_id: envelope.event_id,
      event_type: envelope.event_type,
    };
  }

  private async applyDomainProjection(
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<boolean> {
    switch (eventType) {
      case 'user.status_changed': {
        const userId = typeof payload.user_id === 'string' ? payload.user_id : '';
        const rawStatus =
          typeof payload.new_status === 'string'
            ? payload.new_status
            : typeof payload.status === 'string'
              ? payload.status
              : '';
        const newStatus = rawStatus.trim().toUpperCase();
        if (!userId || !newStatus) {
          return false;
        }
        if (newStatus === 'SUSPENDED' || newStatus === 'BANNED') {
          await this.participantModel
            .updateMany(
              { user_id: userId, status: ParticipantStatus.ACTIVE },
              { $set: { status: ParticipantStatus.SUSPENDED } },
            )
            .exec();
        } else if (newStatus === 'ACTIVE') {
          await this.participantModel
            .updateMany(
              { user_id: userId, status: ParticipantStatus.SUSPENDED },
              { $set: { status: ParticipantStatus.ACTIVE } },
            )
            .exec();
        } else if (newStatus === 'DELETED') {
          await this.participantModel
            .updateMany(
              { user_id: userId, status: { $ne: ParticipantStatus.LEFT } },
              { $set: { status: ParticipantStatus.LEFT, left_at: new Date() } },
            )
            .exec();
        }
        return true;
      }

      case 'shop.status_changed': {
        const shopId = typeof payload.shop_id === 'string' ? payload.shop_id : '';
        const rawStatus =
          typeof payload.new_status === 'string'
            ? payload.new_status
            : typeof payload.status === 'string'
              ? payload.status
              : '';
        const newStatus = rawStatus.trim().toUpperCase();
        if (!shopId || !newStatus) {
          return false;
        }
        if (newStatus === 'SUSPENDED' || newStatus === 'CLOSED') {
          await this.conversationModel
            .updateMany(
              { shop_id: shopId, status: ConversationStatus.ACTIVE },
              { $set: { status: ConversationStatus.CLOSED, updated_at: new Date() } },
            )
            .exec();
        }
        return true;
      }

      case 'order.created': {
        const orderId = typeof payload.order_id === 'string' ? payload.order_id : '';
        if (orderId) {
          await this.conversationModel
            .updateMany(
              { context_type: ContextType.ORDER, context_id: orderId },
              { $set: { context_label: 'Order Created', updated_at: new Date() } },
            )
            .exec();
        }
        return true;
      }

      case 'order.cancelled': {
        const orderId = typeof payload.order_id === 'string' ? payload.order_id : '';
        if (!orderId) {
          return false;
        }
        await this.conversationModel
          .updateMany(
            { context_type: ContextType.ORDER, context_id: orderId },
            { $set: { context_label: 'Order Cancelled', updated_at: new Date() } },
          )
          .exec();
        return true;
      }

      case 'product.archived': {
        const productId = typeof payload.product_id === 'string' ? payload.product_id : '';
        if (!productId) {
          return false;
        }
        await this.conversationModel
          .updateMany(
            { context_type: ContextType.PRODUCT, context_id: productId },
            { $set: { context_label: 'Product Archived', updated_at: new Date() } },
          )
          .exec();
        return true;
      }

      default:
        return false;
    }
  }
}
