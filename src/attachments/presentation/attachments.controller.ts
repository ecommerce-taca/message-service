import { Body, Controller, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { Actor, ActorContext, RequireActorGuard } from '../../common/security/actor-context';
import { HttpRateLimitGuard } from '../../common/security/rate-limit.guard';
import { AttachmentsService } from '../application/attachments.service';
import { CompleteAttachmentDto } from '../application/dto/complete-attachment.dto';
import { CreateUploadUrlDto } from '../application/dto/create-upload-url.dto';

@Controller('api/v1')
@UseGuards(RequireActorGuard, HttpRateLimitGuard)
export class AttachmentsController {
  constructor(private readonly attachmentsService: AttachmentsService) {}

  @Post('conversations/:conversationId/attachments/upload-url')
  @HttpCode(HttpStatus.CREATED)
  async createUploadUrl(
    @Actor() actor: ActorContext,
    @Param('conversationId') conversationId: string,
    @Body() dto: CreateUploadUrlDto,
  ) {
    return this.attachmentsService.createUploadUrl(actor, conversationId, dto);
  }

  @Post('attachments/:attachmentId/complete')
  @HttpCode(HttpStatus.OK)
  async completeAttachment(
    @Actor() actor: ActorContext,
    @Param('attachmentId') attachmentId: string,
    @Body() dto: CompleteAttachmentDto,
  ) {
    return this.attachmentsService.completeAttachment(actor, attachmentId, dto);
  }
}
