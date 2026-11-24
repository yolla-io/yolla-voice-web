import { describe, expect, it } from 'vitest';
import * as Tones from '../../src/media/tones/tone-spec';
import { isLooping, toneSpec, type ToneSpec } from '../../src/media/tones/tone-spec';
import { ToneSynthesizer } from '../../src/media/tones/tone-synthesizer';

const rms = (a: Float32Array): number => {
  let s = 0;
  for (const v of a) s += v * v;
  return Math.sqrt(s / a.length);
};

function render(spec: ToneSpec, seconds: number, rate = 8000): { frames: Float32Array; synth: ToneSynthesizer } {
  const synth = new ToneSynthesizer(spec, rate);
  const frames = new Float32Array(Math.floor(seconds * rate));
  synth.render(frames);
  return { frames, synth };
}

describe('ToneSynthesizer', () => {
  it('cadenceAlternatesToneAndSilence', () => {
    const spec = toneSpec({ frequencies: [425], cadence: [{ on: 1000, off: 4000 }] });
    const { frames: f, synth } = render(spec, 6);
    expect(rms(f.subarray(0, 8000))).toBeGreaterThan(0.09);
    expect(rms(f.subarray(0, 8000))).toBeLessThan(0.12); // 0.15 * 1/√2 ≈ 0.106
    expect(rms(f.subarray(8000, 40000))).toBe(0);
    expect(rms(f.subarray(40000, 48000))).toBeGreaterThan(0.09); // second cycle
    expect(synth.isFinished).toBe(false);
  });

  it('multiFrequencyMixStaysWithinGain', () => {
    const { frames: f } = render(Tones.ringbackNorthAmerica, 2);
    expect(f.every((v) => Math.abs(v) <= 0.15 + 0.001)).toBe(true);
    expect(rms(f.subarray(0, 16000))).toBeGreaterThan(0.05);
  });

  it('finiteSpecFinishesAndRendersSilenceAfter', () => {
    const { frames: f, synth } = render(Tones.ended, 2); // 0.5 s on, once
    expect(rms(f.subarray(0, 4000))).toBeGreaterThan(0.09);
    expect(rms(f.subarray(4000, 16000))).toBe(0);
    expect(synth.isFinished).toBe(true);
  });

  it('positionCarriesAcrossRenderCalls', () => {
    const synth = new ToneSynthesizer(Tones.ended, 8000);
    const a = new Float32Array(2000);
    const b = new Float32Array(4000);
    synth.render(a);
    synth.render(b);
    expect(rms(b.subarray(0, 2000)) > 0.09 && rms(b.subarray(2000, 4000)) === 0 && synth.isFinished).toBe(true);
  });

  it('presetsMatchTheSpec', () => {
    expect(Tones.ringbackEurope).toEqual({ frequencies: [425], cadence: [{ on: 1000, off: 4000 }], gain: 0.15 });
    expect(Tones.ringbackNorthAmerica).toEqual({ frequencies: [440, 480], cadence: [{ on: 2000, off: 4000 }], gain: 0.15 });
    expect(Tones.ringbackUK.frequencies).toEqual([400, 450]);
    expect(Tones.ringbackUK.cadence).toEqual([
      { on: 400, off: 200 },
      { on: 400, off: 2000 },
    ]);
    expect(Tones.busy).toEqual({ frequencies: [425], cadence: [{ on: 500, off: 500 }], cycles: 3, gain: 0.15 });
    expect(Tones.reorder).toEqual({ frequencies: [425], cadence: [{ on: 250, off: 250 }], cycles: 4, gain: 0.15 });
    expect(Tones.busy.cycles === 3 && Tones.reorder.cycles === 4 && Tones.ended.cycles === 1).toBe(true);
    expect(Tones.ended).toEqual({ frequencies: [425], cadence: [{ on: 500, off: 0 }], cycles: 1, gain: 0.15 });
    expect(Tones.noAnswer).toEqual({ frequencies: [425], cadence: [{ on: 200, off: 200 }], cycles: 2, gain: 0.1 });
    expect(Tones.reconnecting).toEqual({ frequencies: [425], cadence: [{ on: 100, off: 2900 }], gain: 0.1 });
    expect(isLooping(Tones.ringbackEurope) && !isLooping(Tones.busy)).toBe(true);
    expect(isLooping(Tones.reconnecting)).toBe(true);
  });

  it('fadesInAndOutOverFiveMillisecondsWithoutClicks', () => {
    const rate = 8000;
    const ramp = 40; // 5 ms
    const spec = toneSpec({ frequencies: [425], cadence: [{ on: 100, off: 100 }], gain: 0.15, cycles: 2 });
    const { frames: f } = render(spec, 0.4, rate);
    const on = 800;
    // onset starts at zero and the first ramp is bounded by a rising line
    expect(f[0]).toBe(0);
    const peak = (a: number, b: number): number => Math.max(...Array.from(f.subarray(a, b), Math.abs));
    expect(peak(0, 8)).toBeLessThan(peak(ramp, ramp + 8) * 0.5);
    expect(peak(on - 8, on)).toBeLessThan(peak(on - ramp - 8, on - ramp) * 0.5);
    // the middle of the burst is untouched, the second cycle ramps again
    expect(peak(100, 700)).toBeGreaterThan(0.14);
    expect(Math.abs(f[1600] as number)).toBe(0);
    expect(peak(1600, 1608)).toBeLessThan(peak(1600 + ramp, 1600 + ramp + 8) * 0.5);
    // cadence is unchanged: silence exactly during off, tone right after
    expect(f.subarray(800, 1600).every((v) => v === 0)).toBe(true);
  });

  it('shortBurstsFadeOverHalfTheirLength', () => {
    const { frames: f } = render(toneSpec({ frequencies: [425], cadence: [{ on: 4, off: 4 }], cycles: 1 }), 0.008, 8000);
    expect(f.every((v) => Number.isFinite(v))).toBe(true);
    expect(f[0]).toBe(0);
    expect(f[31]).toBeCloseTo(0, 5);
  });
});
