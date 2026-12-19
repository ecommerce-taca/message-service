import { Inject, Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { LOGGER_PORT, LoggerPort } from './structured-logger.service';
import { extractOrCreateTraceContext, TraceContext } from './trace-context';
import { sanitizeUrlForLog } from './pii-redactor';

export interface RequestWithContext extends Request {
  traceContext?: TraceContext;
}

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  constructor(@Inject(LOGGER_PORT) private readonly logger: LoggerPort) {}

  use(req: RequestWithContext, res: Response, next: NextFunction): void {
    const startMs = Date.now();
    const ctx = extractOrCreateTraceContext(req.headers);
    req.traceContext = ctx;

    res.setHeader('X-Request-ID', ctx.requestId);
    res.setHeader('traceparent', ctx.traceparent);
    if (ctx.tracestate) {
      res.setHeader('tracestate', ctx.tracestate);
    }

    res.on('finish', () => {
      const durationMs = Date.now() - startMs;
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
