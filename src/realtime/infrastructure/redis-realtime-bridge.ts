import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { generateUuidV7 } from '../../common/utils/uuidv7';
import { APP_CONFIG, AppConfig, loadAppConfig } from '../../config/app-config';
import {
  BroadcastUsersAndShopParams,
  RealtimeBroadcasterPort,
} from '../domain/realtime-broadcaster.port';
import { RealtimeEventEnvelope } from '../domain/realtime.types';
import { InMemoryRealtimeHub } from './in-memory-realtime-hub';

const DEFAULT_REALTIME_CHANNEL = 'taca:message-service:realtime';

interface RedisRealtimePayload {
  origin_instance_id: string;
  target: 'conversation' | 'users' | 'users_and_shop';
  conversation_id?: string;
  exclude_user_id?: string;
  user_ids?: string[];
  shop_id?: string | null;
  envelope: RealtimeEventEnvelope;
}

@Injectable()
export class RedisRealtimeBridge
  implements RealtimeBroadcasterPort, OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(RedisRealtimeBridge.name);
  private readonly instanceId = `pod-${generateUuidV7()}`;
  private readonly realtimeChannel: string;
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;
  private isReady = false;

  constructor(
    private readonly localHub: InMemoryRealtimeHub,
    @Optional() private readonly configService?: ConfigService,
    @Optional() @Inject(APP_CONFIG) appConfig?: AppConfig,
  ) {
    const resolvedConfig = appConfig ?? loadAppConfig(process.env);
    this.realtimeChannel = (
      this.configService?.get<string>('REDIS_REALTIME_CHANNEL') ??
      resolvedConfig.redisRealtimeChannel ??
      DEFAULT_REALTIME_CHANNEL
    ).trim();
  }

  onModuleInit(): void {
    const nodeEnv = this.configService?.get<string>('NODE_ENV') ?? process.env.NODE_ENV;
    const enabled =
      this.configService?.get<string>('REDIS_PUBSUB_ENABLED') ?? process.env.REDIS_PUBSUB_ENABLED;
    const redisUrl = this.configService?.get<string>('REDIS_URL') ?? process.env.REDIS_URL;
    if (nodeEnv === 'test' || enabled === 'false' || !redisUrl) {
      return;
    }

    void this.connectSafely(redisUrl);
  }

  async onModuleDestroy(): Promise<void> {
    this.isReady = false;
    const clients = [this.subClient, this.pubClient];
    this.subClient = null;
    this.pubClient = null;
    for (const client of clients) {
      if (client) {
        try {
          client.disconnect();
        } catch {
          // Ignore disconnect errors on shutdown
        }
      }
    }
  }

  broadcastToConversation(
    conversationId: string,
    envelope: RealtimeEventEnvelope,
    excludeUserId?: string,
  ): void {
    this.localHub.broadcastToConversation(conversationId, envelope, excludeUserId);
    this.publishRemote({
      origin_instance_id: this.instanceId,
      target: 'conversation',
      conversation_id: conversationId,
      exclude_user_id: excludeUserId,
      envelope,
    });
  }

  broadcastToUsers(userIds: string[], envelope: RealtimeEventEnvelope): void {
    this.localHub.broadcastToUsers(userIds, envelope);
    this.publishRemote({
      origin_instance_id: this.instanceId,
      target: 'users',
      user_ids: userIds,
      envelope,
    });
  }

  broadcastToUsersAndShop(params: BroadcastUsersAndShopParams): void {
    this.localHub.broadcastToUsersAndShop(params);
    this.publishRemote({
      origin_instance_id: this.instanceId,
      target: 'users_and_shop',
      user_ids: params.userIds,
      shop_id: params.shopId ?? null,
      exclude_user_id: params.excludeUserId,
      envelope: params.envelope,
    });
  }

  handleIncomingPubSubMessage(rawMessage: string): boolean {
    try {
      const parsed = JSON.parse(rawMessage) as Partial<RedisRealtimePayload>;
      if (!parsed || parsed.origin_instance_id === this.instanceId || !parsed.envelope) {
        return false;
      }

      if (parsed.target === 'conversation' && typeof parsed.conversation_id === 'string') {
        this.localHub.broadcastToConversation(
          parsed.conversation_id,
          parsed.envelope,
          parsed.exclude_user_id,
        );
        return true;
      }

      if (parsed.target === 'users' && Array.isArray(parsed.user_ids)) {
        this.localHub.broadcastToUsers(parsed.user_ids, parsed.envelope);
        return true;
      }

      if (parsed.target === 'users_and_shop' && Array.isArray(parsed.user_ids)) {
        this.localHub.broadcastToUsersAndShop({
          userIds: parsed.user_ids,
          shopId: parsed.shop_id ?? null,
          envelope: parsed.envelope,
          excludeUserId: parsed.exclude_user_id,
        });
        return true;
      }

      return false;
    } catch {
      return false;
    }
  }

  private publishRemote(payload: RedisRealtimePayload): void {
    if (!this.isReady || !this.pubClient) {
      return;
    }
    this.pubClient.publish(this.realtimeChannel, JSON.stringify(payload)).catch((err) => {
      this.logger.warn(
        `Redis realtime publish failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  private async connectSafely(redisUrl: string): Promise<void> {
    try {
      const options = {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableReadyCheck: false,
        retryStrategy: (times: number) => (times > 3 ? null : Math.min(times * 500, 2000)),
      };

      const pub = new Redis(redisUrl, options);
      const sub = new Redis(redisUrl, options);

      pub.on('error', (err) => {
        this.logger.warn(`Redis pub error: ${err.message}`);
      });
      sub.on('error', (err) => {
        this.logger.warn(`Redis sub error: ${err.message}`);
      });

      sub.on('message', (_channel: string, message: string) => {
        this.handleIncomingPubSubMessage(message);
      });

      await pub.connect();
      await sub.connect();
      await sub.subscribe(this.realtimeChannel);

      this.pubClient = pub;
      this.subClient = sub;
      this.isReady = true;
      this.logger.log(`Redis realtime bridge connected on channel ${this.realtimeChannel}`);
    } catch (err) {
      this.logger.warn(
        `Redis realtime bridge unavailable at startup (falling back to single-pod hub): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
