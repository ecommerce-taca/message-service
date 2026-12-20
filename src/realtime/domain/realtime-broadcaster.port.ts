import { RealtimeEventEnvelope } from './realtime.types';

export const REALTIME_BROADCASTER_PORT = Symbol('REALTIME_BROADCASTER_PORT');

export interface BroadcastUsersAndShopParams {
  userIds: string[];
  shopId?: string | null;
  envelope: RealtimeEventEnvelope;
  excludeUserId?: string;
}

export interface RealtimeBroadcasterPort {
  broadcastToConversation(
    conversationId: string,
    envelope: RealtimeEventEnvelope,
    excludeUserId?: string,
  ): void;
  broadcastToUsers(userIds: string[], envelope: RealtimeEventEnvelope): void;
  broadcastToUsersAndShop?(params: BroadcastUsersAndShopParams): void;
}
