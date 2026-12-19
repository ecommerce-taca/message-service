import { Inject, Injectable } from '@nestjs/common';
import { DomainException } from '../../common/errors/domain.exception';
import {
  DEPENDENCY_PROBES_TOKEN,
  DependencyProbe,
  ProbeResult,
} from '../domain/dependency-probe.port';

export interface LiveStatus {
  status: 'ok';
  uptime_sec: number;
}

export interface ReadyStatus {
  status: 'ok';
  checks: Record<string, { status: 'up' | 'down'; reason?: string }>;
}

@Injectable()
export class HealthService {
  constructor(
    @Inject(DEPENDENCY_PROBES_TOKEN)
    private readonly probes: DependencyProbe[],
  ) {}

  checkLive(): LiveStatus {
    return {
      status: 'ok',
      uptime_sec: Math.floor(process.uptime()),
    };
  }

  async checkReady(): Promise<ReadyStatus> {
    const results: ProbeResult[] = await Promise.all(
      this.probes.map(async (probe) => {
        try {
          return await probe.check();
        } catch (err) {
          return {
            name: probe.name,
            healthy: false,
            reason: err instanceof Error ? err.message : 'Probe execution failed',
          };
        }
      }),
    );

    const checks: Record<string, { status: 'up' | 'down'; reason?: string }> = {};
    let allHealthy = true;

    for (const r of results) {
      checks[r.name] = {
        status: r.healthy ? 'up' : 'down',
        ...(r.reason ? { reason: r.reason } : {}),
      };
      if (!r.healthy) {
        allHealthy = false;
      }
    }

    if (!allHealthy) {
      throw DomainException.dependencyUnavailable({ checks });
    }

    return {
      status: 'ok',
      checks,
    };
  }
}
