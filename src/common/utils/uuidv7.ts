import { randomBytes } from 'crypto';

export interface IdGeneratorPort {
  nextId(): string;
}

export const ID_GENERATOR_PORT = Symbol('ID_GENERATOR_PORT');

const UUID_V7_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

let lastTimestampMs = 0;
let seqCounter = 0;

export function generateUuidV7(nowMs: number = Date.now()): string {
  if (nowMs <= lastTimestampMs) {
    seqCounter = (seqCounter + 1) & 0x0fff;
    if (seqCounter === 0) {
      lastTimestampMs += 1;
    }
  } else {
    lastTimestampMs = nowMs;
    seqCounter = randomBytes(2).readUInt16BE(0) & 0x0fff;
  }

  const ts = BigInt(lastTimestampMs);
  const bytes = randomBytes(16);

  // 48-bit big-endian Unix timestamp in ms
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);

  // Version 7 (0111) + 12-bit monotonic sequence
  bytes[6] = 0x70 | ((seqCounter >> 8) & 0x0f);
  bytes[7] = seqCounter & 0xff;

  // RFC 4122 / 9562 variant (10xx)
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function isValidUuidV7(value: string): boolean {
  return UUID_V7_REGEX.test(value);
}

export class UuidV7Generator implements IdGeneratorPort {
  nextId(): string {
    return generateUuidV7();
  }
}
