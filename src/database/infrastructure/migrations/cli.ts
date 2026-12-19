import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import mongoose from 'mongoose';
import { loadAppConfig } from '../../../config/app-config';
import { MigrationRunnerService } from './migration-runner.service';

function loadDotEnvIfPresent(): void {
  const envPath = resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) {
    return;
  }
  const content = readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const mode = process.argv[2] || 'migrate';
  const includeSeed = mode === 'seed';
  const config = loadAppConfig();

  if (!config.mongoUri) {
    throw new Error('MONGO_URI is required to run database migrations');
  }

  const conn = await mongoose.connect(config.mongoUri);
  try {
    const db = conn.connection.db;
    if (!db) {
      throw new Error('MongoDB connection db handle is unavailable');
    }
    const runner = new MigrationRunnerService();
    const result = await runner.runAll(db, { includeSeed });
    process.stdout.write(
      JSON.stringify({ event: 'db.migration.completed', mode, ...result }) + '\n',
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(
    JSON.stringify({
      event: 'db.migration.failed',
      message: err instanceof Error ? err.message : String(err),
    }) + '\n',
  );
  process.exit(1);
});
