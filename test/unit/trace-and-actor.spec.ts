import { extractOrCreateTraceContext } from '../../src/common/observability/trace-context';
import { parseActorFromHeaders } from '../../src/common/security/actor-context';

describe('W3C TraceContext & Gateway ActorContext', () => {
  it('preserves valid incoming traceparent traceId and X-Request-ID', () => {
    const ctx = extractOrCreateTraceContext({
      'x-request-id': 'req-custom-1',
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      tracestate: 'taca=1',
    });

    expect(ctx.requestId).toBe('req-custom-1');
    expect(ctx.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(ctx.spanId).toHaveLength(16);
    expect(ctx.spanId).not.toBe('00f067aa0ba902b7');
    expect(ctx.traceparent).toMatch(/^00-4bf92f3577b34da6a3ce929d0e0e4736-[0-9a-f]{16}-01$/);
    expect(ctx.tracestate).toBe('taca=1');
  });

  it('generates fresh valid traceId when traceparent is missing or invalid', () => {
    const ctx = extractOrCreateTraceContext({ traceparent: 'invalid-header' });
    expect(ctx.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(ctx.requestId).toBeTruthy();
  });

  it('parses Gateway-injected X-User-* headers accurately', () => {
    const actor = parseActorFromHeaders({
      'x-user-id': 'usr-01',
      'x-user-roles': 'SELLER, SELLER_STAFF',
      'x-user-permissions': 'CHAT_READ, CHAT_WRITE',
      'x-user-shop-scope': 'shop-99',
    });

    expect(actor).toEqual({
      userId: 'usr-01',
      roles: ['SELLER', 'SELLER_STAFF'],
      permissions: ['CHAT_READ', 'CHAT_WRITE'],
      shopScope: ['shop-99'],
    });
    expect(parseActorFromHeaders({})).toBeNull();
  });
});
