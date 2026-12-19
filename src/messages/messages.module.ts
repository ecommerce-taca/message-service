import { Module } from '@nestjs/common';
import { MessagesService } from './application/messages.service';
import { MESSAGE_REPOSITORY_PORT } from './domain/message.repository.port';
import { MongoMessageRepository } from './infrastructure/mongo-message.repository';
import { MessagesWsGateway } from './presentation/messages-ws.gateway';
import { MessagesController } from './presentation/messages.controller';

@Module({
  controllers: [MessagesController],
  providers: [
    MessagesService,
    MessagesWsGateway,
    {
      provide: MESSAGE_REPOSITORY_PORT,
      useClass: MongoMessageRepository,
    },
  ],
  exports: [MessagesService],
})
export class MessagesModule {}
