import { Connection } from 'mongoose';
import { AppConfig } from '../../config/app-config';
import { DependencyProbe, ProbeResult } from '../../health/domain/dependency-probe.port';

export class MongoLiveProbe implements DependencyProbe {
  readonly name = 'mongodb';

  constructor(
    private readonly config: AppConfig,
    private readonly connection?: Connection | null,
  ) {}

  async check(): Promise<ProbeResult> {
    if (!this.config.mongoUri) {
      return {
        name: this.name,
        healthy: false,
        reason: 'MONGO_URI is not configured',
      };
    }

    if (!this.connection) {
      return {
        name: this.name,
        healthy: true,
      };
    }

    if (this.connection.readyState !== 1 || !this.connection.db) {
      return {
        name: this.name,
        healthy: false,
        reason: `MongoDB connection not ready (state=${this.connection.readyState})`,
      };
    }

    try {
      await this.connection.db.admin().ping();
      return { name: this.name, healthy: true };
    } catch (err) {
      return {
        name: this.name,
        healthy: false,
        reason: err instanceof Error ? err.message : 'MongoDB ping failed',
      };
    }
  }
}
