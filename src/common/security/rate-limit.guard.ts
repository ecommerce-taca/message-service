import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  SetMetadata,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Request, Response } from 'express';
import Redis from 'ioredis';
import { MetricsService } from '../../observability/application/metrics.service';
import { DomainException } from '../errors/domain.exception';

export interface RateLimitOptions {
  limit: number;
  windowMs: number;
  scope: string;
}

export const RATE_LIMIT_METADATA_KEY = 'taca_rate_limit_options';
export const RateLimit = (options: RateLimitOptions) =>
  SetMetadata(RATE_LIMIT_METADATA_KEY, options);

interface MemoryBucket {
  count: number;
  resetAtMs: number;
}

const DEFAULT_LIMIT_PER_MIN = 120;
const DEFAULT_WINDOW_MS = 60_000;

@Injectable()
export class HttpRateLimitGuard implements CanActivate, OnModuleInit, OnModuleDestroy {
  private static readonly sharedMemoryBuckets = new Map<string, MemoryBucket>();
  private readonly logger = new Logger(HttpRateLimitGuard.name);
  private readonly memoryBuckets = HttpRateLimitGuard.sharedMemoryBuckets;
  private redisClient: Redis | null = null;
  private redisReady = false;

  constructor(
    private readonly reflector: Reflector,
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') {
      return;
    }
    const nodeEnv = this.configService?.get<string>('NODE_ENV') ?? process.env.NODE_ENV;
    const redisUrl = this.configService?.get<string>('REDIS_URL') ?? process.env.REDIS_URL;
    if (nodeEnv === 'test' || !redisUrl) {
      return;
    }

    const client = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
      retryStrategy: (times: number) => (times > 2 ? null : 500),
    });
    client.on('error', (err) => {
      this.redisReady = false;
      this.logger.warn(`Redis rate-limit store error (falling back to memory): ${err.message}`);
    });
    client
      .connect()
      .then(() => {
        this.redisClient = client;
        this.redisReady = true;
      })
      .catch(() => {
        this.redisReady = false;
      });
  }

  onModuleDestroy(): void {
    this.redisReady = false;
    if (this.redisClient) {
      try {
        this.redisClient.disconnect();
      } catch {
        // Ignore
      }
      this.redisClient = null;
    }
    this.memoryBuckets.clear();
  }

  resetMemoryBuckets(): void {
    this.memoryBuckets.clear();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const custom = this.reflector.getAllAndOverride<RateLimitOptions | undefined>(
      RATE_LIMIT_METADATA_KEY,
      [context.getHandler(), context.getClass()],
    );

    const envLimitRaw = Number(
      this.configService?.get<string>('HTTP_RATE_LIMIT_PER_MINUTE') ??
        process.env.HTTP_RATE_LIMIT_PER_MINUTE ??
        DEFAULT_LIMIT_PER_MIN,
    );
    const defaultLimit =
      Number.isFinite(envLimitRaw) && envLimitRaw > 0 ? envLimitRaw : DEFAULT_LIMIT_PER_MIN;

    const limit = custom?.limit ?? defaultLimit;
    const windowMs = custom?.windowMs ?? DEFAULT_WINDOW_MS;
    const scope = custom?.scope ?? 'http_api';

    const actorKey =
      (typeof req.headers['x-user-id'] === 'string' && req.headers['x-user-id'].trim()) ||
      req.ip ||
      'anonymous';
    const bucketKey = `rl:msg:${scope}:${actorKey}`;

    const { count, ttlMs } = await this.incrementBucket(bucketKey, windowMs);
    const remaining = Math.max(0, limit - count);

    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (count > limit) {
      const retryAfterSec = Math.max(1, Math.ceil(ttlMs / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      this.metrics?.recordRateLimitHit(scope);
      throw DomainException.rateLimited(retryAfterSec);
    }

    return true;
  }

  private async incrementBucket(
    key: string,
    windowMs: number,
  ): Promise<{ count: number; ttlMs: number }> {
    if (this.redisReady && this.redisClient) {
      try {
        const count = await this.redisClient.incr(key);
        if (count === 1) {
          await this.redisClient.pexpire(key, windowMs);
          return { count, ttlMs: windowMs };
        }
        const ttlMs = await this.redisClient.pttl(key);
        return { count, ttlMs: ttlMs > 0 ? ttlMs : windowMs };
      } catch {
        this.redisReady = false;
      }
    }

    const now = Date.now();
    const existing = this.memoryBuckets.get(key);
    if (!existing || existing.resetAtMs <= now) {
      this.memoryBuckets.set(key, { count: 1, resetAtMs: now + windowMs });
      return { count: 1, ttlMs: windowMs };
    }
    existing.count += 1;
    return { count: existing.count, ttlMs: Math.max(1, existing.resetAtMs - now) };
  }
}
