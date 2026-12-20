export const KAFKA_TOPICS = {
  MESSAGE_EVENTS: 'message.events.v1',
  NOTIFICATION_COMMANDS: 'notification.commands.v1',
  MESSAGE_EVENTS_DLQ: 'message.events.dlq.v1',
  AUTH_EVENTS: 'auth.events.v1',
  ORDER_EVENTS: 'order.events.v1',
  CATALOG_EVENTS: 'catalog.events.v1',
} as const;

export const CONSUMED_KAFKA_TOPICS = [
  KAFKA_TOPICS.AUTH_EVENTS,
  KAFKA_TOPICS.ORDER_EVENTS,
  KAFKA_TOPICS.CATALOG_EVENTS,
] as const;

export interface IncomingKafkaEventEnvelope {
  event_id: string;
  event_type: string;
  source: string;
  occurred_at: string;
  trace_id?: string;
  payload: Record<string, unknown>;
}

export interface NotificationCommandPayload {
  command_type: 'MESSAGE_RECEIVED';
  template: 'message-received-v1';
  dedupe_key: string;
  recipient_user_id: string;
  conversation_id: string;
  message_id: string;
  sender_user_id: string;
  preview: string;
  created_at: string;
}
