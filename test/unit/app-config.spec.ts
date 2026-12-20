import {
  loadAppConfig,
  resolveMediaPublicBaseUrl,
  validateAppConfig,
} from '../../src/config/app-config';
import { buildPublicAttachmentUrl } from '../../src/attachments/domain/attachment-policy';

describe('app-config & media public URL resolution', () => {
  it('prefers explicit MEDIA_PUBLIC_BASE_URL and strips trailing slashes', () => {
    const baseUrl = resolveMediaPublicBaseUrl({
      MEDIA_PUBLIC_BASE_URL: 'https://cdn.taca.vn///',
      S3_ENDPOINT: 'http://localhost:9000',
      S3_BUCKET: 'taca-messages',
    });
    expect(baseUrl).toBe('https://cdn.taca.vn');
    expect(buildPublicAttachmentUrl('conversations/cv-1/img.png', baseUrl)).toBe(
      'https://cdn.taca.vn/conversations/cv-1/img.png',
    );
  });

  it('derives public URL from S3_ENDPOINT and S3_BUCKET when MEDIA_PUBLIC_BASE_URL is unset', () => {
    const baseUrl = resolveMediaPublicBaseUrl({
      S3_ENDPOINT: 'http://localhost:9000/',
      S3_BUCKET: 'taca-messages',
    });
    expect(baseUrl).toBe('http://localhost:9000/taca-messages');
  });

  it('falls back to https://cdn.taca.vn when neither MEDIA_PUBLIC_BASE_URL nor S3 vars are set', () => {
    expect(resolveMediaPublicBaseUrl({})).toBe('https://cdn.taca.vn');
  });

  it('loads externalized infra and worker settings from env', () => {
    const cfg = loadAppConfig({
      NODE_ENV: 'production',
      PORT: '9099',
      REDIS_REALTIME_CHANNEL: 'custom:realtime',
      S3_FORCE_PATH_STYLE: 'false',
      MEDIA_PUBLIC_BASE_URL: 'https://media.example.com',
      MEDIA_SIGNED_URL_TTL_SEC: '900',
      HTTP_RATE_LIMIT_PER_MINUTE: '240',
      CORS_ALLOWED_ORIGINS: 'https://a.example.com, https://b.example.com',
      OUTBOX_POLL_INTERVAL_MS: '1500',
      OUTBOX_BATCH_SIZE: '25',
      ORPHAN_CLEANUP_INTERVAL_MS: '60000',
      ORPHAN_UPLOADING_TTL_MS: '1800000',
      ORPHAN_READY_UNATTACHED_TTL_MS: '43200000',
      ORPHAN_CLEANUP_BATCH_SIZE: '40',
    });

    expect(cfg.port).toBe(9099);
    expect(cfg.redisRealtimeChannel).toBe('custom:realtime');
    expect(cfg.s3ForcePathStyle).toBe(false);
    expect(cfg.mediaPublicBaseUrl).toBe('https://media.example.com');
    expect(cfg.mediaSignedUrlTtlSec).toBe(900);
    expect(cfg.httpRateLimitPerMinute).toBe(240);
    expect(cfg.corsAllowedOrigins).toEqual([
      'https://a.example.com',
      'https://b.example.com',
    ]);
    expect(cfg.outboxPollIntervalMs).toBe(1500);
    expect(cfg.outboxBatchSize).toBe(25);
    expect(cfg.orphanCleanupIntervalMs).toBe(60000);
    expect(cfg.orphanUploadingTtlMs).toBe(1800000);
    expect(cfg.orphanReadyUnattachedTtlMs).toBe(43200000);
    expect(cfg.orphanCleanupBatchSize).toBe(40);
  });

  it('validates valid env without throwing', () => {
    expect(() =>
      validateAppConfig({
        PORT: '8089',
        S3_ENDPOINT: 'http://localhost:9000',
        MEDIA_PUBLIC_BASE_URL: 'https://cdn.taca.vn',
        S3_FORCE_PATH_STYLE: 'true',
        S3_PUBLIC_READ_BUCKET: 'false',
      }),
    ).not.toThrow();
  });

  it('fails fast on invalid numeric, boolean, or URL env values', () => {
    expect(() =>
      validateAppConfig({
        PORT: 'abc',
        S3_PUBLIC_READ_BUCKET: 'yes',
        MEDIA_PUBLIC_BASE_URL: 'ftp://invalid-scheme',
      }),
    ).toThrow(/Invalid environment configuration/);
  });
});
