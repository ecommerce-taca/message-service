const SENSITIVE_KEY_PATTERN =
  /^(body|content|message_body|token|access_token|refresh_token|authorization|password|secret|email|phone|address|upload_url|download_url|presigned_url|attachment_url|cookie|set-cookie)$/i;

const REDACTED = '[REDACTED]';

export function sanitizeUrlForLog(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  return rawUrl.replace(/([?&](?:access_token|token|sig|signature|X-Amz-Signature)=)[^&#]*/gi, '$1[REDACTED]');
}

export function redactSensitiveData(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return sanitizeUrlForLog(value);
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (seen.has(value)) {
    return '[CIRCULAR]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = REDACTED;
    } else {
      out[key] = redactSensitiveData(val, seen);
    }
  }
  return out;
}
