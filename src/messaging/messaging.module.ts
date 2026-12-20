import { Module } from '@nestjs/common';
import { IncomingEventsProcessor } from './application/incoming-events.processor';
import { OutboxRelayService } from './application/outbox-relay.service';
import { EVENT_PUBLISHER_PORT } from './domain/event-publisher.port';
import { KafkaClientAdapter } from './infrastructure/kafka-client.adapter';

@Module({
  providers: [
    IncomingEventsProcessor,
    OutboxRelayService,
    KafkaClientAdapter,
    {
      provide: EVENT_PUBLISHER_PORT,
      useExisting: KafkaClientAdapter,
    },
  ],
  exports: [OutboxRelayService, IncomingEventsProcessor, EVENT_PUBLISHER_PORT],
})
export class MessagingModule {}
