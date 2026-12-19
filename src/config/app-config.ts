export interface AppConfig {
  nodeEnv: string;
  port: number;
  serviceName: string;
  serviceVersion: string;
  mongoUri: string;
  redisUrl: string;
  kafkaBrokers: string[];
  kafkaClientId: string;
  kafkaConsumerGroupId: string;
  kafkaConsumerEnabled: boolean;
  s3Endpoint: string;
  s3Bucket: string;
  s3Region: string;
  messageMaxLength: number;
  conversationParticipantMax: number;
  attachmentMaxCount: number;
  attachmentMaxSizeBytes: number;
  editWindowMinutes: number;
  wsIdleTimeoutMinutes: number;
  socketRateLimitPerMinute: number;
  outboxRetryCount: number;
}

export function loadAppConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsePositiveInt = (val: string | undefined, fallback: number): number => {
    const parsed = Number.parseInt(val ?? '', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };

  return {
    nodeEnv: env.NODE_ENV || 'development',
    port: parsePositiveInt(env.PORT, 8089),
    serviceName: env.SERVICE_NAME || 'message-service',
    serviceVersion: env.SERVICE_VERSION || '0.1.0',
    mongoUri: (env.MONGO_URI || '').trim(),
    redisUrl: (env.REDIS_URL || '').trim(),
    kafkaBrokers: (env.KAFKA_BROKERS || '')
      .split(',')
      .map((b) => b.trim())
      .filter(Boolean),
    kafkaClientId: env.KAFKA_CLIENT_ID || 'message-service',
    kafkaConsumerGroupId: env.KAFKA_CONSUMER_GROUP_ID || 'message-service-group',
    kafkaConsumerEnabled: (env.KAFKA_CONSUMER_ENABLED ?? 'true').toLowerCase() !== 'false',
    s3Endpoint: (env.S3_ENDPOINT || '').trim(),
    s3Bucket: (env.S3_BUCKET || '').trim(),
    s3Region: env.S3_REGION || 'ap-southeast-1',
    messageMaxLength: parsePositiveInt(env.MESSAGE_MAX_LENGTH, 5000),
    conversationParticipantMax: parsePositiveInt(env.CONVERSATION_PARTICIPANT_MAX, 20),
    attachmentMaxCount: parsePositiveInt(env.ATTACHMENT_MAX_COUNT, 6),
    attachmentMaxSizeBytes: parsePositiveInt(env.ATTACHMENT_MAX_SIZE_BYTES, 20 * 1024 * 1024),
    editWindowMinutes: parsePositiveInt(env.EDIT_WINDOW_MINUTES, 15),
    wsIdleTimeoutMinutes: parsePositiveInt(env.WEBSOCKET_IDLE_TIMEOUT_MINUTES, 30),
    socketRateLimitPerMinute: parsePositiveInt(env.SOCKET_RATE_LIMIT_PER_MINUTE, 60),
    outboxRetryCount: parsePositiveInt(env.OUTBOX_RETRY_COUNT, 3),
  };
}
