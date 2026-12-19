import { redactSensitiveData, sanitizeUrlForLog } from '../../src/common/observability/pii-redactor';

describe('PII Redactor (LLD §2.2)', () => {
  it('redacts sensitive fields recursively without mutating input', () => {
    const original = {
      event: 'message.created',
      body: 'Secret buyer message',
      user: {
        user_id: 'usr-1',
        email: 'buyer@example.com',
        phone: '0901234567',
      },
      headers: {
        authorization: 'Bearer jwt-token',
      },
      attachment: {
        attachment_id: 'att-1',
        upload_url: 'https://s3.local/bucket/file?X-Amz-Signature=abc123',
      },
    };

    const redacted = redactSensitiveData(original) as Record<string, unknown>;
    expect(redacted.body).toBe('[REDACTED]');
    expect((redacted.user as Record<string, unknown>).email).toBe('[REDACTED]');
    expect((redacted.user as Record<string, unknown>).phone).toBe('[REDACTED]');
    expect((redacted.user as Record<string, unknown>).user_id).toBe('usr-1');
    expect((redacted.headers as Record<string, unknown>).authorization).toBe('[REDACTED]');
    expect((redacted.attachment as Record<string, unknown>).upload_url).toBe('[REDACTED]');
    expect(original.body).toBe('Secret buyer message');
  });

  it('strips access_token from WebSocket/HTTP query URLs', () => {
    expect(sanitizeUrlForLog('/ws/messages?access_token=eyJhbGciOi&foo=bar')).toBe(
      '/ws/messages?access_token=[REDACTED]&foo=bar',
    );
  });

  it('handles circular references safely', () => {
    const obj: Record<string, unknown> = { a: 1 };
    obj.self = obj;
    const res = redactSensitiveData(obj) as Record<string, unknown>;
    expect(res.self).toBe('[CIRCULAR]');
  });
});
