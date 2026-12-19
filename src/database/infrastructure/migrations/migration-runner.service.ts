import { Db } from 'mongodb';
import { MigrationRunSummary, MigrationStep } from './migration.interface';
import { createOrderedMigrations } from './migrations-001-to-009';

const MIGRATIONS_COLLECTION = '_migrations';

export class MigrationRunnerService {
  private readonly steps: MigrationStep[];

  constructor(steps?: MigrationStep[]) {
    this.steps = steps ?? createOrderedMigrations();
  }

  async runAll(db: Db, options: { includeSeed?: boolean } = {}): Promise<MigrationRunSummary> {
    const includeSeed = options.includeSeed ?? false;
    const applied: string[] = [];
    const skipped: string[] = [];

    const existing = await db.collection(MIGRATIONS_COLLECTION).find({}).toArray();
    const appliedSet = new Set(existing.map((doc) => String(doc._id)));

    for (const step of this.steps) {
      if (step.seedOnly && !includeSeed) {
        skipped.push(step.id);
        continue;
      }

      if (appliedSet.has(step.id)) {
        skipped.push(step.id);
        continue;
      }

      await step.up(db);
      await db.collection(MIGRATIONS_COLLECTION).insertOne({
        _id: step.id as unknown as never,
        name: step.name,
        applied_at: new Date(),
      });
      applied.push(step.id);
    }

    return { applied, skipped };
  }
}
