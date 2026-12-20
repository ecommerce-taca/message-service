import * as net from 'node:net';
import { AppConfig } from '../../config/app-config';
import { DependencyProbe, ProbeResult } from '../domain/dependency-probe.port';

const DEFAULT_PROBE_TIMEOUT_MS = 1500;

function probeTcpEndpoint(host: string, port: number, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function parseUrlHostPort(rawUrl: string, defaultPort: number): { host: string; port: number } | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname;
    const port = parsed.port ? Number.parseInt(parsed.port, 10) : defaultPort;
    if (!host || !Number.isFinite(port) || port <= 0) {
      return null;
    }
    return { host, port };
  } catch {
    return null;
  }
}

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

export class RedisLiveProbe implements DependencyProbe {
  readonly name = 'redis';
  constructor(private readonly config: AppConfig) {}

  async check(): Promise<ProbeResult> {
    if (!this.config.redisUrl) {
      return { name: this.name, healthy: false, reason: 'REDIS_URL is not configured' };
    }
    if (this.config.nodeEnv === 'test' || process.env.NODE_ENV === 'test') {
      return { name: this.name, healthy: true };
    }
    const target = parseUrlHostPort(this.config.redisUrl, 6379);
    if (!target) {
      return { name: this.name, healthy: false, reason: 'REDIS_URL is invalid' };
    }
    const reachable = await probeTcpEndpoint(target.host, target.port);
    return {
      name: this.name,
      healthy: reachable,
      ...(reachable ? {} : { reason: `Redis unreachable at ${target.host}:${target.port}` }),
    };
  }
}

export class KafkaConfigProbe implements DependencyProbe {
  readonly name = 'kafka';
  constructor(private readonly config: AppConfig) {}

  async check(): Promise<ProbeResult> {
    if (this.config.kafkaBrokers.length === 0) {
      return { name: this.name, healthy: false, reason: 'KAFKA_BROKERS is not configured' };
    }
    if (this.config.nodeEnv === 'test' || process.env.NODE_ENV === 'test') {
      return { name: this.name, healthy: true };
    }
    const firstBroker = this.config.kafkaBrokers[0] ?? '';
    const [host, portStr] = firstBroker.split(':');
    const port = Number.parseInt(portStr ?? '9092', 10);
    if (!host || !Number.isFinite(port)) {
      return { name: this.name, healthy: false, reason: 'KAFKA_BROKERS entry is invalid' };
    }
    const reachable = await probeTcpEndpoint(host, port);
    return {
      name: this.name,
      healthy: reachable,
      ...(reachable ? {} : { reason: `Kafka broker unreachable at ${host}:${port}` }),
    };
  }
}

export class S3ConfigProbe implements DependencyProbe {
  readonly name = 's3';
  constructor(private readonly config: AppConfig) {}

  async check(): Promise<ProbeResult> {
    if (!this.config.s3Endpoint || !this.config.s3Bucket) {
      return {
        name: this.name,
        healthy: false,
        reason: 'S3_ENDPOINT or S3_BUCKET is not configured',
      };
    }
    if (this.config.nodeEnv === 'test' || process.env.NODE_ENV === 'test') {
      return { name: this.name, healthy: true };
    }
    const defaultPort = this.config.s3Endpoint.startsWith('https://') ? 443 : 80;
    const target = parseUrlHostPort(this.config.s3Endpoint, defaultPort);
    if (!target) {
      return { name: this.name, healthy: false, reason: 'S3_ENDPOINT is invalid' };
    }
    const reachable = await probeTcpEndpoint(target.host, target.port);
    return {
      name: this.name,
      healthy: reachable,
      ...(reachable ? {} : { reason: `S3 endpoint unreachable at ${target.host}:${target.port}` }),
    };
  }
}
