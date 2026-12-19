import { ArgumentsHost, BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DomainException } from '../../src/common/errors/domain.exception';
import { MessageErrorCode } from '../../src/common/errors/error-codes';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { LoggerPort } from '../../src/common/observability/structured-logger.service';

describe('AllExceptionsFilter (Zero Unhandled Exceptions)', () => {
  let filter: AllExceptionsFilter;
  let mockLogger: jest.Mocked<LoggerPort>;
  let mockJson: jest.Mock;
  let mockStatus: jest.Mock;
  let mockHost: ArgumentsHost;

  beforeEach(() => {
    mockLogger = {
      log: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    filter = new AllExceptionsFilter(mockLogger);
    mockJson = jest.fn();
    mockStatus = jest.fn().mockReturnValue({ json: mockJson });

    const mockReq = {
      headers: {},
      method: 'POST',
      originalUrl: '/api/v1/conversations/cv-1/messages?access_token=secret-jwt',
      traceContext: {
        requestId: 'req-123',
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
        spanId: '00f067aa0ba902b7',
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      },
    };

    mockHost = {
      switchToHttp: () => ({
        getResponse: () => ({ status: mockStatus }),
        getRequest: () => mockReq,
      }),
    } as unknown as ArgumentsHost;
  });

  it('maps DomainException directly to spec envelope', () => {
    filter.catch(DomainException.conversationClosed('cv-1'), mockHost);
    expect(mockStatus).toHaveBeenCalledWith(409);
    expect(mockJson).toHaveBeenCalledWith({
      error: {
        code: MessageErrorCode.CONVERSATION_CLOSED,
        message: 'Conversation is closed',
        details: { conversation_id: 'cv-1' },
        trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
      },
    });
  });

  it('maps NestJS ValidationPipe BadRequestException array to MESSAGE_INVALID_INPUT', () => {
    filter.catch(new BadRequestException(['body must be shorter than 5000 characters']), mockHost);
    expect(mockStatus).toHaveBeenCalledWith(400);
    expect(mockJson).toHaveBeenCalledWith({
      error: {
        code: MessageErrorCode.MESSAGE_INVALID_INPUT,
        message: 'Validation failed',
        details: { validation_errors: ['body must be shorter than 5000 characters'] },
        trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
      },
    });
  });

  it('maps HttpException 403 and 404 accurately', () => {
    filter.catch(new ForbiddenException('Not a participant'), mockHost);
    expect(mockStatus).toHaveBeenCalledWith(403);
    expect(mockJson.mock.calls[0][0].error.code).toBe(MessageErrorCode.MESSAGE_FORBIDDEN);

    filter.catch(new NotFoundException('Route not found'), mockHost);
    expect(mockStatus).toHaveBeenCalledWith(404);
    expect(mockJson.mock.calls[1][0].error.code).toBe(MessageErrorCode.MESSAGE_NOT_FOUND);
  });

  it('maps MongoDB duplicate key (E11000) to 409 MESSAGE_IDEMPOTENCY_CONFLICT', () => {
    filter.catch({ code: 11000, message: 'E11000 duplicate key' }, mockHost);
    expect(mockStatus).toHaveBeenCalledWith(409);
    expect(mockJson.mock.calls[0][0].error.code).toBe(MessageErrorCode.MESSAGE_IDEMPOTENCY_CONFLICT);
  });

  it('maps network/dependency errors to 503 MESSAGE_DEPENDENCY_UNAVAILABLE', () => {
    const err = new Error('connect ECONNREFUSED 127.0.0.1:27017');
    err.name = 'MongoNetworkError';
    filter.catch(err, mockHost);
    expect(mockStatus).toHaveBeenCalledWith(503);
    expect(mockJson.mock.calls[0][0].error.code).toBe(MessageErrorCode.MESSAGE_DEPENDENCY_UNAVAILABLE);
  });

  it('catches unknown Error and non-Error throws without leaking stack traces or PII', () => {
    filter.catch(new Error('Sensitive DB password leaked'), mockHost);
    expect(mockStatus).toHaveBeenCalledWith(500);
    const body = mockJson.mock.calls[0][0];
    expect(body.error.code).toBe(MessageErrorCode.MESSAGE_INTERNAL_ERROR);
    expect(body.error.message).toBe('An unexpected internal error occurred');
    expect(JSON.stringify(body)).not.toContain('Sensitive DB password');
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        route: '/api/v1/conversations/cv-1/messages?access_token=[REDACTED]',
      }),
    );

    filter.catch('raw string throw', mockHost);
    expect(mockStatus).toHaveBeenLastCalledWith(500);
  });
});
