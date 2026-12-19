import mongoose from 'mongoose';
import { loadAppConfig } from '../../../config/app-config';
import { MigrationRunnerService } from './migration-runner.service';

async function main(): Promise<void> {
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
