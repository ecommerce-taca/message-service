import { HttpStatus } from '@nestjs/common';
import { ERROR_HTTP_STATUS_MAP, MessageErrorCode } from './error-codes';

export type ErrorDetails = Record<string, unknown>;

export class DomainException extends Error {
  public readonly code: MessageErrorCode;
  public readonly httpStatus: HttpStatus;
  public readonly details: ErrorDetails;

  constructor(
    code: MessageErrorCode,
    message: string,
    details: ErrorDetails = {},
    cause?: unknown,
  ) {
    super(message);
    this.name = 'DomainException';
    this.code = code;
    this.httpStatus = ERROR_HTTP_STATUS_MAP[code] ?? HttpStatus.INTERNAL_SERVER_ERROR;
    this.details = details;
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }

  static invalidInput(message: string, details: ErrorDetails = {}): DomainException {
    return new DomainException(MessageErrorCode.MESSAGE_INVALID_INPUT, message, details);
  }

  static unauthenticated(message = 'Authentication required'): DomainException {
    return new DomainException(MessageErrorCode.MESSAGE_UNAUTHENTICATED, message);
  }

  static forbidden(message = 'Access denied', details: ErrorDetails = {}): DomainException {
    return new DomainException(MessageErrorCode.MESSAGE_FORBIDDEN, message, details);
  }

  static conversationNotFound(conversationId?: string): DomainException {
    return new DomainException(
      MessageErrorCode.CONVERSATION_NOT_FOUND,
      'Conversation not found',
      conversationId ? { conversation_id: conversationId } : {},
    );
  }

  static conversationClosed(conversationId?: string): DomainException {
    return new DomainException(
      MessageErrorCode.CONVERSATION_CLOSED,
      'Conversation is closed',
      conversationId ? { conversation_id: conversationId } : {},
    );
  }

  static messageNotFound(messageId?: string): DomainException {
    return new DomainException(
      MessageErrorCode.MESSAGE_NOT_FOUND,
      'Message not found',
      messageId ? { message_id: messageId } : {},
    );
  }

  static editExpired(windowMinutes = 15): DomainException {
    return new DomainException(
      MessageErrorCode.MESSAGE_EDIT_EXPIRED,
      'Message edit window has expired',
      { edit_window_minutes: windowMinutes },
    );
  }

  static idempotencyConflict(details: ErrorDetails = {}): DomainException {
    return new DomainException(
      MessageErrorCode.MESSAGE_IDEMPOTENCY_CONFLICT,
      'Idempotency key already used with a different payload',
      details,
    );
  }

  static versionConflict(expected?: number, actual?: number): DomainException {
    return new DomainException(
      MessageErrorCode.MESSAGE_VERSION_CONFLICT,
      'Message version conflict',
      {
        ...(expected !== undefined ? { expected_version: expected } : {}),
        ...(actual !== undefined ? { actual_version: actual } : {}),
      },
    );
  }

  static attachmentInvalid(message: string, details: ErrorDetails = {}): DomainException {
    return new DomainException(MessageErrorCode.MESSAGE_ATTACHMENT_INVALID, message, details);
  }

  static attachmentLimitExceeded(maxCount = 6): DomainException {
    return new DomainException(
      MessageErrorCode.MESSAGE_ATTACHMENT_LIMIT_EXCEEDED,
      `Maximum ${maxCount} attachments allowed per message`,
      { max_attachments: maxCount },
    );
  }

  static rateLimited(retryAfterSec?: number): DomainException {
    return new DomainException(
      MessageErrorCode.MESSAGE_RATE_LIMITED,
      'Rate limit exceeded',
      retryAfterSec !== undefined ? { retry_after_sec: retryAfterSec } : {},
    );
  }

  static dependencyUnavailable(details: ErrorDetails = {}, cause?: unknown): DomainException {
    return new DomainException(
      MessageErrorCode.MESSAGE_DEPENDENCY_UNAVAILABLE,
      'Required dependency is unavailable',
      details,
      cause,
    );
  }

  static internalError(cause?: unknown): DomainException {
    return new DomainException(
      MessageErrorCode.MESSAGE_INTERNAL_ERROR,
      'An unexpected internal error occurred',
      {},
      cause,
    );
  }
}
