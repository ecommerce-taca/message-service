export const KAFKA_TOPICS = {
  MESSAGE_EVENTS: 'message.events.v1',
  NOTIFICATION_COMMANDS: 'notification.commands.v1',
  MESSAGE_EVENTS_DLQ: 'message.events.dlq.v1',
  USER_EVENTS: 'user.events.v1',
  SHOP_EVENTS: 'shop.events.v1',
  ORDER_EVENTS: 'order.events.v1',
  CATALOG_EVENTS: 'catalog.events.v1',
} as const;

export const CONSUMED_KAFKA_TOPICS = [
  KAFKA_TOPICS.USER_EVENTS,
  KAFKA_TOPICS.SHOP_EVENTS,
  KAFKA_TOPICS.ORDER_EVENTS,
  KAFKA_TOPICS.CATALOG_EVENTS,
] as const;

export type KafkaHeaderValue = string | Buffer | (string | Buffer)[] | undefined;
export type KafkaHeaders = Record<string, KafkaHeaderValue>;

export interface IncomingKafkaEventEnvelope {
  event_id: string;
  event_type: string;
  source: string;
  occurred_at: string;
  trace_id?: string;
  payload: Record<string, unknown>;
}

export interface NotificationCommandPayload {
  event_id: string;
  schema_version: 1;
  command_type: 'MESSAGE_RECEIVED';
  occurred_at: string;
  dedupe_key: string;
  user_id: string;
  channel: 'IN_APP';
  template: 'message-received-v1';
  data: {
    conversation_id: string;
    message_id: string;
    sender_user_id: string;
    preview: string;
  };
}
