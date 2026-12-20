import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { IncomingMessage, Server } from 'node:http';
import { Duplex } from 'node:stream';
import { URL } from 'node:url';
import { RawData, WebSocket, WebSocketServer } from 'ws';
import { DomainException } from '../../common/errors/domain.exception';
import { MessageErrorCode } from '../../common/errors/error-codes';
import { extractOrCreateTraceContext } from '../../common/observability/trace-context';

const generateTraceId = (): string => extractOrCreateTraceContext({}).traceId;
import { ActorContext, parseActorFromHeaders } from '../../common/security/actor-context';
import { loadAppConfig } from '../../config/app-config';
import { InMemoryRealtimeHub } from '../../realtime/infrastructure/in-memory-realtime-hub';
import { MessagesService } from '../application/messages.service';

interface IncomingWsFrame {
  event?: string;
  data?: Record<string, unknown>;
}

/**
 * Resolves ActorContext for WebSocket upgrade handshake:
 * 1. Gateway-injected X-User-ID / X-User-Roles / X-User-Permissions / X-User-Shop-Scope headers.
 * 2. Fallback for local/direct dev: Sec-WebSocket-Protocol "bearer, dev:<userId>" or ?access_token=dev:<userId>.
 */
export function resolveWsHandshakeActor(req: IncomingMessage): ActorContext | null {
  const fromHeaders = parseActorFromHeaders(
    req.headers as Record<string, string | string[] | undefined>,
  );
  if (fromHeaders) {
    return fromHeaders;
  }

  let token: string | null = null;
  const protoHeader = req.headers['sec-websocket-protocol'];
  if (typeof protoHeader === 'string') {
    const parts = protoHeader.split(',').map((s) => s.trim());
    const bearerIdx = parts.findIndex((p) => p.toLowerCase() === 'bearer');
    if (bearerIdx >= 0 && parts[bearerIdx + 1]) {
      token = parts[bearerIdx + 1];
    }
  }

  if (!token && req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      token = parsed.searchParams.get('access_token');
    } catch {
      token = null;
    }
  }

  if (token && (token.startsWith('dev:') || token.startsWith('dev.')) && token.length > 4) {
    return {
      userId: token.slice(4).trim(),
      roles: ['BUYER'],
      permissions: [],
      shopScope: [],
    };
  }

  if (token && token.split('.').length === 3) {
    try {
      const payloadSegment = token.split('.')[1];
      const padded = payloadSegment.replace(/-/g, '+').replace(/_/g, '/');
      const decoded = JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as {
        sub?: string;
        user_id?: string;
        roles?: string[] | string;
        role?: string;
        permissions?: string[] | string;
        shop_scope?: string[] | string;
        shop_ids?: string[] | string;
        shop_id?: string;
        exp?: number;
      };
      if (typeof decoded.exp === 'number' && decoded.exp * 1000 <= Date.now()) {
        return null;
      }
      const toStringList = (raw: string[] | string | undefined): string[] => {
        if (Array.isArray(raw)) {
          return raw.map((item) => String(item).trim()).filter(Boolean);
        }
        if (typeof raw === 'string') {
          return raw.split(',').map((item) => item.trim()).filter(Boolean);
        }
        return [];
      };
      const userId = String(decoded.sub ?? decoded.user_id ?? '').trim();
      if (userId) {
        const roles = toStringList(decoded.roles ?? decoded.role);
        const shopScope = [
          ...new Set([
            ...toStringList(decoded.shop_scope),
            ...toStringList(decoded.shop_ids),
            ...toStringList(decoded.shop_id),
          ]),
        ];
        return {
          userId,
          roles: roles.length > 0 ? roles : ['BUYER'],
          permissions: toStringList(decoded.permissions),
          shopScope,
        };
      }
    } catch {
      return null;
    }
  }

  return null;
}

