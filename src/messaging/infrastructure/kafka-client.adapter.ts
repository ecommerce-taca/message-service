import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Consumer, Kafka, Producer, logLevel } from 'kafkajs';
import { IncomingEventsProcessor } from '../application/incoming-events.processor';
import { EventPublisherPort, PublishEventMessage } from '../domain/event-publisher.port';
import { CONSUMED_KAFKA_TOPICS, KAFKA_TOPICS } from '../domain/kafka.types';

@Injectable()
export class KafkaClientAdapter implements EventPublisherPort, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(KafkaClientAdapter.name);
  private readonly kafka: Kafka;
  private producer: Producer | null = null;
  private consumer: Consumer | null = null;
  private producerConnected = false;

  constructor(
    private readonly configService: ConfigService,
    private readonly incomingProcessor: IncomingEventsProcessor,
  ) {
    const brokersRaw = this.configService.get<string>('KAFKA_BROKERS') ?? 'localhost:9092';
    const brokers = brokersRaw
      .split(',')
      .map((b) => b.trim())
      .filter((b) => b.length > 0);
    const clientId = this.configService.get<string>('KAFKA_CLIENT_ID') ?? 'message-service';

    this.kafka = new Kafka({
      clientId,
      brokers: brokers.length > 0 ? brokers : ['localhost:9092'],
      logLevel: logLevel.NOTHING,
      retry: {
        initialRetryTime: 200,
        retries: 2,
      },
    });
  }

  onModuleInit(): void {
    const nodeEnv = process.env.NODE_ENV ?? this.configService.get<string>('NODE_ENV');
    const consumerEnabled = this.configService.get<string>('KAFKA_CONSUMER_ENABLED');
    if (nodeEnv === 'test' || consumerEnabled === 'false') {
      return;
    }

    void this.startConsumerSafely();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.consumer) {
      try {
        await this.consumer.disconnect();
      } catch {
        // Ignore disconnect errors on shutdown
      }
      this.consumer = null;
    }
    if (this.producer) {
      try {
        await this.producer.disconnect();
      } catch {
        // Ignore disconnect errors on shutdown
      }
      this.producer = null;
      this.producerConnected = false;
    }
  }

  async publish(message: PublishEventMessage): Promise<void> {
    if (!this.producer) {
      this.producer = this.kafka.producer();
    }
    if (!this.producerConnected) {
      await this.producer.connect();
      this.producerConnected = true;
    }

    await this.producer.send({
      topic: message.topic,
      messages: [
        {
          key: message.key,
          value: message.value,
          headers: message.headers,
        },
      ],
    });
  }

  private async ensureTopicsBestEffort(): Promise<void> {
    const admin = this.kafka.admin();
    try {
      await admin.connect();
      await admin.createTopics({
        waitForLeaders: true,
        topics: Object.values(KAFKA_TOPICS).map((topic) => ({
          topic,
          numPartitions: 1,
          replicationFactor: 1,
        })),
      });
    } catch {
      // Topic may already exist or broker manages topics externally
    } finally {
      try {
        await admin.disconnect();
      } catch {
        // Ignore
      }
    }
  }

  private async startConsumerSafely(): Promise<void> {
    try {
      await this.ensureTopicsBestEffort();
      const groupId =
        this.configService.get<string>('KAFKA_CONSUMER_GROUP_ID') ?? 'message-service-group';
      const consumer = this.kafka.consumer({ groupId });
      await consumer.connect();
      for (const topic of CONSUMED_KAFKA_TOPICS) {
        await consumer.subscribe({ topic, fromBeginning: false });
      }
      await consumer.run({
        eachMessage: async ({ topic, message }) => {
          if (!message.value) {
            return;
          }
          try {
            await this.incomingProcessor.processRawMessage(
              topic,
              message.value.toString('utf8'),
              message.headers,
            );
          } catch (err) {
            this.logger.error(
              `Error processing Kafka message on ${topic}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        },
      });
      this.consumer = consumer;
      this.logger.log(`Kafka consumer subscribed to ${CONSUMED_KAFKA_TOPICS.join(', ')}`);
    } catch (err) {
      this.logger.warn(
        `Kafka consumer unavailable at startup (running degraded without Kafka): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
