import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { loadAppConfig } from '../../src/config/app-config';
import { MessageErrorCode } from '../../src/common/errors/error-codes';
import { DomainException } from '../../src/common/errors/domain.exception';
import { MessageStatus, OutboxStatus } from '../../src/database/domain/enums';
import { MigrationRunnerService } from '../../src/database/infrastructure/migrations/migration-runner.service';
import { MigrationPreflightService } from '../../src/database/infrastructure/migrations/preflight.service';
import { SEED_IDS } from '../../src/database/infrastructure/migrations/seed-fixture.data';
import { MongoLiveProbe } from '../../src/database/infrastructure/mongo-health.probe';

describe('Phase 1 — MongoDB 8 Replica Set Migrations, Unique Constraints & Transactions', () => {
  let replSet: MongoMemoryReplSet;
  let conn: typeof mongoose;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    conn = await mongoose.connect(replSet.getUri('messagedb'));
  }, 60000);

  afterAll(async () => {
    if (conn) {
      await mongoose.disconnect();
    }
    if (replSet) {
      await replSet.stop();
    }
  });

  it('runs migrations 001–009 idempotently and creates all 8 collections + indexes + seed fixtures', async () => {
    const db = conn.connection.db!;
    const runner = new MigrationRunnerService();

    const first = await runner.runAll(db, { includeSeed: true });
    expect(first.applied).toEqual(['001', '002', '003', '004', '005', '006', '007', '008', '009']);
    expect(first.skipped).toEqual([]);

    // Re-running must be completely idempotent
    const second = await runner.runAll(db, { includeSeed: true });
    expect(second.applied).toEqual([]);
    expect(second.skipped).toEqual(['001', '002', '003', '004', '005', '006', '007', '008', '009']);

    const collections = (await db.listCollections().toArray()).map((c) => c.name);
    for (const expected of [
      'conversations',
      'participants',
      'messages',
      'message_attachments',
      'read_states',
      'message_audits',
      'processed_events',
      'outbox_events',
    ]) {
      expect(collections).toContain(expected);
    }

    // Verify §6.2 seed fixture counts
    expect(await db.collection('conversations').countDocuments()).toBe(4);
    expect(await db.collection('participants').countDocuments()).toBe(8);
    expect(await db.collection('messages').countDocuments()).toBe(13);
    expect(await db.collection('message_attachments').countDocuments()).toBe(4);
    expect(await db.collection('read_states').countDocuments()).toBe(2);
    expect(await db.collection('processed_events').countDocuments()).toBe(1);

    // Verify DELETED message has body: null
    const deletedMsg = await db.collection('messages').findOne({ status: MessageStatus.DELETED });
    expect(deletedMsg?.body).toBeNull();
  });

  it('enforces unique indexes and JSON schema validators (rejects invalid status & duplicates)', async () => {
    const db = conn.connection.db!;

    // Duplicate (conversation_id, sequence) -> Mongo E11000
    await expect(
      db.collection('messages').insertOne({
        _id: 'msg-dup-seq' as unknown as never,
        conversation_id: SEED_IDS.convBuyerSeller,
        sequence: 1,
        sender_id: SEED_IDS.buyerId,
        body: 'duplicate sequence',
        status: MessageStatus.ACCEPTED,
        version: 1,
        idempotency_key: 'idem-unique-1',
      }),
    ).rejects.toMatchObject({ code: 11000 });

    // Duplicate (sender_id, conversation_id, idempotency_key) -> Mongo E11000
    await expect(
      db.collection('messages').insertOne({
        _id: 'msg-dup-idem' as unknown as never,
        conversation_id: SEED_IDS.convBuyerSeller,
        sequence: 99,
        sender_id: SEED_IDS.buyerId,
        body: 'duplicate idempotency',
        status: MessageStatus.ACCEPTED,
        version: 1,
        idempotency_key: 'idem-seed-01',
      }),
    ).rejects.toMatchObject({ code: 11000 });

    // Invalid message status ('SENT' is delivery_status, forbidden in messages.status)
    await expect(
      db.collection('messages').insertOne({
        _id: 'msg-bad-status' as unknown as never,
        conversation_id: SEED_IDS.convBuyerSeller,
        sequence: 100,
        sender_id: SEED_IDS.buyerId,
        body: 'bad enum',
        status: 'SENT',
        version: 1,
        idempotency_key: 'idem-bad-status',
      }),
    ).rejects.toThrow();
  });

  it('detects collisions in MigrationPreflightService before unique index creation (§6.3)', async () => {
    const testDb = conn.connection.useDb('preflight_collision_test').db!;
    await testDb.collection('participants').insertMany([
      { _id: 'p1' as unknown as never, conversation_id: 'cv-x', user_id: 'u-1' },
      { _id: 'p2' as unknown as never, conversation_id: 'cv-x', user_id: 'u-1' },
    ]);

    const preflight = new MigrationPreflightService();
    let caught: unknown;
    try {
      await preflight.verifyOrThrow(testDb);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(DomainException);
    expect((caught as DomainException).code).toBe(MessageErrorCode.MESSAGE_INVALID_INPUT);
    expect((caught as DomainException).details.violations).toBeDefined();
  });

  it('supports multi-document ACID transaction for atomic sequence + message + outbox', async () => {
    const db = conn.connection.db!;
    const session = await conn.startSession();
    try {
      await session.withTransaction(async () => {
        const updated = await db.collection('conversations').findOneAndUpdate(
          { _id: SEED_IDS.convOrderCtx as unknown as never },
          { $inc: { last_message_sequence: 1 } },
          { returnDocument: 'after', session },
        );
        const nextSeq = Number(updated?.last_message_sequence);
        expect(nextSeq).toBe(4);

        await db.collection('messages').insertOne(
          {
            _id: 'msg-tx-01' as unknown as never,
            conversation_id: SEED_IDS.convOrderCtx,
            sequence: nextSeq,
            sender_id: SEED_IDS.buyerId,
            body: 'Tin nhắn transactional test',
            attachment_ids: [],
            status: MessageStatus.ACCEPTED,
            version: 1,
            idempotency_key: 'idem-tx-01',
            created_at: new Date(),
            updated_at: new Date(),
          },
          { session },
        );

        await db.collection('outbox_events').insertOne(
          {
            _id: 'ob-tx-01' as unknown as never,
            event_id: 'evt-tx-01',
            topic: 'message.events.v1',
            event_type: 'message.created',
            aggregate_id: SEED_IDS.convOrderCtx,
            payload: { message_id: 'msg-tx-01', sequence: nextSeq },
            status: OutboxStatus.PENDING,
            retry_count: 0,
            created_at: new Date(),
            published_at: null,
          },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }

    expect(await db.collection('messages').findOne({ _id: 'msg-tx-01' as unknown as never })).toBeTruthy();
    expect(await db.collection('outbox_events').findOne({ event_id: 'evt-tx-01' })).toBeTruthy();
  });

  it('verifies MongoLiveProbe returns healthy when connected and unhealthy when misconfigured', async () => {
    const healthyProbe = new MongoLiveProbe(
      loadAppConfig({ MONGO_URI: replSet.getUri('messagedb') }),
      conn.connection,
    );
    expect(await healthyProbe.check()).toEqual({ name: 'mongodb', healthy: true });

    const missingUriProbe = new MongoLiveProbe(loadAppConfig({ MONGO_URI: '' }), null);
    const res = await missingUriProbe.check();
    expect(res.healthy).toBe(false);
    expect(res.reason).toContain('MONGO_URI');
  });
});
