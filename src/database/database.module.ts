import { DynamicModule, Global, Module } from '@nestjs/common';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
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

@Global()
@Module({})
export class DatabaseModule {
  static forRoot(uri?: string): DynamicModule {
    const mongoUri = uri ?? loadAppConfig().mongoUri;
    if (!mongoUri || process.env.DISABLE_MONGO_AUTOCONNECT === 'true') {
      const stubModelProviders = MESSAGE_MONGOOSE_MODELS.map((model) => ({
        provide: getModelToken(model.name),
        useValue: {},
      }));
      return {
        module: DatabaseModule,
        providers: stubModelProviders,
        exports: stubModelProviders,
      };
    }

    return {
      module: DatabaseModule,
      imports: [
        MongooseModule.forRoot(mongoUri, {
          autoIndex: false,
          lazyConnection: true,
          serverSelectionTimeoutMS: 3000,
          connectionFactory: (connection: Connection) => {
            // Note: @nestjs/mongoose skips onConnectionCreate when lazyConnection=true,
            // so we attach error & rejection handlers in connectionFactory to prevent Node from crashing
            // when MongoDB is temporarily unreachable (/health/ready reports 503 cleanly).
            connection.on('error', () => undefined);
            void connection.asPromise().catch(() => undefined);
            return connection;
          },
        }),
        MongooseModule.forFeature(MESSAGE_MONGOOSE_MODELS),
      ],
      exports: [MongooseModule],
    };
  }
}
