import { Inject, Injectable, NestMiddleware, Optional } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { MetricsService } from '../../observability/application/metrics.service';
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
