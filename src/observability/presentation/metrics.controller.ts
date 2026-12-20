import { Controller, Get, Res } from '@nestjs/common';
import { Response } from 'express';
import { MetricsService } from '../application/metrics.service';

@Controller()
export class MetricsController {
  constructor(private readonly metricsService: MetricsService) {}

  @Get('metrics')
  async getMetrics(@Res() res: Response): Promise<void> {
    const body = await this.metricsService.renderMetrics();
    res.setHeader('Content-Type', this.metricsService.contentType);
    res.status(200).send(body);
  }
}
