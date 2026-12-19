import { DomainException } from '../../common/errors/domain.exception';
import { AttachmentStatus } from '../../database/domain/enums';
import { ObjectHeadResult } from './attachment.types';

export const ALLOWED_ATTACHMENT_MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
};

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

export interface ValidatedUploadRequest {
  contentType: string;
  extension: string;
  sizeBytes: number;
  sha256: string;
}

export function validateUploadUrlRequest(params: {
  contentType: string;
  sizeBytes: number;
  sha256: string;
  maxSizeBytes: number;
}): ValidatedUploadRequest {
  const normalizedMime = params.contentType.trim().toLowerCase();
  const ext = ALLOWED_ATTACHMENT_MIME_EXT[normalizedMime];
  if (!ext) {
    throw DomainException.attachmentInvalid('Unsupported attachment content_type', {
      content_type: normalizedMime,
      allowed_types: Object.keys(ALLOWED_ATTACHMENT_MIME_EXT),
    });
  }

  if (
    !Number.isInteger(params.sizeBytes) ||
    params.sizeBytes < 1 ||
    params.sizeBytes > params.maxSizeBytes
  ) {
    throw DomainException.attachmentInvalid(
      `Attachment size_bytes must be between 1 and ${params.maxSizeBytes} bytes`,
      { size_bytes: params.sizeBytes, max_size_bytes: params.maxSizeBytes },
    );
  }

  const normalizedSha = params.sha256.trim().toLowerCase();
  if (!SHA256_HEX_REGEX.test(normalizedSha)) {
    throw DomainException.attachmentInvalid('sha256 must be a valid 64-character hex digest', {
      field: 'sha256',
    });
  }

  return {
    contentType: normalizedMime,
    extension: ext,
    sizeBytes: params.sizeBytes,
    sha256: normalizedSha,
  };
}

export function buildAttachmentObjectKey(
  conversationId: string,
  attachmentId: string,
  extension: string,
): string {
  return `conversations/${conversationId}/${attachmentId}${extension}`;
}

export function buildPublicAttachmentUrl(objectKey: string): string {
  return `https://cdn.taca.vn/${objectKey}`;
}

export function verifyCompletedAttachmentMatch(params: {
  expectedObjectKey: string;
  providedObjectKey: string;
  expectedSha256: string;
  providedSha256: string;
  expectedSizeBytes: number;
  expectedContentType: string;
  head: ObjectHeadResult | null;
}): { ok: true } | { ok: false; reason: string; details: Record<string, unknown> } {
  if (params.expectedObjectKey !== params.providedObjectKey.trim()) {
    return {
      ok: false,
      reason: 'object_key does not match attachment record',
      details: { field: 'object_key' },
    };
  }

  if (params.expectedSha256.toLowerCase() !== params.providedSha256.trim().toLowerCase()) {
    return {
      ok: false,
      reason: 'sha256 checksum mismatch',
      details: { field: 'sha256' },
    };
  }

  if (!params.head) {
    return {
      ok: false,
      reason: 'Uploaded object not found in storage',
      details: { object_key: params.expectedObjectKey },
    };
  }

  if (params.head.contentLength !== params.expectedSizeBytes) {
    return {
      ok: false,
      reason: 'Uploaded object size does not match declared size_bytes',
      details: {
        expected_size: params.expectedSizeBytes,
        actual_size: params.head.contentLength,
      },
    };
  }

  if (
    params.head.contentType &&
    params.head.contentType.split(';')[0].trim().toLowerCase() !==
      params.expectedContentType.toLowerCase()
  ) {
    return {
      ok: false,
      reason: 'Uploaded object content_type mismatch',
      details: {
        expected_content_type: params.expectedContentType,
        actual_content_type: params.head.contentType,
      },
    };
  }

  return { ok: true };
}

export function assertAttachmentCompletable(status: AttachmentStatus): void {
  if (status === AttachmentStatus.REJECTED || status === AttachmentStatus.DELETED) {
    throw DomainException.attachmentInvalid(
      `Attachment in status ${status} cannot be completed; please request a new upload URL`,
      { status },
    );
  }
}
