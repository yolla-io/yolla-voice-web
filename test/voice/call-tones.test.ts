import { describe, expect, it } from 'vitest';
import { CallTone, defaultCallTones, ringbackSpec } from '../../src/voice/call-tones';
import { makeCallTones, noCallTones } from './support/tones';

describe('CallTones', () => {
  it('automatic region follows the country code', () => {
    const t = defaultCallTones;
    expect(ringbackSpec(t, '12129418900')).toBe(CallTone.ringbackNorthAmerica);
    expect(ringbackSpec(t, '442071234567')).toBe(CallTone.ringbackUK);
    expect(ringbackSpec(t, '4915112345678')).toBe(CallTone.ringbackEurope);
    expect(ringbackSpec(t, '+12129418900')).toBe(CallTone.ringbackNorthAmerica);
    expect(ringbackSpec(t, '+442071234567')).toBe(CallTone.ringbackUK);
    expect(ringbackSpec(t, '1001')).toBe(CallTone.ringbackEurope);
    expect(ringbackSpec(t, 'l12129418900')).toBe(CallTone.ringbackEurope);
  });

  it('explicit region and off', () => {
    const t = makeCallTones({ ringback: 'uk' });
    expect(ringbackSpec(t, '12129418900')).toBe(CallTone.ringbackUK);
    expect(ringbackSpec(makeCallTones({ ringback: 'europe' }), '12129418900')).toBe(CallTone.ringbackEurope);
    expect(ringbackSpec(makeCallTones({ ringback: 'northAmerica' }), '4915112345678')).toBe(CallTone.ringbackNorthAmerica);
    expect(ringbackSpec(noCallTones, '12129418900')).toBeNull();
    expect(noCallTones.busy).toBeNull();
    expect(noCallTones.ended).toBeNull();
    expect(noCallTones.reorder).toBeNull();
    expect(noCallTones.noAnswer).toBeNull();
    expect(noCallTones.reconnecting).toBeNull();
    expect(defaultCallTones.noAnswer).toBe(CallTone.noAnswer);
    expect(defaultCallTones.reconnecting).toBe(CallTone.reconnecting);
    expect(defaultCallTones.earlyMediaSilence).toBe(1500);
    expect(defaultCallTones.earlyMediaPollInterval).toBe(500);
  });

  it('keeps the numeric limits of the automatic region (7 to 15 digits)', () => {
    expect(ringbackSpec(defaultCallTones, '1234567')).toBe(CallTone.ringbackNorthAmerica);
    expect(ringbackSpec(defaultCallTones, '123456')).toBe(CallTone.ringbackEurope);
    expect(ringbackSpec(defaultCallTones, '1234567890123456')).toBe(CallTone.ringbackEurope);
  });
});
