import { Db } from 'mongodb';

export interface MigrationStep {
  readonly id: string;
  readonly name: string;
  readonly seedOnly?: boolean;
  up(db: Db): Promise<void>;
}

export interface PreflightViolation {
  check: string;
  collection: string;
  duplicates: unknown[];
}

export interface MigrationRunSummary {
  applied: string[];
  skipped: string[];
}
