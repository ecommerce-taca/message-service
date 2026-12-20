import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  MessageAudit,
  MessageAuditDocument,
} from '../../database/infrastructure/schemas/message-audit.schema';
import { generateUuidV7 } from '../utils/uuidv7';

export interface RecordMessageAuditInput {
  actorUserId: string;
  action: string;
  targetType: 'CONVERSATION' | 'MESSAGE' | 'ATTACHMENT';
  targetId: string;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class MessageAuditService {
  private readonly logger = new Logger(MessageAuditService.name);

  constructor(
    @Optional()
    @InjectModel(MessageAudit.name)
    private readonly auditModel?: Model<MessageAuditDocument>,
  ) {}

  async record(input: RecordMessageAuditInput): Promise<void> {
    if (!this.auditModel) {
      return;
    }
    try {
      await this.auditModel.create({
        _id: generateUuidV7(),
        actor_user_id: input.actorUserId,
        action: input.action,
        target_type: input.targetType,
        target_id: input.targetId,
        reason: input.reason ?? null,
        metadata: input.metadata ?? {},
        occurred_at: new Date(),
      });
    } catch (error) {
      this.logger.warn(
        `Failed to persist audit record (${input.action} on ${input.targetType}:${input.targetId}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
