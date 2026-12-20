import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { Actor, ActorContext, RequireActorGuard } from '../../common/security/actor-context';
import { HttpRateLimitGuard } from '../../common/security/rate-limit.guard';
import { ConversationsService } from '../application/conversations.service';
import { CreateConversationDto } from '../application/dto/create-conversation.dto';
import { ListConversationsQueryDto } from '../application/dto/list-conversations.query.dto';

@Controller('api/v1/conversations')
@UseGuards(RequireActorGuard, HttpRateLimitGuard)
export class ConversationsController {
  constructor(private readonly conversationsService: ConversationsService) {}

  @Get()
  async listConversations(
    @Actor() actor: ActorContext,
    @Query() query: ListConversationsQueryDto,
  ) {
    const result = await this.conversationsService.listConversations(actor, query);
    return {
      data: result.items,
      meta: {
        page: result.page,
        size: result.size,
        total: result.total,
        total_pages: result.total_pages,
      },
    };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async createConversation(
    @Actor() actor: ActorContext,
    @Body() dto: CreateConversationDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { created, conversation } = await this.conversationsService.createOrGetConversation(
      actor,
      dto,
      idempotencyKey,
    );
    if (!created) {
      res.status(HttpStatus.OK);
    }
    return conversation;
  }

  @Get(':conversationId')
  async getConversationById(
    @Actor() actor: ActorContext,
    @Param('conversationId') conversationId: string,
  ) {
    return this.conversationsService.getConversationById(actor, conversationId);
  }
}
