import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type ReadStateDocument = HydratedDocument<ReadState>;

@Schema({
  collection: 'read_states',
  versionKey: false,
})
export class ReadState {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: String, required: true })
  conversation_id: string;

  @Prop({ type: String, required: true })
  user_id: string;

  @Prop({ type: Number, default: 0, min: 0, required: true })
  delivered_sequence: number;

  @Prop({ type: Number, default: 0, min: 0, required: true })
  last_read_sequence: number;

  @Prop({ type: Date, default: () => new Date(), required: true })
  updated_at: Date;
}

export const ReadStateSchema = SchemaFactory.createForClass(ReadState);

ReadStateSchema.index({ conversation_id: 1, user_id: 1 }, { unique: true, name: 'uq_read_states_conv_user' });
