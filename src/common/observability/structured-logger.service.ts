import { Injectable, Optional } from '@nestjs/common';
import { AppConfig, loadAppConfig } from '../../config/app-config';
import { redactSensitiveData, sanitizeUrlForLog } from './pii-redactor';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogRecordInput {
  event: string;
  trace_id?: string;
  span_id?: string;
  request_id?: string;
  route?: string;
  method?: string;
  status_code?: number;
  duration_ms?: number;
  [key: string]: unknown;
}

export interface LoggerPort {
  log(level: LogLevel, payload: LogRecordInput): void;
  info(payload: LogRecordInput): void;
  warn(payload: LogRecordInput): void;
  error(payload: LogRecordInput): void;
}

export const LOGGER_PORT = Symbol('LOGGER_PORT');

@Injectable()
export class StructuredJsonLogger implements LoggerPort {
  private readonly config: AppConfig;

  constructor(@Optional() config?: AppConfig) {
    this.config = config ?? loadAppConfig();
  }

  log(level: LogLevel, payload: LogRecordInput): void {
    const sanitized = redactSensitiveData(payload) as Record<string, unknown>;
    const record: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level,
      service: this.config.serviceName,
      env: this.config.nodeEnv,
      version: this.config.serviceVersion,
      event: payload.event,
      trace_id: payload.trace_id ?? null,
      span_id: payload.span_id ?? null,
      request_id: payload.request_id ?? null,
      route: payload.route ? sanitizeUrlForLog(payload.route) : null,
      method: payload.method ?? null,
      status_code: payload.status_code ?? null,
      duration_ms: payload.duration_ms ?? null,
      ...sanitized,
    };

    if (this.config.nodeEnv !== 'test') {
      process.stdout.write(JSON.stringify(record) + '\n');
    }
  }

  info(payload: LogRecordInput): void {
    this.log('info', payload);
  }

  warn(payload: LogRecordInput): void {
    this.log('warn', payload);
  }

  error(payload: LogRecordInput): void {
    this.log('error', payload);
  }
}
