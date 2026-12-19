import { Module } from '@nestjs/common';
import { ConversationsService } from './application/conversations.service';
import { CONVERSATION_REPOSITORY_PORT } from './domain/conversation.repository.port';
import { MongoConversationRepository } from './infrastructure/mongo-conversation.repository';
import { ConversationsController } from './presentation/conversations.controller';

@Module({
  controllers: [ConversationsController],
  providers: [
    ConversationsService,
    {
      provide: CONVERSATION_REPOSITORY_PORT,
      useClass: MongoConversationRepository,
    },
  ],
  exports: [ConversationsService, CONVERSATION_REPOSITORY_PORT],
})
export class ConversationsModule {}
