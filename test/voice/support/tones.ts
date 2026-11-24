import { type CallTonesConfig, defaultCallTones } from '../../../src/voice/call-tones';

/** Every tone off. */
export const noCallTones: CallTonesConfig = {
  ...defaultCallTones,
  ringback: null,
  busy: null,
  reorder: null,
  ended: null,
  noAnswer: null,
  reconnecting: null,
};

export const makeCallTones = (overrides: Partial<CallTonesConfig> = {}): CallTonesConfig => ({ ...defaultCallTones, ...overrides });
