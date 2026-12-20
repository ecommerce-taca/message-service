import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { Actor, ActorContext, RequireActorGuard } from '../../common/security/actor-context';
import { HttpRateLimitGuard } from '../../common/security/rate-limit.guard';
import { DeleteMessageDto } from '../application/dto/delete-message.dto';
import { EditMessageDto } from '../application/dto/edit-message.dto';
import { ListMessagesQueryDto } from '../application/dto/list-messages.query.dto';
import { MarkReadDto } from '../application/dto/mark-read.dto';
import { SendMessageDto } from '../application/dto/send-message.dto';
import { MessagesService } from '../application/messages.service';

@Controller('api/v1')
@UseGuards(RequireActorGuard, HttpRateLimitGuard)
export class MessagesController {
  constructor(private readonly messagesService: MessagesService) {}

  @Get('conversations/:conversationId/messages')
  async listMessages(
    @Actor() actor: ActorContext,
    @Param('conversationId') conversationId: string,
    @Query() query: ListMessagesQueryDto,
  ) {
    const result = await this.messagesService.listMessages(actor, conversationId, query);
    return {
      data: result.items,
      meta: {
        has_more: result.has_more,
        next_after_sequence: result.next_after_sequence,
      },
    };
  }

  @Post('conversations/:conversationId/messages')
  @HttpCode(HttpStatus.CREATED)
  async sendMessage(
    @Actor() actor: ActorContext,
    @Param('conversationId') conversationId: string,
    @Body() dto: SendMessageDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { created, message } = await this.messagesService.sendMessage(
      actor,
      conversationId,
      dto,
      idempotencyKey,
    );
    if (!created) {
      res.status(HttpStatus.OK);
    }
    return message;
  }

  @Patch('messages/:messageId')
  async editMessage(
    @Actor() actor: ActorContext,
    @Param('messageId') messageId: string,
    @Body() dto: EditMessageDto,
  ) {
    return this.messagesService.editMessage(actor, messageId, dto);
  }

  @Delete('messages/:messageId')
  async deleteMessage(
    @Actor() actor: ActorContext,
    @Param('messageId') messageId: string,
    @Body() dto: DeleteMessageDto,
  ) {
    return this.messagesService.deleteMessage(actor, messageId, dto);
  }

  @Patch('conversations/:conversationId/read')
  async markRead(
    @Actor() actor: ActorContext,
    @Param('conversationId') conversationId: string,
    @Body() dto: MarkReadDto,
  ) {
    return this.messagesService.markRead(actor, conversationId, dto);
  }
}
