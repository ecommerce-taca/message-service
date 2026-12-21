import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { MetricsService } from '../../observability/application/metrics.service';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { OutboxStatus, ParticipantStatus } from '../../database/domain/enums';
import { OutboxEvent, OutboxEventDocument } from '../../database/infrastructure/schemas/outbox-event.schema';
import { Participant, ParticipantDocument } from '../../database/infrastructure/schemas/participant.schema';
import { buildNotificationCommand } from '../domain/event-handler.policy';
import { EVENT_PUBLISHER_PORT, EventPublisherPort } from '../domain/event-publisher.port';
import { KAFKA_TOPICS } from '../domain/kafka.types';

export interface OutboxRelayBatchResult {
  published: number;
  failed: number;
  deadLettered: number;
}

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_POLL_INTERVAL_MS = 2000;
const BATCH_SIZE = 50;

@Injectable()
export class OutboxRelayService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelayService.name);
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private isRunning = false;

  constructor(
    @InjectModel(OutboxEvent.name)
    private readonly outboxModel: Model<OutboxEventDocument>,
    @InjectModel(Participant.name)
    private readonly participantModel: Model<ParticipantDocument>,
    @Inject(EVENT_PUBLISHER_PORT)
    private readonly publisher: EventPublisherPort,
    private readonly configService: ConfigService,
    @Optional()
    private readonly metrics?: MetricsService,
  ) {}

  onModuleInit(): void {
    const nodeEnv = process.env.NODE_ENV ?? this.configService.get<string>('NODE_ENV');
    const enabled = this.configService.get<string>('OUTBOX_RELAY_ENABLED');
    if (nodeEnv === 'test' || enabled === 'false') {
      return;
    }

    const intervalMsRaw = Number(
      this.configService.get<string>('OUTBOX_POLL_INTERVAL_MS') ?? DEFAULT_POLL_INTERVAL_MS,
    );
    const intervalMs =
      Number.isFinite(intervalMsRaw) && intervalMsRaw >= 500
        ? intervalMsRaw
        : DEFAULT_POLL_INTERVAL_MS;

    this.pollTimer = setInterval(() => {
      void this.safePoll();
    }, intervalMs);
  }

  onModuleDestroy(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async safePoll(): Promise<void> {
    if (this.isRunning) {
      return;
    }
    this.isRunning = true;
    try {
      await this.relayPendingBatch();
    } catch (err) {
      this.logger.warn(
        `Outbox relay tick failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.isRunning = false;
    }
  }

  async relayPendingBatch(limit?: number): Promise<OutboxRelayBatchResult> {
    const batchSizeRaw = Number(
      this.configService.get<string>('OUTBOX_BATCH_SIZE') ?? process.env.OUTBOX_BATCH_SIZE ?? BATCH_SIZE,
    );
    const effectiveLimit =
      limit ?? (Number.isFinite(batchSizeRaw) && batchSizeRaw > 0 ? batchSizeRaw : BATCH_SIZE);
    const maxRetriesRaw = Number(
      this.configService.get<string>('OUTBOX_RETRY_COUNT') ?? DEFAULT_MAX_RETRIES,
    );
    const maxRetries =
      Number.isFinite(maxRetriesRaw) && maxRetriesRaw >= 1 ? maxRetriesRaw : DEFAULT_MAX_RETRIES;

    const pending = await this.outboxModel
      .find({ status: OutboxStatus.PENDING })
      .sort({ created_at: 1 })
      .limit(effectiveLimit)
      .lean()
      .exec();

    const result: OutboxRelayBatchResult = {
      published: 0,
      failed: 0,
      deadLettered: 0,
    };

    for (const event of pending) {
      try {
        const aggregateType = event.event_type.startsWith('conversation.')
          ? 'CONVERSATION'
          : 'MESSAGE';
        const envelope = JSON.stringify({
          event_id: event.event_id,
          event_type: event.event_type,
          schema_version: 1,
          occurred_at:
            event.created_at instanceof Date
              ? event.created_at.toISOString()
              : new Date().toISOString(),
          aggregate_type: aggregateType,
          aggregate_id: event.aggregate_id,
          payload: event.payload,
        });

        await this.publisher.publish({
          topic: event.topic || KAFKA_TOPICS.MESSAGE_EVENTS,
          key: event.aggregate_id,
          value: envelope,
          headers: {
            event_id: event.event_id,
            event_type: event.event_type,
            schema_version: '1',
            aggregate_type: aggregateType,
            aggregate_id: event.aggregate_id,
          },
        });

        if (event.event_type === 'message.created') {
          await this.emitNotificationCommands(event);
        }

        await this.outboxModel
          .updateOne(
            { _id: event._id },
            {
              $set: {
                status: OutboxStatus.PUBLISHED,
                published_at: new Date(),
              },
            },
          )
          .exec();

        result.published += 1;
        this.metrics?.recordOutboxOutcome('published');
      } catch (err) {
        const nextRetry = (event.retry_count ?? 0) + 1;
        if (nextRetry >= maxRetries) {
          await this.sendToDeadLetter(event, err);
          await this.outboxModel
            .updateOne(
              { _id: event._id },
              {
                $set: {
                  status: OutboxStatus.DEAD_LETTER,
                  retry_count: nextRetry,
                },
              },
            )
            .exec();
          result.deadLettered += 1;
          this.metrics?.recordOutboxOutcome('dead_letter');
        } else {
          await this.outboxModel
            .updateOne(
              { _id: event._id },
              {
                $set: {
                  retry_count: nextRetry,
                },
              },
            )
            .exec();
          result.failed += 1;
          this.metrics?.recordOutboxOutcome('failed');
        }
      }
    }

    return result;
  }

  private async emitNotificationCommands(event: {
    aggregate_id: string;
    payload: Record<string, unknown>;
  }): Promise<void> {
    const conversationId =
      typeof event.payload.conversation_id === 'string'
        ? event.payload.conversation_id
        : event.aggregate_id;
    const messageId =
      typeof event.payload.message_id === 'string' ? event.payload.message_id : '';
    const senderUserId =
      typeof event.payload.sender_user_id === 'string'
        ? event.payload.sender_user_id
        : typeof event.payload.sender_id === 'string'
          ? event.payload.sender_id
          : '';
    const rawPreview =
      typeof event.payload.preview === 'string'
        ? event.payload.preview
        : typeof event.payload.body === 'string'
          ? event.payload.body
          : null;

    if (!conversationId || !messageId || !senderUserId) {
      return;
    }

    const recipients = await this.participantModel
      .find({
        conversation_id: conversationId,
        status: ParticipantStatus.ACTIVE,
        user_id: { $ne: senderUserId },
      })
      .select({ user_id: 1 })
      .lean()
      .exec();

    for (const recipient of recipients) {
      const command = buildNotificationCommand({
        recipientUserId: recipient.user_id,
        conversationId,
        messageId,
        senderUserId,
        rawPreview,
      });

      await this.publisher.publish({
        topic: KAFKA_TOPICS.NOTIFICATION_COMMANDS,
        key: recipient.user_id,
        value: JSON.stringify(command),
        headers: {
          event_id: command.event_id,
          command_type: command.command_type,
          schema_version: String(command.schema_version),
          dedupe_key: command.dedupe_key,
        },
      });
    }
  }

  private async sendToDeadLetter(
    event: {
      event_id: string;
      event_type: string;
      aggregate_id: string;
      topic: string;
      payload: Record<string, unknown>;
    },
    err: unknown,
  ): Promise<void> {
    try {
      await this.publisher.publish({
        topic: KAFKA_TOPICS.MESSAGE_EVENTS_DLQ,
        key: event.aggregate_id,
        value: JSON.stringify({
          original_topic: event.topic,
          event_id: event.event_id,
          event_type: event.event_type,
          aggregate_id: event.aggregate_id,
          error_message: err instanceof Error ? err.message : String(err),
          dead_lettered_at: new Date().toISOString(),
          payload: event.payload,
        }),
        headers: {
          event_id: event.event_id,
          event_type: event.event_type,
        },
      });
    } catch (dlqErr) {
      this.logger.error(
        `Failed to emit DLQ event ${event.event_id}: ${dlqErr instanceof Error ? dlqErr.message : String(dlqErr)}`,
      );
    }
  }
}
