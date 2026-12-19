import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { loadAppConfig } from '../config/app-config';
import {
  Conversation,
  ConversationSchema,
  Message,
  MessageAttachment,
  MessageAttachmentSchema,
  MessageAudit,
  MessageAuditSchema,
  MessageSchema,
  OutboxEvent,
  OutboxEventSchema,
  Participant,
  ParticipantSchema,
  ProcessedEvent,
  ProcessedEventSchema,
  ReadState,
  ReadStateSchema,
} from './infrastructure/schemas';

export const MESSAGE_MONGOOSE_MODELS = [
  { name: Conversation.name, schema: ConversationSchema },
  { name: Participant.name, schema: ParticipantSchema },
  { name: Message.name, schema: MessageSchema },
  { name: MessageAttachment.name, schema: MessageAttachmentSchema },
  { name: ReadState.name, schema: ReadStateSchema },
  { name: MessageAudit.name, schema: MessageAuditSchema },
  { name: ProcessedEvent.name, schema: ProcessedEventSchema },
  { name: OutboxEvent.name, schema: OutboxEventSchema },
];

@Module({})
export class DatabaseModule {
  static forRoot(uri?: string): DynamicModule {
    const mongoUri = uri ?? loadAppConfig().mongoUri;
    if (!mongoUri || process.env.DISABLE_MONGO_AUTOCONNECT === 'true') {
      return {
        module: DatabaseModule,
      };
    }

    return {
      module: DatabaseModule,
      imports: [
        MongooseModule.forRoot(mongoUri, {
          autoIndex: false,
          lazyConnection: true,
          serverSelectionTimeoutMS: 3000,
        }),
        MongooseModule.forFeature(MESSAGE_MONGOOSE_MODELS),
      ],
      exports: [MongooseModule],
    };
  }
}
