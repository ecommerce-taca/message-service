export const EVENT_PUBLISHER_PORT = Symbol('EVENT_PUBLISHER_PORT');

export interface PublishEventMessage {
  topic: string;
  key: string;
  value: string;
  headers?: Record<string, string>;
}

export interface EventPublisherPort {
  publish(message: PublishEventMessage): Promise<void>;
}
