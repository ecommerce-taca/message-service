import { randomBytes, randomUUID } from 'crypto';

export interface TraceContext {
  requestId: string;
  traceId: string;
  spanId: string;
  traceparent: string;
  tracestate?: string;
}

const TRACEPARENT_REGEX = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i;
const ZERO_TRACE_ID = '00000000000000000000000000000000';
const ZERO_SPAN_ID = '0000000000000000';

export function extractOrCreateTraceContext(
  headers: Record<string, string | string[] | undefined>,
): TraceContext {
  const getHeader = (name: string): string | undefined => {
    const raw = headers[name] ?? headers[name.toLowerCase()];
    if (Array.isArray(raw)) return raw[0]?.trim();
    return raw?.trim();
  };

  const incomingRequestId = getHeader('x-request-id');
  const requestId = incomingRequestId && incomingRequestId.length <= 128 ? incomingRequestId : randomUUID();

  const incomingTraceparent = getHeader('traceparent');
  const match = incomingTraceparent ? TRACEPARENT_REGEX.exec(incomingTraceparent) : null;

  let traceId: string;
  let flags = '01';
  if (match && match[2] !== ZERO_TRACE_ID && match[3] !== ZERO_SPAN_ID) {
    traceId = match[2].toLowerCase();
    flags = match[4].toLowerCase();
  } else {
    traceId = randomBytes(16).toString('hex');
  }

  const spanId = randomBytes(8).toString('hex');
  const traceparent = `00-${traceId}-${spanId}-${flags}`;
  const tracestate = getHeader('tracestate');

  return {
    requestId,
    traceId,
    spanId,
    traceparent,
    ...(tracestate ? { tracestate } : {}),
  };
}
