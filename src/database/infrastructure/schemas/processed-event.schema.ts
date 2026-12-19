import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { ProcessedEventStatus } from '../../domain/enums';

export type ProcessedEventDocument = HydratedDocument<ProcessedEvent>;

@Schema({
  collection: 'processed_events',
  versionKey: false,
})
export class ProcessedEvent {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: String, required: true })
  event_id: string;

  @Prop({ type: String, required: true })
  event_type: string;

  @Prop({ type: String, required: true })
  source: string;

  @Prop({
    type: String,
    enum: Object.values(ProcessedEventStatus),
    default: ProcessedEventStatus.PROCESSED,
    required: true,
  })
  status: ProcessedEventStatus;

  @Prop({ type: Date, default: () => new Date(), required: true })
  processed_at: Date;
}

export const ProcessedEventSchema = SchemaFactory.createForClass(ProcessedEvent);

ProcessedEventSchema.index({ event_id: 1 }, { unique: true, name: 'uq_processed_events_event_id' });
