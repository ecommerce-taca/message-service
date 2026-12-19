import { Db } from 'mongodb';
import { ConversationStatus, ConversationType, MessageStatus } from '../../domain/enums';
import { MigrationStep } from './migration.interface';
import { MigrationPreflightService } from './preflight.service';
import { buildSeedFixture } from './seed-fixture.data';

async function ensureCollection(
  db: Db,
  name: string,
  validator?: Record<string, unknown>,
): Promise<void> {
  const exists = await db.listCollections({ name }).hasNext();
  if (!exists) {
    await db.createCollection(name, validator ? { validator } : undefined);
  } else if (validator) {
    await db.command({ collMod: name, validator });
  }
}

export function createOrderedMigrations(
  preflight = new MigrationPreflightService(),
): MigrationStep[] {
  return [
    {
      id: '001',
      name: 'create_conversations_collection',
      up: async (db) => {
        await ensureCollection(db, 'conversations', {
          $jsonSchema: {
            bsonType: 'object',
            required: ['_id', 'type', 'status', 'participant_key', 'created_by'],
            properties: {
              type: { enum: Object.values(ConversationType) },
              status: { enum: Object.values(ConversationStatus) },
              last_message_sequence: { bsonType: ['int', 'long', 'double'], minimum: 0 },
            },
          },
        });
      },
    },
    {
      id: '002',
      name: 'create_participants_collection',
      up: async (db) => {
        await ensureCollection(db, 'participants');
      },
    },
    {
      id: '003',
      name: 'create_messages_collection',
      up: async (db) => {
        await ensureCollection(db, 'messages', {
          $jsonSchema: {
            bsonType: 'object',
            required: ['_id', 'conversation_id', 'sequence', 'sender_id', 'status', 'version', 'idempotency_key'],
            properties: {
              sequence: { bsonType: ['int', 'long', 'double'], minimum: 1 },
              status: { enum: Object.values(MessageStatus) },
              version: { bsonType: ['int', 'long', 'double'], minimum: 1 },
              body: { bsonType: ['string', 'null'], maxLength: 5000 },
            },
          },
        });
      },
    },
    {
      id: '004',
      name: 'create_message_attachments_collection',
      up: async (db) => {
        await ensureCollection(db, 'message_attachments');
      },
    },
    {
      id: '005',
      name: 'create_read_states_collection',
      up: async (db) => {
        await ensureCollection(db, 'read_states');
      },
    },
    {
      id: '006',
      name: 'create_message_audits_collection',
      up: async (db) => {
        await ensureCollection(db, 'message_audits');
      },
    },
    {
      id: '007',
      name: 'create_processed_and_outbox_events_collections',
      up: async (db) => {
        await ensureCollection(db, 'processed_events');
        await ensureCollection(db, 'outbox_events');
      },
    },
    {
      id: '008',
      name: 'preflight_and_create_indexes',
      up: async (db) => {
        await preflight.verifyOrThrow(db);

        await db.collection('conversations').createIndex(
          { participant_key: 1 },
          { unique: true, name: 'uq_conversations_participant_key' },
        );
        await db.collection('conversations').createIndex(
          { shop_id: 1, last_message_at: -1 },
          { name: 'idx_conversations_shop_last_msg' },
        );
        await db.collection('conversations').createIndex(
          { status: 1, last_message_at: -1 },
          { name: 'idx_conversations_status_last_msg' },
        );

        await db.collection('participants').createIndex(
          { conversation_id: 1, user_id: 1 },
          { unique: true, name: 'uq_participants_conv_user' },
        );
        await db.collection('participants').createIndex(
          { user_id: 1, status: 1, conversation_id: 1 },
          { name: 'idx_participants_user_status_conv' },
        );

        await db.collection('messages').createIndex(
          { conversation_id: 1, sequence: 1 },
          { unique: true, name: 'uq_messages_conv_sequence' },
        );
        await db.collection('messages').createIndex(
          { sender_id: 1, conversation_id: 1, idempotency_key: 1 },
          { unique: true, name: 'uq_messages_sender_conv_idem' },
        );
        await db.collection('messages').createIndex(
          { conversation_id: 1, created_at: -1 },
          { name: 'idx_messages_conv_created' },
        );

        await db.collection('message_attachments').createIndex(
          { object_key: 1 },
          { unique: true, name: 'uq_attachments_object_key' },
        );
        await db.collection('message_attachments').createIndex(
          { message_id: 1, status: 1, sort_order: 1 },
          { name: 'idx_attachments_msg_status_order' },
        );
        await db.collection('message_attachments').createIndex(
          { message_id: 1, sha256: 1 },
          { name: 'idx_attachments_msg_sha256' },
        );

        await db.collection('read_states').createIndex(
          { conversation_id: 1, user_id: 1 },
          { unique: true, name: 'uq_read_states_conv_user' },
        );

        await db.collection('message_audits').createIndex(
          { target_id: 1, occurred_at: -1 },
          { name: 'idx_audits_target_occurred' },
        );
        await db.collection('message_audits').createIndex(
          { actor_user_id: 1, occurred_at: -1 },
          { name: 'idx_audits_actor_occurred' },
        );

        await db.collection('processed_events').createIndex(
          { event_id: 1 },
          { unique: true, name: 'uq_processed_events_event_id' },
        );

        await db.collection('outbox_events').createIndex(
          { event_id: 1 },
          { unique: true, name: 'uq_outbox_events_event_id' },
        );
        await db.collection('outbox_events').createIndex(
          { status: 1, created_at: 1 },
          { name: 'idx_outbox_status_created' },
        );
      },
    },
    {
      id: '009',
      name: 'seed_local_test_fixtures',
      seedOnly: true,
      up: async (db) => {
        const seed = buildSeedFixture();
        const upsertMany = async (col: string, docs: Array<{ _id: string } & Record<string, unknown>>) => {
          for (const doc of docs) {
            await db.collection(col).updateOne(
              { _id: doc._id as unknown as never },
              { $setOnInsert: doc },
              { upsert: true },
            );
          }
        };

        await upsertMany('conversations', seed.conversations);
        await upsertMany('participants', seed.participants);
        await upsertMany('messages', seed.messages);
        await upsertMany('message_attachments', seed.attachments);
        await upsertMany('read_states', seed.readStates);
        await upsertMany('processed_events', seed.processedEvents);
      },
    },
  ];
}
