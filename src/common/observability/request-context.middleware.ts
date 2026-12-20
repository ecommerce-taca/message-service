import { Inject, Injectable, NestMiddleware, Optional } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { MetricsService } from '../../observability/application/metrics.service';
import { MessageErrorCode } from '../errors/error-codes';

function hasMongoOperatorKey(value: unknown, depth = 0): boolean {
  if (depth > 8 || !value || typeof value !== 'object') {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasMongoOperatorKey(item, depth + 1));
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (key.startsWith('$') || key.includes('[$') || key.includes('.')) {
      return true;
    }
    if (hasMongoOperatorKey(nested, depth + 1)) {
      return true;
    }
  }
  return false;
}
import { LOGGER_PORT, LoggerPort } from './structured-logger.service';
import { extractOrCreateTraceContext, TraceContext } from './trace-context';
import { sanitizeUrlForLog } from './pii-redactor';

export interface RequestWithContext extends Request {
  traceContext?: TraceContext;
}

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  constructor(
    @Inject(LOGGER_PORT) private readonly logger: LoggerPort,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  use(req: RequestWithContext, res: Response, next: NextFunction): void {
    const startMs = Date.now();
    const ctx = extractOrCreateTraceContext(req.headers);
    req.traceContext = ctx;

    res.setHeader('X-Request-ID', ctx.requestId);
    res.setHeader('X-Trace-Id', ctx.traceId);
    res.setHeader('traceparent', ctx.traceparent);
    if (ctx.tracestate) {
      res.setHeader('tracestate', ctx.tracestate);
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-XSS-Protection', '0');

    if (hasMongoOperatorKey(req.query) || hasMongoOperatorKey(req.body)) {
      res.status(400).json({
        error: {
          code: MessageErrorCode.MESSAGE_INVALID_INPUT,
          message: 'Potentially unsafe query or payload operator rejected',
          details: {},
          trace_id: ctx.traceId,
        },
      });
      return;
    }

    res.on('finish', () => {
      const durationMs = Date.now() - startMs;
      this.metrics?.recordHttpRequest(req.method, req.originalUrl || req.url, res.statusCode, durationMs);
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      this.logger.log(level, {
        event: 'http.request.completed',
        trace_id: ctx.traceId,
        span_id: ctx.spanId,
        request_id: ctx.requestId,
        route: sanitizeUrlForLog(req.originalUrl || req.url),
        method: req.method,
        status_code: res.statusCode,
        duration_ms: durationMs,
      });
    });

    next();
  }
}
