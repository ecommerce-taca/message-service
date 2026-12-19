import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../../src/common/errors/domain.exception';
import { ERROR_HTTP_STATUS_MAP, MessageErrorCode } from '../../src/common/errors/error-codes';

describe('DomainException & ErrorCodes (Spec §4 / §7)', () => {
  it('defines all 14 spec error codes with exact HTTP statuses', () => {
    const codes = Object.values(MessageErrorCode);
    expect(codes).toHaveLength(14);
    expect(ERROR_HTTP_STATUS_MAP[MessageErrorCode.MESSAGE_INVALID_INPUT]).toBe(HttpStatus.BAD_REQUEST);
    expect(ERROR_HTTP_STATUS_MAP[MessageErrorCode.MESSAGE_UNAUTHENTICATED]).toBe(HttpStatus.UNAUTHORIZED);
    expect(ERROR_HTTP_STATUS_MAP[MessageErrorCode.MESSAGE_FORBIDDEN]).toBe(HttpStatus.FORBIDDEN);
    expect(ERROR_HTTP_STATUS_MAP[MessageErrorCode.CONVERSATION_NOT_FOUND]).toBe(HttpStatus.NOT_FOUND);
    expect(ERROR_HTTP_STATUS_MAP[MessageErrorCode.CONVERSATION_CLOSED]).toBe(HttpStatus.CONFLICT);
    expect(ERROR_HTTP_STATUS_MAP[MessageErrorCode.MESSAGE_NOT_FOUND]).toBe(HttpStatus.NOT_FOUND);
    expect(ERROR_HTTP_STATUS_MAP[MessageErrorCode.MESSAGE_EDIT_EXPIRED]).toBe(HttpStatus.CONFLICT);
    expect(ERROR_HTTP_STATUS_MAP[MessageErrorCode.MESSAGE_IDEMPOTENCY_CONFLICT]).toBe(HttpStatus.CONFLICT);
    expect(ERROR_HTTP_STATUS_MAP[MessageErrorCode.MESSAGE_VERSION_CONFLICT]).toBe(HttpStatus.CONFLICT);
    expect(ERROR_HTTP_STATUS_MAP[MessageErrorCode.MESSAGE_ATTACHMENT_INVALID]).toBe(HttpStatus.BAD_REQUEST);
    expect(ERROR_HTTP_STATUS_MAP[MessageErrorCode.MESSAGE_ATTACHMENT_LIMIT_EXCEEDED]).toBe(HttpStatus.CONFLICT);
    expect(ERROR_HTTP_STATUS_MAP[MessageErrorCode.MESSAGE_RATE_LIMITED]).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(ERROR_HTTP_STATUS_MAP[MessageErrorCode.MESSAGE_DEPENDENCY_UNAVAILABLE]).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(ERROR_HTTP_STATUS_MAP[MessageErrorCode.MESSAGE_INTERNAL_ERROR]).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
  });

  it('creates typed domain exceptions with accurate details', () => {
    const versionErr = DomainException.versionConflict(2, 3);
    expect(versionErr.code).toBe(MessageErrorCode.MESSAGE_VERSION_CONFLICT);
    expect(versionErr.httpStatus).toBe(409);
    expect(versionErr.details).toEqual({ expected_version: 2, actual_version: 3 });

    const limitErr = DomainException.attachmentLimitExceeded(6);
    expect(limitErr.code).toBe(MessageErrorCode.MESSAGE_ATTACHMENT_LIMIT_EXCEEDED);
    expect(limitErr.details).toEqual({ max_attachments: 6 });

    const editErr = DomainException.editExpired(15);
    expect(editErr.code).toBe(MessageErrorCode.MESSAGE_EDIT_EXPIRED);
    expect(editErr.details).toEqual({ edit_window_minutes: 15 });
  });
});
