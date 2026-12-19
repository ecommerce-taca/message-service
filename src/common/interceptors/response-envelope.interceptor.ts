import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, map } from 'rxjs';
import { RequestWithContext } from '../observability/request-context.middleware';
import { extractOrCreateTraceContext } from '../observability/trace-context';

export interface EnvelopedResponse<T = unknown> {
  data: T;
  meta: {
    request_id: string;
    [key: string]: unknown;
  };
}

@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<EnvelopedResponse> {
    const req = context.switchToHttp().getRequest<RequestWithContext>();
    const traceCtx = req.traceContext ?? extractOrCreateTraceContext(req.headers ?? {});

    return next.handle().pipe(
      map((payload: unknown) => {
        if (
          payload &&
          typeof payload === 'object' &&
          'data' in payload &&
          'meta' in payload &&
          typeof (payload as Record<string, unknown>).meta === 'object'
        ) {
          const existing = payload as EnvelopedResponse;
          return {
            data: existing.data,
            meta: {
              ...existing.meta,
              request_id: existing.meta.request_id ?? traceCtx.requestId,
            },
          };
        }

        return {
          data: payload,
          meta: {
            request_id: traceCtx.requestId,
          },
        };
      }),
    );
  }
}
