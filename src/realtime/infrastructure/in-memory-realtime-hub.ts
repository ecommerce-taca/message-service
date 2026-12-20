import { Injectable } from '@nestjs/common';
import { WebSocket } from 'ws';
import {
  BroadcastUsersAndShopParams,
  RealtimeBroadcasterPort,
} from '../domain/realtime-broadcaster.port';
import { RealtimeEventEnvelope } from '../domain/realtime.types';

export interface ConnectedSocketClient {
  socket: WebSocket;
  userId: string;
  shopScope: string[];
  rooms: Set<string>;
  eventTimestamps: number[];
}

@Injectable()
export class InMemoryRealtimeHub implements RealtimeBroadcasterPort {
  private readonly clients = new Map<WebSocket, ConnectedSocketClient>();
  private readonly userSockets = new Map<string, Set<ConnectedSocketClient>>();
  private readonly shopSockets = new Map<string, Set<ConnectedSocketClient>>();
  private readonly rooms = new Map<string, Set<ConnectedSocketClient>>();

  registerClient(
    socket: WebSocket,
    userId: string,
    shopScope: string[] = [],
  ): ConnectedSocketClient {
    const cleanShopScope = [...new Set(shopScope.map((s) => s.trim()).filter(Boolean))];
    const client: ConnectedSocketClient = {
      socket,
      userId,
      shopScope: cleanShopScope,
      rooms: new Set(),
      eventTimestamps: [],
    };
    this.clients.set(socket, client);
    const set = this.userSockets.get(userId) ?? new Set<ConnectedSocketClient>();
    set.add(client);
    this.userSockets.set(userId, set);
    for (const shopId of cleanShopScope) {
      const shopSet = this.shopSockets.get(shopId) ?? new Set<ConnectedSocketClient>();
      shopSet.add(client);
      this.shopSockets.set(shopId, shopSet);
    }
    return client;
  }

  unregisterClient(socket: WebSocket): void {
    const client = this.clients.get(socket);
    if (!client) {
      return;
    }
    for (const roomId of client.rooms) {
      const members = this.rooms.get(roomId);
      if (members) {
        members.delete(client);
        if (members.size === 0) {
          this.rooms.delete(roomId);
        }
      }
    }
    const userSet = this.userSockets.get(client.userId);
    if (userSet) {
      userSet.delete(client);
      if (userSet.size === 0) {
        this.userSockets.delete(client.userId);
      }
    }
    for (const shopId of client.shopScope) {
      const shopSet = this.shopSockets.get(shopId);
      if (shopSet) {
        shopSet.delete(client);
        if (shopSet.size === 0) {
          this.shopSockets.delete(shopId);
        }
      }
    }
    this.clients.delete(socket);
  }

  joinRoom(socket: WebSocket, conversationId: string): void {
    const client = this.clients.get(socket);
    if (!client) {
      return;
    }
    client.rooms.add(conversationId);
    const members = this.rooms.get(conversationId) ?? new Set<ConnectedSocketClient>();
    members.add(client);
    this.rooms.set(conversationId, members);
  }

  leaveRoom(socket: WebSocket, conversationId: string): void {
    const client = this.clients.get(socket);
    if (!client) {
      return;
    }
    client.rooms.delete(conversationId);
    const members = this.rooms.get(conversationId);
    if (members) {
      members.delete(client);
      if (members.size === 0) {
        this.rooms.delete(conversationId);
      }
    }
  }

  checkRateLimit(socket: WebSocket, maxPerMinute: number, nowMs = Date.now()): boolean {
    const client = this.clients.get(socket);
    if (!client) {
      return false;
    }
    const cutoff = nowMs - 60_000;
    while (client.eventTimestamps.length > 0 && client.eventTimestamps[0] < cutoff) {
      client.eventTimestamps.shift();
    }
    if (client.eventTimestamps.length >= maxPerMinute) {
      return false;
    }
    client.eventTimestamps.push(nowMs);
    return true;
  }

  sendToSocket(socket: WebSocket, envelope: RealtimeEventEnvelope): void {
    if (socket.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      socket.send(JSON.stringify(envelope));
    } catch {
      // Never crash on broken pipe during write
    }
  }

  broadcastToConversation(
    conversationId: string,
    envelope: RealtimeEventEnvelope,
    excludeUserId?: string,
  ): void {
    const members = this.rooms.get(conversationId);
    if (!members || members.size === 0) {
      return;
    }
    const serialized = JSON.stringify(envelope);
    for (const client of members) {
      if (excludeUserId && client.userId === excludeUserId) {
        continue;
      }
      if (client.socket.readyState === WebSocket.OPEN) {
        try {
          client.socket.send(serialized);
        } catch {
          // Ignore broken client socket
        }
      }
    }
  }

  broadcastToUsers(userIds: string[], envelope: RealtimeEventEnvelope): void {
    const serialized = JSON.stringify(envelope);
    for (const userId of userIds) {
      const set = this.userSockets.get(userId);
      if (!set) {
        continue;
      }
      for (const client of set) {
        if (client.socket.readyState === WebSocket.OPEN) {
          try {
            client.socket.send(serialized);
          } catch {
            // Ignore broken client socket
          }
        }
      }
    }
  }

  broadcastToUsersAndShop(params: BroadcastUsersAndShopParams): void {
    const targets = new Set<ConnectedSocketClient>();
    for (const userId of params.userIds) {
      const set = this.userSockets.get(userId);
      if (set) {
        for (const client of set) {
          targets.add(client);
        }
      }
    }
    if (params.shopId) {
      const shopSet = this.shopSockets.get(params.shopId);
      if (shopSet) {
        for (const client of shopSet) {
          targets.add(client);
        }
      }
    }
    if (targets.size === 0) {
      return;
    }
    const serialized = JSON.stringify(params.envelope);
    for (const client of targets) {
      if (params.excludeUserId && client.userId === params.excludeUserId) {
        continue;
      }
      if (client.socket.readyState === WebSocket.OPEN) {
        try {
          client.socket.send(serialized);
        } catch {
          // Ignore broken client socket
        }
      }
    }
  }

  closeAll(): void {
    for (const [socket] of this.clients) {
      try {
        socket.close(1001, 'Server shutting down');
      } catch {
        // Ignore
      }
    }
    this.clients.clear();
    this.userSockets.clear();
    this.shopSockets.clear();
    this.rooms.clear();
  }
}
