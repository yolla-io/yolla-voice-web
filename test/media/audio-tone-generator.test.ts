import { describe, expect, it } from 'vitest';
import * as Tones from '../../src/media/tones/tone-spec';
import { toneSpec, type ToneSpec } from '../../src/media/tones/tone-spec';
import { AudioToneGenerator } from '../../src/media/tones/tone-player';
import { FakeAudioContext } from './support/fake-audio-context';

const silent = (spec: ToneSpec): ToneSpec => ({ ...spec, gain: 0 });

function make(isAudioActive = true): { g: AudioToneGenerator; ctx: FakeAudioContext } {
  const ctx = new FakeAudioContext(8000);
  return { g: new AudioToneGenerator({ audioContextFactory: () => ctx, isAudioActive }), ctx };
}

describe('AudioToneGenerator', () => {
  it('playStartsAndStopStops', () => {
    const { g, ctx } = make();
    g.play(silent(Tones.ringbackEurope));
    expect(g.isPlaying).toBe(true);
    expect(g.currentSpec).toEqual(silent(Tones.ringbackEurope));
    g.stop();
    expect(g.isPlaying).toBe(false);
    expect(g.currentSpec).toBeUndefined();
    expect(ctx.lastSource.stopped).toBe(1);
  });

  it('a looping tone loops a one-cycle buffer', () => {
    const { g, ctx } = make();
    g.play(Tones.ringbackEurope);
    const s = ctx.lastSource;
    expect(s.loop).toBe(true);
    expect(s.started).toBe(1);
    expect(s.connectedTo).toEqual([ctx.destination]);
    expect(ctx.buffers).toHaveLength(1);
    expect(ctx.buffers[0]?.length).toBe(5 * 8000); // 1 s on + 4 s off
    expect(ctx.buffers[0]?.channels).toBe(1);
    expect(ctx.buffers[0]?.sampleRate).toBe(8000);
    expect(ctx.resumeCalls).toBe(1);
    // audible part carries the tone, the rest is silence
    const d = ctx.buffers[0]?.data as Float32Array;
    expect(d.subarray(0, 8000).some((v) => v !== 0)).toBe(true);
    expect(d.subarray(8000).every((v) => v === 0)).toBe(true);
  });

  it('finiteSpecStopsByItself', () => {
    const { g, ctx } = make();
    g.play(silent(toneSpec({ frequencies: [425], cadence: [{ on: 50, off: 0 }], cycles: 1 })));
    const s = ctx.lastSource;
    expect(s.loop).toBe(false);
    expect(g.isPlaying).toBe(true);
    s.finish();
    expect(g.isPlaying).toBe(false);
    expect(s.disconnected).toBe(1);
  });

  it('a finite tone renders all its cycles into one buffer', () => {
    const { g, ctx } = make();
    g.play(Tones.busy);
    expect(ctx.buffers[0]?.length).toBe(3 * 8000);
    expect(ctx.lastSource.loop).toBe(false);
  });

  it('playReplacesCurrentSpec', () => {
    const { g, ctx } = make();
    g.play(silent(Tones.ringbackEurope));
    const first = ctx.lastSource;
    g.play(silent(Tones.busy));
    expect(g.currentSpec).toEqual(silent(Tones.busy));
    expect(g.isPlaying).toBe(true);
    expect(first.stopped).toBe(1);
    expect(ctx.sources).toHaveLength(2);
    // the replaced source ending late must not clear the new one
    first.finish();
    expect(g.isPlaying).toBe(true);
    g.stop();
  });

  it('pendingSpecStartsOnActivation', () => {
    const { g, ctx } = make(false);
    g.play(silent(Tones.ringbackEurope));
    expect(g.isPlaying).toBe(false);
    expect(g.currentSpec).toEqual(silent(Tones.ringbackEurope));
    expect(ctx.sources).toHaveLength(0);
    g.audioDidActivate();
    expect(g.isPlaying).toBe(true);
    g.audioDidDeactivate();
    expect(g.isPlaying).toBe(false);
    expect(g.currentSpec).toEqual(silent(Tones.ringbackEurope)); // kept for the next activation
    expect(ctx.lastSource.stopped).toBe(1);
    g.stop();
    expect(g.currentSpec).toBeUndefined();
  });

  it('activation then play ends up playing too, with one context', () => {
    const { g, ctx } = make(false);
    g.audioDidActivate();
    g.play(silent(Tones.ringbackEurope));
    expect(g.isPlaying).toBe(true);
    expect(ctx.sources).toHaveLength(1);
    g.stop();
    expect(g.isPlaying).toBe(false);
  });

  it('a failing context factory never throws', () => {
    const g = new AudioToneGenerator({
      audioContextFactory: () => {
        throw new Error('no audio');
      },
    });
    expect(() => g.play(Tones.ringbackEurope)).not.toThrow();
    expect(g.isPlaying).toBe(false);
    expect(g.currentSpec).toEqual(Tones.ringbackEurope);
    expect(() => g.audioDidActivate()).not.toThrow();
    expect(() => g.stop()).not.toThrow();
  });

  it('dispose closes the context and the generator can be reused', async () => {
    const { g, ctx } = make();
    g.play(Tones.ringbackEurope);
    await g.dispose();
    expect(ctx.closeCalls).toBe(1);
    expect(g.isPlaying).toBe(false);
  });

  it('unlock creates the context and resumes it, repeatedly and without a tone', () => {
    const { g, ctx } = make(false);
    g.unlock();
    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.state).toBe('running');
    g.unlock(); // already running: nothing more to do, same context
    expect(ctx.resumeCalls).toBe(1);
    expect(g.isPlaying).toBe(false);
    g.play(silent(Tones.ringbackEurope)); // audio inactive here, but the unlocked context is reused when it starts
    g.audioDidActivate();
    expect(ctx.sources).toHaveLength(1);
  });

  it('unlock never throws (no Web Audio, resume rejecting)', async () => {
    const none = new AudioToneGenerator({ audioContextFactory: () => { throw new Error('no audio'); } });
    expect(() => none.unlock()).not.toThrow();
    const { g, ctx } = make();
    ctx.resumeFails = true;
    expect(() => g.unlock()).not.toThrow();
    await new Promise((r) => setImmediate(r));
  });

  it.each(['suspended', 'interrupted'] as const)('retries resume of a %s context on activation and on play', (state) => {
    const { g, ctx } = make(false);
    g.play(silent(Tones.ringbackEurope));
    ctx.state = state;
    g.audioDidActivate();
    expect(ctx.resumeCalls).toBe(1);
    ctx.state = state; // interrupted again (phone call, Siri)
    g.audioDidActivate();
    expect(ctx.resumeCalls).toBe(2);
    ctx.state = state;
    g.play(silent(Tones.busy));
    expect(ctx.resumeCalls).toBe(3);
  });

  it('does not resume a running context', () => {
    const { g, ctx } = make();
    g.play(silent(Tones.ringbackEurope));
    expect(ctx.resumeCalls).toBe(1);
    g.play(silent(Tones.busy));
    expect(ctx.resumeCalls).toBe(1);
  });

  it('replaces a closed context with a new one', () => {
    const contexts: FakeAudioContext[] = [];
    const g = new AudioToneGenerator({ audioContextFactory: () => { const c = new FakeAudioContext(8000); contexts.push(c); return c; } });
    g.play(silent(Tones.ringbackEurope));
    contexts[0]!.state = 'closed';
    g.play(silent(Tones.busy));
    expect(contexts).toHaveLength(2);
    expect(contexts[1]?.sources).toHaveLength(1);
  });

  it('the whole play body is guarded: any Web Audio failure is swallowed', () => {
    for (const fail of ['createBuffer', 'createBufferSource', 'start', 'resume'] as const) {
      const ctx = new FakeAudioContext(8000);
      if (fail === 'createBuffer') ctx.createBuffer = () => { throw new Error('boom'); };
      if (fail === 'createBufferSource') ctx.createBufferSource = () => { throw new Error('boom'); };
      if (fail === 'resume') ctx.resume = () => { throw new Error('sync boom'); };
      if (fail === 'start') {
        const create = ctx.createBufferSource.bind(ctx);
        ctx.createBufferSource = () => { const s = create(); s.start = () => { throw new Error('boom'); }; return s; };
      }
      const g = new AudioToneGenerator({ audioContextFactory: () => ctx });
      expect(() => g.play(silent(Tones.ringbackEurope))).not.toThrow();
      expect(() => g.audioDidActivate()).not.toThrow();
      if (fail !== 'resume') expect(g.isPlaying).toBe(false);
      expect(() => g.stop()).not.toThrow();
    }
  });

  it('dispose never throws when close rejects, and the generator can be reused', async () => {
    const { g, ctx } = make();
    ctx.close = async () => { throw new Error('already closed'); };
    g.play(silent(Tones.ringbackEurope));
    await expect(g.dispose()).resolves.toBeUndefined();
    expect(() => g.play(silent(Tones.busy))).not.toThrow();
  });
});