@Injectable()
export class MessagesWsGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly config = loadAppConfig();
  private wss: WebSocketServer | null = null;
  private httpServer: Server | null = null;
  private upgradeHandler: ((req: IncomingMessage, socket: Duplex, head: Buffer) => void) | null =
    null;

  constructor(
    private readonly httpAdapterHost: HttpAdapterHost,
    private readonly messagesService: MessagesService,
    private readonly hub: InMemoryRealtimeHub,
  ) {}

  onApplicationBootstrap(): void {
    const server = this.httpAdapterHost?.httpAdapter?.getHttpServer() as Server | undefined;
    if (!server || typeof server.on !== 'function') {
      return;
    }

    this.httpServer = server;
    this.wss = new WebSocketServer({
      noServer: true,
      handleProtocols: (protocols) => {
        if (protocols.has('bearer')) {
          return 'bearer';
        }
        return false;
      },
    });

    this.upgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      let pathname = '';
      try {
        pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
      } catch {
        pathname = '';
      }
      if (pathname !== '/ws/messages') {
        return;
      }

      const actor = resolveWsHandshakeActor(req);
      if (!actor) {
        socket.write(
          'HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n' +
            JSON.stringify({
              error: {
                code: MessageErrorCode.MESSAGE_UNAUTHENTICATED,
                message: 'Missing authenticated actor context for WebSocket handshake',
                details: {},
                trace_id: generateTraceId(),
              },
            }),
        );
        socket.destroy();
        return;
      }

      this.wss?.handleUpgrade(req, socket, head, (ws) => {
        this.handleConnection(ws, actor);
      });
    };

    server.on('upgrade', this.upgradeHandler);
  }

  onModuleDestroy(): void {
    if (this.httpServer && this.upgradeHandler) {
      this.httpServer.off('upgrade', this.upgradeHandler);
    }
    this.hub.closeAll();
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
  }

  private handleConnection(ws: WebSocket, actor: ActorContext): void {
    this.hub.registerClient(ws, actor.userId, actor.shopScope);

    ws.on('message', (raw: RawData) => {
      void this.handleIncomingMessage(ws, actor, raw);
    });

    ws.on('close', () => {
      this.hub.unregisterClient(ws);
    });

    ws.on('error', () => {
      this.hub.unregisterClient(ws);
    });
  }

  private sendWsError(ws: WebSocket, err: unknown, traceId: string): void {
    if (err instanceof DomainException) {
      this.hub.sendToSocket(ws, {
        event: 'error',
        data: {
          code: err.code,
          message: err.message,
          details: err.details,
          trace_id: traceId,
        },
        trace_id: traceId,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    this.hub.sendToSocket(ws, {
      event: 'error',
      data: {
        code: MessageErrorCode.MESSAGE_INTERNAL_ERROR,
        message: 'An unexpected internal error occurred',
        details: {},
        trace_id: traceId,
      },
      trace_id: traceId,
      timestamp: new Date().toISOString(),
    });
  }

  private async handleIncomingMessage(
    ws: WebSocket,
    actor: ActorContext,
    raw: RawData,
  ): Promise<void> {
    const traceId = generateTraceId();
    try {
      if (!this.hub.checkRateLimit(ws, this.config.socketRateLimitPerMinute)) {
        throw DomainException.rateLimited(60);
      }

      let frame: IncomingWsFrame;
      try {
        const text = typeof raw === 'string' ? raw : Buffer.from(raw as Buffer).toString('utf8');
        frame = JSON.parse(text) as IncomingWsFrame;
      } catch {
        throw DomainException.invalidInput('WebSocket frame must be valid JSON');
      }

      if (!frame || typeof frame.event !== 'string') {
        throw DomainException.invalidInput('WebSocket frame requires an event name');
      }

      const data = frame.data ?? {};
      switch (frame.event) {
        case 'ping': {
          this.hub.sendToSocket(ws, {
            event: 'pong',
            data: { timestamp: new Date().toISOString() },
            trace_id: traceId,
            timestamp: new Date().toISOString(),
          });
          break;
        }

        case 'conversation.leave': {
          const conversationId = String(data.conversation_id ?? '').trim();
          if (!conversationId) {
            throw DomainException.invalidInput('conversation_id is required');
          }
          this.hub.leaveRoom(ws, conversationId);
          this.hub.sendToSocket(ws, {
            event: 'conversation.left',
            data: { conversation_id: conversationId },
            trace_id: traceId,
            timestamp: new Date().toISOString(),
          });
          break;
        }

        case 'conversation.join': {
          const conversationId = String(data.conversation_id ?? '').trim();
          if (!conversationId) {
            throw DomainException.invalidInput('conversation_id is required');
          }
          await this.messagesService.assertCanAccessConversation(actor, conversationId);
          this.hub.joinRoom(ws, conversationId);
          this.hub.sendToSocket(ws, {
            event: 'conversation.join',
            data: { conversation_id: conversationId, joined: true },
            trace_id: traceId,
            timestamp: new Date().toISOString(),
          });
          break;
        }

        case 'message.send': {
          const conversationId = String(data.conversation_id ?? '').trim();
          const idempotencyKey =
            typeof data.idempotency_key === 'string' ? data.idempotency_key : undefined;
          const result = await this.messagesService.sendMessage(
            actor,
            conversationId,
            {
              client_message_id:
                typeof data.client_message_id === 'string' ? data.client_message_id : undefined,
              body: typeof data.body === 'string' ? data.body : undefined,
              attachment_ids: Array.isArray(data.attachment_ids)
                ? data.attachment_ids.map(String)
                : undefined,
            },
            idempotencyKey,
          );
          this.hub.sendToSocket(ws, {
            event: 'message.ack',
            data: result.message as unknown as Record<string, unknown>,
            trace_id: traceId,
            timestamp: new Date().toISOString(),
          });
          break;
        }

        case 'message.ack': {
          const conversationId = String(data.conversation_id ?? '').trim();
          const deliveredSequence = Number(data.delivered_sequence);
          if (!conversationId || !Number.isInteger(deliveredSequence) || deliveredSequence < 0) {
            throw DomainException.invalidInput(
              'conversation_id and non-negative integer delivered_sequence are required',
            );
          }
          const state = await this.messagesService.markRead(actor, conversationId, {
            delivered_sequence: deliveredSequence,
          });
          this.hub.sendToSocket(ws, {
            event: 'message.delivered',
            data: state as unknown as Record<string, unknown>,
            trace_id: traceId,
            timestamp: new Date().toISOString(),
          });
          break;
        }

        case 'message.read': {
          const conversationId = String(data.conversation_id ?? '').trim();
          const lastReadSequence = Number(data.last_read_sequence);
          if (!conversationId || !Number.isInteger(lastReadSequence) || lastReadSequence < 0) {
            throw DomainException.invalidInput(
              'conversation_id and non-negative integer last_read_sequence are required',
            );
          }
          const state = await this.messagesService.markRead(actor, conversationId, {
            last_read_sequence: lastReadSequence,
          });
          this.hub.sendToSocket(ws, {
            event: 'message.read',
            data: state as unknown as Record<string, unknown>,
            trace_id: traceId,
            timestamp: new Date().toISOString(),
          });
          break;
        }

        case 'message.typing': {
          const conversationId = String(data.conversation_id ?? '').trim();
          if (!conversationId) {
            throw DomainException.invalidInput('conversation_id is required');
          }
          await this.messagesService.assertCanAccessConversation(actor, conversationId);
          this.hub.broadcastToConversation(
            conversationId,
            {
              event: 'message.typing',
              data: {
                conversation_id: conversationId,
                user_id: actor.userId,
                is_typing: Boolean(data.is_typing ?? true),
              },
              trace_id: traceId,
              timestamp: new Date().toISOString(),
            },
            actor.userId,
          );
          break;
        }

        case 'conversation.sync': {
          const conversationId = String(data.conversation_id ?? '').trim();
          const afterSequence =
            data.after_sequence !== undefined ? Number(data.after_sequence) : undefined;
          const limit = data.limit !== undefined ? Number(data.limit) : 50;
          if (!conversationId) {
            throw DomainException.invalidInput('conversation_id is required');
          }
          const synced = await this.messagesService.listMessages(actor, conversationId, {
            after_sequence: afterSequence,
            limit,
          });
          this.hub.sendToSocket(ws, {
            event: 'conversation.sync',
            data: {
              conversation_id: conversationId,
              messages: synced.items,
              has_more: synced.has_more,
              next_after_sequence: synced.next_after_sequence,
            },
            trace_id: traceId,
            timestamp: new Date().toISOString(),
          });
          break;
        }

        default:
          throw DomainException.invalidInput(`Unsupported WebSocket event: ${frame.event}`, {
            event: frame.event,
          });
      }
    } catch (err) {
      this.sendWsError(ws, err, traceId);
    }
  }
}
