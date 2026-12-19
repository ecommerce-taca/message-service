import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { MessageStatus } from '../../domain/enums';

export type MessageDocument = HydratedDocument<Message>;

@Schema({
  collection: 'messages',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  versionKey: false,
})
export class Message {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: String, required: true })
  conversation_id: string;

  @Prop({ type: Number, required: true, min: 1 })
  sequence: number;

  @Prop({ type: String, required: true })
  sender_id: string;

  @Prop({ type: String, default: null, maxlength: 5000 })
  body: string | null;

  @Prop({ type: [String], default: [] })
  attachment_ids: string[];

  @Prop({
    type: String,
    enum: Object.values(MessageStatus),
    default: MessageStatus.ACCEPTED,
    required: true,
  })
  status: MessageStatus;

  @Prop({ type: Number, default: 1, min: 1, required: true })
  version: number;

  @Prop({ type: String, required: true })
  idempotency_key: string;

  @Prop({ type: String, default: null })
  idempotency_payload_hash: string | null;

  @Prop({ type: String, default: null })
  client_message_id: string | null;

  created_at?: Date;
  updated_at?: Date;
}

export const MessageSchema = SchemaFactory.createForClass(Message);

MessageSchema.index({ conversation_id: 1, sequence: 1 }, { unique: true, name: 'uq_messages_conv_sequence' });
MessageSchema.index(
  { sender_id: 1, conversation_id: 1, idempotency_key: 1 },
  { unique: true, name: 'uq_messages_sender_conv_idem' },
);
MessageSchema.index({ conversation_id: 1, created_at: -1 }, { name: 'idx_messages_conv_created' });
