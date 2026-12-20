import { Injectable } from '@nestjs/common';
import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

@Injectable()
export class MetricsService {
  private readonly registry: Registry;
  private readonly httpRequestsTotal: Counter<'method' | 'route' | 'status_code'>;
  private readonly httpRequestDurationSeconds: Histogram<'method' | 'route' | 'status_code'>;
  private readonly attachmentsCompletedTotal: Counter<'outcome'>;
  private readonly orphanAttachmentsCleanedTotal: Counter<string>;
  private readonly rateLimitHitsTotal: Counter<'scope'>;
  private readonly outboxEventsTotal: Counter<'outcome'>;
  private readonly kafkaConsumedEventsTotal: Counter<'status'>;

  constructor() {
    this.registry = new Registry();
    if (process.env.NODE_ENV !== 'test') {
      collectDefaultMetrics({
        register: this.registry,
        prefix: 'message_service_',
      });
    }

    this.httpRequestsTotal = new Counter({
      name: 'message_service_http_requests_total',
      help: 'Total HTTP requests processed by message-service',
      labelNames: ['method', 'route', 'status_code'],
      registers: [this.registry],
    });

    this.httpRequestDurationSeconds = new Histogram({
      name: 'message_service_http_request_duration_seconds',
      help: 'HTTP request latency in seconds',
      labelNames: ['method', 'route', 'status_code'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
      registers: [this.registry],
    });

    this.attachmentsCompletedTotal = new Counter({
      name: 'message_service_attachments_completed_total',
      help: 'Attachment completion outcomes',
      labelNames: ['outcome'],
      registers: [this.registry],
    });

    this.orphanAttachmentsCleanedTotal = new Counter({
      name: 'message_service_orphan_attachments_cleaned_total',
      help: 'Total orphan attachments cleaned up from object storage and MongoDB',
      registers: [this.registry],
    });

    this.rateLimitHitsTotal = new Counter({
      name: 'message_service_rate_limit_hits_total',
      help: 'Total HTTP requests rejected by rate limiting',
      labelNames: ['scope'],
      registers: [this.registry],
    });

    this.outboxEventsTotal = new Counter({
      name: 'message_service_outbox_events_total',
      help: 'Total outbox events relayed to Kafka or dead-lettered',
      labelNames: ['outcome'],
      registers: [this.registry],
    });

    this.kafkaConsumedEventsTotal = new Counter({
      name: 'message_service_kafka_consumed_events_total',
      help: 'Total incoming Kafka domain events processed or deduplicated',
      labelNames: ['status'],
      registers: [this.registry],
    });
  }

  get contentType(): string {
    return this.registry.contentType;
  }

  recordHttpRequest(method: string, route: string, statusCode: number, durationMs: number): void {
    const normalizedRoute = this.normalizeRoute(route);
    const status = String(statusCode);
    this.httpRequestsTotal.inc({ method, route: normalizedRoute, status_code: status });
    this.httpRequestDurationSeconds.observe(
      { method, route: normalizedRoute, status_code: status },
      durationMs / 1000,
    );
  }

  recordAttachmentComplete(outcome: 'ready' | 'rejected_magic_bytes' | 'rejected_metadata'): void {
    this.attachmentsCompletedTotal.inc({ outcome });
  }

  recordOrphansCleaned(count: number): void {
    if (count > 0) {
      this.orphanAttachmentsCleanedTotal.inc(count);
    }
  }

  recordRateLimitHit(scope: string): void {
    this.rateLimitHitsTotal.inc({ scope });
  }

  recordOutboxOutcome(outcome: 'published' | 'failed' | 'dead_letter'): void {
    this.outboxEventsTotal.inc({ outcome });
  }

  recordKafkaConsumed(status: 'processed' | 'duplicate' | 'ignored' | 'invalid'): void {
    this.kafkaConsumedEventsTotal.inc({ status });
  }

  async renderMetrics(): Promise<string> {
    return this.registry.metrics();
  }

  private normalizeRoute(rawUrl: string): string {
    const pathOnly = rawUrl.split('?')[0] || '/';
    return pathOnly
      .replace(/\/(cv|msg|att|med|usr|shop|ord)-[a-zA-Z0-9-]+/g, '/:$1_id')
      .replace(/\/[0-9a-f]{24}/gi, '/:id');
  }
}
