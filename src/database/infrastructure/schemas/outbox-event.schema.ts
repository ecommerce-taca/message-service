import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { OutboxStatus } from '../../domain/enums';

export type OutboxEventDocument = HydratedDocument<OutboxEvent>;

@Schema({
  collection: 'outbox_events',
  versionKey: false,
})
export class OutboxEvent {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: String, required: true })
  event_id: string;

  @Prop({ type: String, required: true })
  topic: string;

  @Prop({ type: String, required: true })
  event_type: string;

  @Prop({ type: String, required: true })
  aggregate_id: string;

  @Prop({ type: Object, required: true })
  payload: Record<string, unknown>;

  @Prop({
    type: String,
    enum: Object.values(OutboxStatus),
    default: OutboxStatus.PENDING,
    required: true,
  })
  status: OutboxStatus;

  @Prop({ type: Number, default: 0, min: 0 })
  retry_count: number;

  @Prop({ type: Date, default: () => new Date(), required: true })
  created_at: Date;

  @Prop({ type: Date, default: null })
  published_at: Date | null;
}

export const OutboxEventSchema = SchemaFactory.createForClass(OutboxEvent);

OutboxEventSchema.index({ event_id: 1 }, { unique: true, name: 'uq_outbox_events_event_id' });
OutboxEventSchema.index({ status: 1, created_at: 1 }, { name: 'idx_outbox_status_created' });
