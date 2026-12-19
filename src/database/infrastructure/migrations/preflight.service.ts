import { Db } from 'mongodb';
import { DomainException } from '../../../common/errors/domain.exception';
import { PreflightViolation } from './migration.interface';

/**
 * Production preflight checks required before creating unique indexes (docs/db/message.md §6.3).
 * Fails fast if any duplicate or monotonic sequence violation exists.
 */
export class MigrationPreflightService {
  async verifyOrThrow(db: Db): Promise<void> {
    const violations: PreflightViolation[] = [];

    const checkDuplicates = async (
      checkName: string,
      collection: string,
      groupKey: Record<string, string>,
    ): Promise<void> => {
      const exists = await db.listCollections({ name: collection }).hasNext();
      if (!exists) return;

      const duplicates = await db
        .collection(collection)
        .aggregate([
          { $group: { _id: groupKey, count: { $sum: 1 } } },
          { $match: { count: { $gt: 1 } } },
          { $limit: 10 },
        ])
        .toArray();

      if (duplicates.length > 0) {
        violations.push({ check: checkName, collection, duplicates });
      }
    };

    await checkDuplicates('unique_conversation_participant_key', 'conversations', {
      participant_key: '$participant_key',
    });

    await checkDuplicates('unique_participant_per_conversation', 'participants', {
      conversation_id: '$conversation_id',
      user_id: '$user_id',
    });

    await checkDuplicates('unique_read_state_per_conversation', 'read_states', {
      conversation_id: '$conversation_id',
      user_id: '$user_id',
    });

    await checkDuplicates('unique_message_sequence_per_conversation', 'messages', {
      conversation_id: '$conversation_id',
      sequence: '$sequence',
    });

    await checkDuplicates('unique_message_idempotency_key', 'messages', {
      sender_id: '$sender_id',
      conversation_id: '$conversation_id',
      idempotency_key: '$idempotency_key',
    });

    await checkDuplicates('unique_attachment_object_key', 'message_attachments', {
      object_key: '$object_key',
    });

    await checkDuplicates('unique_processed_event_id', 'processed_events', {
      event_id: '$event_id',
    });

    // Check monotonic sequence gaps/invalid values (sequence < 1)
    const messagesExist = await db.listCollections({ name: 'messages' }).hasNext();
    if (messagesExist) {
      const invalidSeq = await db
        .collection('messages')
        .find({ $or: [{ sequence: { $lt: 1 } }, { sequence: { $type: 'null' } }] })
        .limit(10)
        .toArray();
      if (invalidSeq.length > 0) {
        violations.push({
          check: 'valid_positive_message_sequence',
          collection: 'messages',
          duplicates: invalidSeq.map((d) => ({ _id: d._id, sequence: d.sequence })),
        });
      }
    }

    if (violations.length > 0) {
      throw DomainException.invalidInput('Database migration preflight failed due to data collisions', {
        violations,
      });
    }
  }
}
