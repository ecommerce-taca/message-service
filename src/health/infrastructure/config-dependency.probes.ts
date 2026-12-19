import { AppConfig } from '../../config/app-config';
import { DependencyProbe, ProbeResult } from '../domain/dependency-probe.port';

export class MongoConfigProbe implements DependencyProbe {
  readonly name = 'mongodb';
  constructor(private readonly config: AppConfig) {}

  async check(): Promise<ProbeResult> {
    const ok = Boolean(this.config.mongoUri);
    return {
      name: this.name,
      healthy: ok,
      ...(ok ? {} : { reason: 'MONGO_URI is not configured' }),
    };
  }
}

export class KafkaConfigProbe implements DependencyProbe {
  readonly name = 'kafka';
  constructor(private readonly config: AppConfig) {}

  async check(): Promise<ProbeResult> {
    const ok = this.config.kafkaBrokers.length > 0;
    return {
      name: this.name,
      healthy: ok,
      ...(ok ? {} : { reason: 'KAFKA_BROKERS is not configured' }),
    };
  }
}

export class S3ConfigProbe implements DependencyProbe {
  readonly name = 's3';
  constructor(private readonly config: AppConfig) {}

  async check(): Promise<ProbeResult> {
    const ok = Boolean(this.config.s3Endpoint && this.config.s3Bucket);
    return {
      name: this.name,
      healthy: ok,
      ...(ok ? {} : { reason: 'S3_ENDPOINT or S3_BUCKET is not configured' }),
    };
  }
}
