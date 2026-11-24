import type { RandomSource } from '../../../src/sip/random';

/** Deterministic tokens `tok1`, `tok2`, … and the lower bound of every range. */
export class FixedRandom implements RandomSource {
  private counter = 0;
  token(): string {
    this.counter += 1;
    return `tok${this.counter}`;
  }
  uuid(): string {
    return '00000000-0000-0000-0000-000000000001';
  }
  double(min: number): number {
    return min;
  }
}
