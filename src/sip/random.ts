import { randomUUID } from '../common/uuid';
/** Randomness of the SIP layer; injectable so tests get deterministic branches, tags and nonces. */
export interface RandomSource {
  /** Alphanumeric token of `length` characters. */
  token(length: number): string;
  uuid(): string;
  /** Uniform value in `[min, max]`. */
  double(min: number, max: number): number;
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export class SystemRandom implements RandomSource {
  token(length: number): string {
    const bytes = new Uint8Array(length);
    globalThis.crypto.getRandomValues(bytes);
    let out = '';
    for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
    return out;
  }
  uuid(): string {
    return randomUUID();
  }
  double(min: number, max: number): number {
    const bytes = new Uint32Array(1);
    globalThis.crypto.getRandomValues(bytes);
    return min + ((bytes[0] ?? 0) / 0xffffffff) * (max - min);
  }
}
