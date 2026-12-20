import { Module } from '@nestjs/common';
import { ConversationsModule } from '../conversations/conversations.module';
import { AttachmentsService } from './application/attachments.service';
import { OrphanAttachmentCleanupService } from './application/orphan-attachment-cleanup.service';
import { ATTACHMENT_REPOSITORY_PORT } from './domain/attachment.repository.port';
import { OBJECT_STORAGE_PORT } from './domain/object-storage.port';
import { MongoAttachmentRepository } from './infrastructure/mongo-attachment.repository';
import { S3ObjectStorageAdapter } from './infrastructure/s3-object-storage.adapter';
import { AttachmentsController } from './presentation/attachments.controller';

@Module({
  imports: [ConversationsModule],
  controllers: [AttachmentsController],
  providers: [
    AttachmentsService,
    OrphanAttachmentCleanupService,
    {
      provide: ATTACHMENT_REPOSITORY_PORT,
      useClass: MongoAttachmentRepository,
    },
    {
      provide: OBJECT_STORAGE_PORT,
      useClass: S3ObjectStorageAdapter,
    },
  ],
  exports: [AttachmentsService, OrphanAttachmentCleanupService, ATTACHMENT_REPOSITORY_PORT, OBJECT_STORAGE_PORT],
})
export class AttachmentsModule {}
