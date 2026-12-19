import { RealtimeEventEnvelope } from './realtime.types';

export const REALTIME_BROADCASTER_PORT = Symbol('REALTIME_BROADCASTER_PORT');

export interface RealtimeBroadcasterPort {
  broadcastToConversation(
    conversationId: string,
    envelope: RealtimeEventEnvelope,
    excludeUserId?: string,
  ): void;
  broadcastToUsers(userIds: string[], envelope: RealtimeEventEnvelope): void;
}
