import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Inject,
} from '@nestjs/common';
import { Response } from 'express';
import { DomainException, ErrorDetails } from '../errors/domain.exception';
import { MessageErrorCode } from '../errors/error-codes';
import { RequestWithContext } from '../observability/request-context.middleware';
import { LOGGER_PORT, LoggerPort } from '../observability/structured-logger.service';
import { extractOrCreateTraceContext } from '../observability/trace-context';
import { sanitizeUrlForLog } from '../observability/pii-redactor';

interface ErrorEnvelope {
  error: {
    code: MessageErrorCode;
    message: string;
    details: ErrorDetails;
    trace_id: string;
  };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(@Inject(LOGGER_PORT) private readonly logger: LoggerPort) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<RequestWithContext>();

    const traceCtx = req.traceContext ?? extractOrCreateTraceContext(req.headers ?? {});
    const mapped = this.mapException(exception);

    this.logger.error({
      event: 'http.request.error',
      trace_id: traceCtx.traceId,
      span_id: traceCtx.spanId,
      request_id: traceCtx.requestId,
      route: sanitizeUrlForLog(req.originalUrl || req.url || ''),
      method: req.method,
      status_code: mapped.status,
      error_code: mapped.code,
      error_name: exception instanceof Error ? exception.name : typeof exception,
    });

    const envelope: ErrorEnvelope = {
      error: {
        code: mapped.code,
        message: mapped.message,
        details: mapped.details,
        trace_id: traceCtx.traceId,
      },
    };

    res.status(mapped.status).json(envelope);
  }

  private mapException(exception: unknown): {
    status: number;
    code: MessageErrorCode;
    message: string;
    details: ErrorDetails;
  } {
    if (exception instanceof DomainException) {
      return {
        status: exception.httpStatus,
        code: exception.code,
        message: exception.message,
        details: exception.details,
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const rawResponse = exception.getResponse();
      const parsed = this.extractHttpExceptionPayload(rawResponse, exception.message);
      return {
        status,
        code: this.mapHttpStatusToCode(status),
        message: parsed.message,
        details: parsed.details,
      };
    }

    if (this.isMongoDuplicateKeyError(exception)) {
      return {
        status: HttpStatus.CONFLICT,
        code: MessageErrorCode.MESSAGE_IDEMPOTENCY_CONFLICT,
        message: 'Duplicate resource conflict',
        details: {},
      };
    }

    if (this.isDependencyError(exception)) {
      return {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: MessageErrorCode.MESSAGE_DEPENDENCY_UNAVAILABLE,
        message: 'Required dependency is unavailable',
        details: {},
      };
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      code: MessageErrorCode.MESSAGE_INTERNAL_ERROR,
      message: 'An unexpected internal error occurred',
      details: {},
    };
  }

  private mapHttpStatusToCode(status: number): MessageErrorCode {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return MessageErrorCode.MESSAGE_INVALID_INPUT;
      case HttpStatus.UNAUTHORIZED:
        return MessageErrorCode.MESSAGE_UNAUTHENTICATED;
      case HttpStatus.FORBIDDEN:
        return MessageErrorCode.MESSAGE_FORBIDDEN;
      case HttpStatus.NOT_FOUND:
        return MessageErrorCode.MESSAGE_NOT_FOUND;
      case HttpStatus.CONFLICT:
        return MessageErrorCode.MESSAGE_VERSION_CONFLICT;
      case HttpStatus.TOO_MANY_REQUESTS:
        return MessageErrorCode.MESSAGE_RATE_LIMITED;
      case HttpStatus.SERVICE_UNAVAILABLE:
        return MessageErrorCode.MESSAGE_DEPENDENCY_UNAVAILABLE;
      default:
        return MessageErrorCode.MESSAGE_INTERNAL_ERROR;
    }
  }

  private extractHttpExceptionPayload(
    rawResponse: string | object,
    fallbackMessage: string,
  ): { message: string; details: ErrorDetails } {
    if (typeof rawResponse === 'string') {
      return { message: rawResponse, details: {} };
    }
    const obj = rawResponse as Record<string, unknown>;
    if (Array.isArray(obj.message)) {
      return {
        message: 'Validation failed',
        details: { validation_errors: obj.message },
      };
    }
    if (typeof obj.message === 'string') {
      return { message: obj.message, details: {} };
    }
    return { message: fallbackMessage || 'Request failed', details: {} };
  }

  private isMongoDuplicateKeyError(err: unknown): boolean {
    return (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: unknown }).code === 11000
    );
  }

  private isDependencyError(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    const name = err.name || '';
    const msg = err.message || '';
    const code = (err as Error & { code?: string }).code || '';
    return (
      /Mongo(Network|ServerSelection|Timeout)/i.test(name) ||
      /KafkaJS(Connection|Broker|NumberOfRetries)/i.test(name) ||
      /ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND/i.test(code) ||
      /ECONNREFUSED|ETIMEDOUT/i.test(msg)
    );
  }
}
