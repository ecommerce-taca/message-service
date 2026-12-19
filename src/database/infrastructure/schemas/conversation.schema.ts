import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { ContextType, ConversationStatus, ConversationType } from '../../domain/enums';

export type ConversationDocument = HydratedDocument<Conversation>;

@Schema({
  collection: 'conversations',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  versionKey: false,
})
export class Conversation {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: String, enum: Object.values(ConversationType), required: true })
  type: ConversationType;

  @Prop({
    type: String,
    enum: Object.values(ConversationStatus),
    default: ConversationStatus.ACTIVE,
    required: true,
  })
  status: ConversationStatus;

  @Prop({ type: String, required: true })
  participant_key: string;

  @Prop({ type: String, enum: Object.values(ContextType), default: null })
  context_type: ContextType | null;

  @Prop({ type: String, default: null })
  context_id: string | null;

  @Prop({ type: String, default: null })
  context_label: string | null;

  @Prop({ type: String, default: null })
  shop_id: string | null;

  @Prop({ type: String, default: null })
  shop_name: string | null;

  @Prop({ type: String, default: null })
  shop_logo_url: string | null;

  @Prop({ type: Number, default: 0, min: 0 })
  last_message_sequence: number;

  @Prop({ type: String, default: null })
  last_message_preview: string | null;

  @Prop({ type: String, default: null })
  last_message_sender_id: string | null;

  @Prop({ type: Date, default: null })
  last_message_at: Date | null;

  @Prop({ type: String, required: true })
  created_by: string;

  created_at?: Date;
  updated_at?: Date;
}

export const ConversationSchema = SchemaFactory.createForClass(Conversation);

ConversationSchema.index({ participant_key: 1 }, { unique: true, name: 'uq_conversations_participant_key' });
ConversationSchema.index({ shop_id: 1, last_message_at: -1 }, { name: 'idx_conversations_shop_last_msg' });
ConversationSchema.index({ status: 1, last_message_at: -1 }, { name: 'idx_conversations_status_last_msg' });
