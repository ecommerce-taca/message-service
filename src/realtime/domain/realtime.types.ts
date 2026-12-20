export type WsEventName =
  | 'ping'
  | 'pong'
  | 'conversation.join'
  | 'conversation.leave'
  | 'conversation.left'
  | 'message.send'
  | 'message.created'
  | 'message.edited'
  | 'message.deleted'
  | 'message.ack'
  | 'message.delivered'
  | 'message.read'
  | 'message.typing'
  | 'conversation.sync'
  | 'conversation.updated'
  | 'error';

export interface RealtimeEventEnvelope<T = Record<string, unknown>> {
  event: WsEventName;
  data: T;
  trace_id: string;
  timestamp: string;
}
