import { DomainException } from '../../common/errors/domain.exception';
import { resolveMediaPublicBaseUrl } from '../../config/app-config';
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

export function buildPublicAttachmentUrl(objectKey: string, publicBaseUrl?: string): string {
  const base = (publicBaseUrl ?? resolveMediaPublicBaseUrl()).replace(/\/+$/, '');
  const cleanKey = objectKey.replace(/^\/+/, '');
  return `${base}/${cleanKey}`;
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

function startsWithBytes(buf: Buffer, sig: number[]): boolean {
  if (buf.length < sig.length) {
    return false;
  }
  for (let i = 0; i < sig.length; i += 1) {
    if (buf[i] !== sig[i]) {
      return false;
    }
  }
  return true;
}

function isExecutableBinary(buf: Buffer): string | null {
  if (startsWithBytes(buf, [0x4d, 0x5a])) return 'PE/EXE';
  if (startsWithBytes(buf, [0x7f, 0x45, 0x4c, 0x46])) return 'ELF';
  if (
    startsWithBytes(buf, [0xfe, 0xed, 0xfa, 0xce]) ||
    startsWithBytes(buf, [0xfe, 0xed, 0xfa, 0xcf]) ||
    startsWithBytes(buf, [0xce, 0xfa, 0xed, 0xfe]) ||
    startsWithBytes(buf, [0xcf, 0xfa, 0xed, 0xfe]) ||
    startsWithBytes(buf, [0xca, 0xfe, 0xba, 0xbe])
  ) {
    return 'Mach-O';
  }
  return null;
}

export function verifyMagicBytes(
  expectedContentType: string,
  headerBytes: Buffer | null,
): { ok: true } | { ok: false; reason: string; details: Record<string, unknown> } {
  if (!headerBytes || headerBytes.length === 0) {
    return {
      ok: false,
      reason: 'Uploaded file is empty or unreadable for magic-bytes verification',
      details: { expected_content_type: expectedContentType },
    };
  }

  const execType = isExecutableBinary(headerBytes);
  if (execType) {
    return {
      ok: false,
      reason: `Executable binary (${execType}) disguised as ${expectedContentType} is forbidden`,
      details: {
        expected_content_type: expectedContentType,
        detected_signature: execType,
      },
    };
  }

  const mime = expectedContentType.trim().toLowerCase();
  switch (mime) {
    case 'image/png':
      if (!startsWithBytes(headerBytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
        return {
          ok: false,
          reason: 'File magic bytes do not match image/png',
          details: { expected_content_type: mime },
        };
      }
      return { ok: true };

    case 'image/jpeg':
      if (!startsWithBytes(headerBytes, [0xff, 0xd8, 0xff])) {
        return {
          ok: false,
          reason: 'File magic bytes do not match image/jpeg',
          details: { expected_content_type: mime },
        };
      }
      return { ok: true };

    case 'image/gif':
      if (
        !startsWithBytes(headerBytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) &&
        !startsWithBytes(headerBytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
      ) {
        return {
          ok: false,
          reason: 'File magic bytes do not match image/gif',
          details: { expected_content_type: mime },
        };
      }
      return { ok: true };

    case 'image/webp': {
      const isRiff = startsWithBytes(headerBytes, [0x52, 0x49, 0x46, 0x46]);
      const isWebp =
        headerBytes.length >= 12 &&
        headerBytes[8] === 0x57 &&
        headerBytes[9] === 0x45 &&
        headerBytes[10] === 0x42 &&
        headerBytes[11] === 0x50;
      if (!isRiff || !isWebp) {
        return {
          ok: false,
          reason: 'File magic bytes do not match image/webp',
          details: { expected_content_type: mime },
        };
      }
      return { ok: true };
    }

    case 'application/pdf':
      if (!startsWithBytes(headerBytes, [0x25, 0x50, 0x44, 0x46])) {
        return {
          ok: false,
          reason: 'File magic bytes do not match application/pdf',
          details: { expected_content_type: mime },
        };
      }
      return { ok: true };

    case 'text/plain':
      if (headerBytes.includes(0x00)) {
        return {
          ok: false,
          reason: 'Binary content detected for text/plain attachment',
          details: { expected_content_type: mime },
        };
      }
      return { ok: true };

    default:
      return {
        ok: false,
        reason: 'Unsupported attachment content_type for magic-bytes check',
        details: { expected_content_type: mime },
      };
  }
}
