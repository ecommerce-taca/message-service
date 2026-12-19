import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { ParticipantRole, ParticipantStatus } from '../../domain/enums';

export type ParticipantDocument = HydratedDocument<Participant>;

@Schema({
  collection: 'participants',
  versionKey: false,
})
export class Participant {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: String, required: true })
  conversation_id: string;

  @Prop({ type: String, required: true })
  user_id: string;

  @Prop({ type: String, default: null })
  display_name: string | null;

  @Prop({ type: String, default: null })
  shop_id: string | null;

  @Prop({ type: String, enum: Object.values(ParticipantRole), required: true })
  role: ParticipantRole;

  @Prop({
    type: String,
    enum: Object.values(ParticipantStatus),
    default: ParticipantStatus.ACTIVE,
    required: true,
  })
  status: ParticipantStatus;

  @Prop({ type: Date, default: () => new Date(), required: true })
  joined_at: Date;

  @Prop({ type: Date, default: null })
  left_at: Date | null;
}

export const ParticipantSchema = SchemaFactory.createForClass(Participant);

ParticipantSchema.index({ conversation_id: 1, user_id: 1 }, { unique: true, name: 'uq_participants_conv_user' });
ParticipantSchema.index({ user_id: 1, status: 1, conversation_id: 1 }, { name: 'idx_participants_user_status_conv' });
