import { Controller, Get } from '@nestjs/common';
import { HealthService, LiveStatus, ReadyStatus } from '../application/health.service';

@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get('live')
  getLive(): LiveStatus {
    return this.healthService.checkLive();
  }

  @Get('ready')
  async getReady(): Promise<ReadyStatus> {
    return this.healthService.checkReady();
  }
}
