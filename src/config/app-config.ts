export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AppConfig {
  nodeEnv: string;
  port: number;
  serviceName: string;
  serviceVersion: string;
  mongoUri: string;
  redisUrl: string;
  redisPubsubEnabled: boolean;
  redisRealtimeChannel: string;
  kafkaBrokers: string[];
  kafkaClientId: string;
  kafkaConsumerGroupId: string;
  kafkaConsumerEnabled: boolean;
  s3Endpoint: string;
  s3Bucket: string;
  s3Region: string;
  s3AccessKey: string;
  s3SecretKey: string;
  s3ForcePathStyle: boolean;
  s3PublicReadBucket: boolean;
  mediaPublicBaseUrl: string;
  mediaSignedUrlTtlSec: number;
  httpRateLimitPerMinute: number;
  corsAllowedOrigins: string[];
  messageMaxLength: number;
  conversationParticipantMax: number;
  attachmentMaxCount: number;
  attachmentMaxSizeBytes: number;
  editWindowMinutes: number;
  wsIdleTimeoutMinutes: number;
  socketRateLimitPerMinute: number;
  outboxRelayEnabled: boolean;
  outboxRetryCount: number;
  outboxPollIntervalMs: number;
  outboxBatchSize: number;
  orphanCleanupEnabled: boolean;
  orphanCleanupIntervalMs: number;
  orphanUploadingTtlMs: number;
  orphanReadyUnattachedTtlMs: number;
  orphanCleanupBatchSize: number;
}

const POSITIVE_INT_ENV_KEYS = [
  'PORT',
  'MEDIA_SIGNED_URL_TTL_SEC',
  'HTTP_RATE_LIMIT_PER_MINUTE',
  'MESSAGE_MAX_LENGTH',
  'CONVERSATION_PARTICIPANT_MAX',
  'ATTACHMENT_MAX_COUNT',
  'ATTACHMENT_MAX_SIZE_BYTES',
  'EDIT_WINDOW_MINUTES',
  'WEBSOCKET_IDLE_TIMEOUT_MINUTES',
  'SOCKET_RATE_LIMIT_PER_MINUTE',
  'OUTBOX_RETRY_COUNT',
  'OUTBOX_POLL_INTERVAL_MS',
  'OUTBOX_BATCH_SIZE',
  'ORPHAN_CLEANUP_INTERVAL_MS',
  'ORPHAN_UPLOADING_TTL_MS',
  'ORPHAN_READY_UNATTACHED_TTL_MS',
  'ORPHAN_CLEANUP_BATCH_SIZE',
] as const;

const BOOLEAN_ENV_KEYS = [
  'KAFKA_CONSUMER_ENABLED',
  'REDIS_PUBSUB_ENABLED',
  'S3_FORCE_PATH_STYLE',
  'S3_PUBLIC_READ_BUCKET',
  'OUTBOX_RELAY_ENABLED',
  'ORPHAN_CLEANUP_ENABLED',
] as const;

const HTTP_URL_ENV_KEYS = ['S3_ENDPOINT', 'MEDIA_PUBLIC_BASE_URL'] as const;

