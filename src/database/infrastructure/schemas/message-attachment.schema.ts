import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { AttachmentStatus } from '../../domain/enums';

export type MessageAttachmentDocument = HydratedDocument<MessageAttachment>;

@Schema({
  collection: 'message_attachments',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  versionKey: false,
})
export class MessageAttachment {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: String, required: true })
  media_id: string;

  @Prop({ type: String, required: true })
  conversation_id: string;

  @Prop({ type: String, default: null })
  message_id: string | null;

  @Prop({ type: String, required: true })
  uploader_id: string;

  @Prop({ type: String, required: true })
  object_key: string;

  @Prop({ type: String, required: true })
  content_type: string;

  @Prop({ type: Number, required: true, min: 1, max: 20 * 1024 * 1024 })
  size_bytes: number;

  @Prop({ type: String, required: true })
  sha256: string;

  @Prop({
    type: String,
    enum: Object.values(AttachmentStatus),
    default: AttachmentStatus.UPLOADING,
    required: true,
  })
  status: AttachmentStatus;

  @Prop({ type: Number, default: 0, min: 0 })
  sort_order: number;

  created_at?: Date;
  updated_at?: Date;
}

export const MessageAttachmentSchema = SchemaFactory.createForClass(MessageAttachment);

MessageAttachmentSchema.index({ object_key: 1 }, { unique: true, name: 'uq_attachments_object_key' });
MessageAttachmentSchema.index({ message_id: 1, status: 1, sort_order: 1 }, { name: 'idx_attachments_msg_status_order' });
MessageAttachmentSchema.index({ message_id: 1, sha256: 1 }, { name: 'idx_attachments_msg_sha256' });
