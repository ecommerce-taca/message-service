// Deterministic test environment defaults so local .env overrides never destabilize Jest suites.
process.env.NODE_ENV = 'test';
process.env.ORPHAN_CLEANUP_ENABLED = 'false';
process.env.ORPHAN_UPLOADING_TTL_MS = '900000';
process.env.ORPHAN_READY_UNATTACHED_TTL_MS = '86400000';
process.env.ORPHAN_CLEANUP_BATCH_SIZE = '100';
process.env.OUTBOX_RELAY_ENABLED = 'false';
process.env.OUTBOX_BATCH_SIZE = '50';
process.env.S3_PUBLIC_READ_BUCKET = 'false';
process.env.REDIS_PUBSUB_ENABLED = 'false';
