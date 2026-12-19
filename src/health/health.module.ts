import { Module } from '@nestjs/common';
import { loadAppConfig } from '../config/app-config';
import { HealthService } from './application/health.service';
import { DEPENDENCY_PROBES_TOKEN } from './domain/dependency-probe.port';
import {
  KafkaConfigProbe,
  MongoConfigProbe,
  S3ConfigProbe,
} from './infrastructure/config-dependency.probes';
import { HealthController } from './presentation/health.controller';

@Module({
  controllers: [HealthController],
  providers: [
    {
      provide: DEPENDENCY_PROBES_TOKEN,
      useFactory: () => {
        const config = loadAppConfig();
        return [
          new MongoConfigProbe(config),
          new KafkaConfigProbe(config),
          new S3ConfigProbe(config),
        ];
      },
    },
    HealthService,
  ],
})
export class HealthModule {}