export function validateAppConfig(env: Record<string, unknown>): Record<string, unknown> {
  const errors: string[] = [];

  for (const key of POSITIVE_INT_ENV_KEYS) {
    const raw = env[key];
    if (raw === undefined || String(raw).trim() === '') {
      continue;
    }
    const str = String(raw).trim();
    if (!/^\d+$/.test(str) || Number.parseInt(str, 10) <= 0) {
      errors.push(`${key} must be a positive integer (received: "${str}")`);
    }
  }

  for (const key of BOOLEAN_ENV_KEYS) {
    const raw = env[key];
    if (raw === undefined || String(raw).trim() === '') {
      continue;
    }
    const normalized = String(raw).trim().toLowerCase();
    if (normalized !== 'true' && normalized !== 'false') {
      errors.push(`${key} must be "true" or "false" (received: "${String(raw)}")`);
    }
  }

  for (const key of HTTP_URL_ENV_KEYS) {
    const raw = env[key];
    if (raw === undefined || String(raw).trim() === '') {
      continue;
    }
    const str = String(raw).trim();
    try {
      const parsed = new URL(str);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.push(`${key} must use http:// or https:// (received: "${str}")`);
      }
    } catch {
      errors.push(`${key} must be a valid URL (received: "${str}")`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid environment configuration:\n- ${errors.join('\n- ')}`);
  }

  return env;
}

export function resolveMediaPublicBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env.MEDIA_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (explicit) {
    return explicit;
  }
  const s3Endpoint = (env.S3_ENDPOINT || '').trim().replace(/\/+$/, '');
  const s3Bucket = (env.S3_BUCKET || '').trim().replace(/^\/+|\/+$/g, '');
  if (s3Endpoint && s3Bucket) {
    return `${s3Endpoint}/${s3Bucket}`;
  }
  return 'https://cdn.taca.vn';
}

export function loadAppConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsePositiveInt = (val: string | undefined, fallback: number): number => {
    const parsed = Number.parseInt(val ?? '', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };
  const parseBool = (val: string | undefined, fallback: boolean): boolean => {
    if (val === undefined || val.trim() === '') {
      return fallback;
    }
    return val.trim().toLowerCase() === 'true';
  };

  return {
    nodeEnv: env.NODE_ENV || 'development',
    port: parsePositiveInt(env.PORT, 8089),
    serviceName: env.SERVICE_NAME || 'message-service',
    serviceVersion: env.SERVICE_VERSION || '0.1.0',
    mongoUri: (env.MONGO_URI || '').trim(),
    redisUrl: (env.REDIS_URL || '').trim(),
    redisPubsubEnabled: parseBool(env.REDIS_PUBSUB_ENABLED, true),
    redisRealtimeChannel: (env.REDIS_REALTIME_CHANNEL || 'taca:message-service:realtime').trim(),
    kafkaBrokers: (env.KAFKA_BROKERS || '')
      .split(',')
      .map((b) => b.trim())
      .filter(Boolean),
    kafkaClientId: env.KAFKA_CLIENT_ID || 'message-service',
    kafkaConsumerGroupId: env.KAFKA_CONSUMER_GROUP_ID || 'message-service-group',
    kafkaConsumerEnabled: parseBool(env.KAFKA_CONSUMER_ENABLED, true),
    s3Endpoint: (env.S3_ENDPOINT || 'http://localhost:9000').trim(),
    s3Bucket: (env.S3_BUCKET || 'taca-messages').trim(),
    s3Region: (env.S3_REGION || 'ap-southeast-1').trim(),
    s3AccessKey: env.S3_ACCESS_KEY || 'minioadmin',
    s3SecretKey: env.S3_SECRET_KEY || 'minioadmin',
    s3ForcePathStyle: parseBool(env.S3_FORCE_PATH_STYLE, true),
    s3PublicReadBucket: parseBool(env.S3_PUBLIC_READ_BUCKET, false),
    mediaPublicBaseUrl: resolveMediaPublicBaseUrl(env),
    mediaSignedUrlTtlSec: parsePositiveInt(env.MEDIA_SIGNED_URL_TTL_SEC, 600),
    httpRateLimitPerMinute: parsePositiveInt(env.HTTP_RATE_LIMIT_PER_MINUTE, 120),
    corsAllowedOrigins: (env.CORS_ALLOWED_ORIGINS || '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    messageMaxLength: parsePositiveInt(env.MESSAGE_MAX_LENGTH, 5000),
    conversationParticipantMax: parsePositiveInt(env.CONVERSATION_PARTICIPANT_MAX, 20),
    attachmentMaxCount: parsePositiveInt(env.ATTACHMENT_MAX_COUNT, 6),
    attachmentMaxSizeBytes: parsePositiveInt(env.ATTACHMENT_MAX_SIZE_BYTES, 20971520),
    editWindowMinutes: parsePositiveInt(env.EDIT_WINDOW_MINUTES, 15),
    wsIdleTimeoutMinutes: parsePositiveInt(env.WEBSOCKET_IDLE_TIMEOUT_MINUTES, 30),
    socketRateLimitPerMinute: parsePositiveInt(env.SOCKET_RATE_LIMIT_PER_MINUTE, 60),
    outboxRelayEnabled: parseBool(env.OUTBOX_RELAY_ENABLED, true),
    outboxRetryCount: parsePositiveInt(env.OUTBOX_RETRY_COUNT, 3),
    outboxPollIntervalMs: parsePositiveInt(env.OUTBOX_POLL_INTERVAL_MS, 2000),
    outboxBatchSize: parsePositiveInt(env.OUTBOX_BATCH_SIZE, 50),
    orphanCleanupEnabled: parseBool(env.ORPHAN_CLEANUP_ENABLED, true),
    orphanCleanupIntervalMs: parsePositiveInt(env.ORPHAN_CLEANUP_INTERVAL_MS, 1800000),
    orphanUploadingTtlMs: parsePositiveInt(env.ORPHAN_UPLOADING_TTL_MS, 900000),
    orphanReadyUnattachedTtlMs: parsePositiveInt(env.ORPHAN_READY_UNATTACHED_TTL_MS, 86400000),
    orphanCleanupBatchSize: parsePositiveInt(env.ORPHAN_CLEANUP_BATCH_SIZE, 100),
  };
}
