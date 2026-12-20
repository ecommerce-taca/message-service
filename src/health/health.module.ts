import { Module } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { loadAppConfig } from '../config/app-config';
import { MongoLiveProbe } from '../database/infrastructure/mongo-health.probe';
import { HealthService } from './application/health.service';
import { DEPENDENCY_PROBES_TOKEN } from './domain/dependency-probe.port';
import { KafkaConfigProbe, RedisLiveProbe, S3ConfigProbe } from './infrastructure/config-dependency.probes';
import { HealthController } from './presentation/health.controller';

@Module({
  controllers: [HealthController],
  providers: [
    {
      provide: DEPENDENCY_PROBES_TOKEN,
      inject: [{ token: getConnectionToken(), optional: true }],
      useFactory: (connection?: Connection) => {
        const config = loadAppConfig();
        return [
          new MongoLiveProbe(config, connection ?? null),
          new RedisLiveProbe(config),
          new KafkaConfigProbe(config),
          new S3ConfigProbe(config),
        ];
      },
    },
    HealthService,
  ],
})
export class HealthModule {}
