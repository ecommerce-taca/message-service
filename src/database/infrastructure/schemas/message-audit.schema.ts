import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type MessageAuditDocument = HydratedDocument<MessageAudit>;

@Schema({
  collection: 'message_audits',
  versionKey: false,
})
export class MessageAudit {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: String, required: true })
  actor_user_id: string;

  @Prop({ type: String, required: true })
  action: string;

  @Prop({ type: String, required: true })
  target_type: string;

  @Prop({ type: String, required: true })
  target_id: string;

  @Prop({ type: String, default: null })
  reason: string | null;

  @Prop({ type: Object, default: {} })
  metadata: Record<string, unknown>;

  @Prop({ type: Date, default: () => new Date(), required: true })
  occurred_at: Date;
}

export const MessageAuditSchema = SchemaFactory.createForClass(MessageAudit);

MessageAuditSchema.index({ target_id: 1, occurred_at: -1 }, { name: 'idx_audits_target_occurred' });
MessageAuditSchema.index({ actor_user_id: 1, occurred_at: -1 }, { name: 'idx_audits_actor_occurred' });
