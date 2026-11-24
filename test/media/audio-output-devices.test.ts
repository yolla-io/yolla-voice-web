import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Tones from '../../src/media/tones/tone-spec';
import { AudioToneGenerator } from '../../src/media/tones/tone-player';
import { HTMLAudioOutput } from '../../src/media/webrtc-media-session';
import { FakeAudioContext } from './support/fake-audio-context';

class FakeAudio {
  static all: FakeAudio[] = [];
  static withSinkId = true;
  static newSinkError: Error | undefined;
  autoplay = false;
  srcObject: unknown = null;
  sinkIds: string[] = [];
  sinkError: Error | undefined = FakeAudio.newSinkError;
  constructor() {
    FakeAudio.all.push(this);
    if (FakeAudio.withSinkId) {
      this.setSinkId = async (id: string) => {
        if (this.sinkError) throw this.sinkError;
        this.sinkIds.push(id);
      };
    }
  }
  setSinkId?: (id: string) => Promise<void>;
  async play(): Promise<void> {}
  pause(): void {}
}

/** `HTMLMediaElement` as the capability probe sees it: `setSinkId` on its prototype or not. */
function stubBrowser(withSinkId: boolean): void {
  FakeAudio.all = [];
  FakeAudio.withSinkId = withSinkId;
  FakeAudio.newSinkError = undefined;
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('HTMLMediaElement', withSinkId ? { prototype: { setSinkId: () => Promise.resolve() } } : { prototype: {} });
}
afterEach(() => vi.unstubAllGlobals());

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('HTMLAudioOutput output device', () => {
  it('supportsSinkId reflects HTMLMediaElement.prototype.setSinkId', () => {
    stubBrowser(true);
    expect(HTMLAudioOutput.supportsSinkId()).toBe(true);
    stubBrowser(false);
    expect(HTMLAudioOutput.supportsSinkId()).toBe(false);
    vi.unstubAllGlobals();
    expect(HTMLAudioOutput.supportsSinkId()).toBe(false); // node: no HTMLMediaElement at all
  });

  it('applies the device to the live element; null is the default sink (empty string)', async () => {
    stubBrowser(true);
    const out = new HTMLAudioOutput();
    out.attach({} as MediaStream);
    await out.setSinkId('spk-1');
    await out.setSinkId(null);
    expect(FakeAudio.all[0]?.sinkIds).toEqual(['spk-1', '']);
  });

  it('a choice made before the first attach is applied when the element is created', async () => {
    stubBrowser(true);
    const out = new HTMLAudioOutput();
    await out.setSinkId('spk-1');
    expect(FakeAudio.all).toHaveLength(0);
    out.attach({} as MediaStream);
    await tick();
    expect(FakeAudio.all[0]?.sinkIds).toEqual(['spk-1']);
  });

  it('the choice survives detach and a later attach (renegotiation, new element)', async () => {
    stubBrowser(true);
    const out = new HTMLAudioOutput();
    out.attach({} as MediaStream);
    await out.setSinkId('spk-1');
    out.detach();
    out.attach({} as MediaStream);
    await tick();
    expect(FakeAudio.all).toHaveLength(2);
    expect(FakeAudio.all[1]?.sinkIds).toEqual(['spk-1']);
  });

  it('an element created while the default is chosen is not touched', async () => {
    stubBrowser(true);
    const out = new HTMLAudioOutput();
    out.attach({} as MediaStream);
    await tick();
    expect(FakeAudio.all[0]?.sinkIds).toEqual([]);
  });

  it('rejects with outputUnsupported where setSinkId does not exist, before and after attach', async () => {
    stubBrowser(false);
    const out = new HTMLAudioOutput();
    await expect(out.setSinkId('spk-1')).rejects.toMatchObject({ kind: 'outputUnsupported' });
    out.attach({} as MediaStream);
    await expect(out.setSinkId('spk-1')).rejects.toMatchObject({ kind: 'outputUnsupported' });
    await expect(out.setSinkId(null)).rejects.toMatchObject({ kind: 'outputUnsupported' });
  });

  it('a refused device rejects with outputUnavailable and is not remembered', async () => {
    stubBrowser(true);
    const out = new HTMLAudioOutput();
    out.attach({} as MediaStream);
    FakeAudio.all[0]!.sinkError = Object.assign(new Error('no such device'), { name: 'NotFoundError' });
    await expect(out.setSinkId('gone')).rejects.toMatchObject({ kind: 'outputUnavailable', message: 'NotFoundError: no such device' });
    out.detach();
    out.attach({} as MediaStream);
    await tick();
    expect(FakeAudio.all[1]?.sinkIds).toEqual([]);
  });

  it('a device that disappeared between calls does not break attach (the choice is re-applied best effort)', async () => {
    stubBrowser(true);
    const out = new HTMLAudioOutput();
    await out.setSinkId('spk-1');
    FakeAudio.newSinkError = new Error('gone');
    expect(() => out.attach({} as MediaStream)).not.toThrow();
    await tick();
    expect(FakeAudio.all[0]?.sinkIds).toEqual([]);
  });
});

describe('AudioToneGenerator output device', () => {
  const play = (g: AudioToneGenerator): void => g.play({ ...Tones.ringbackEurope, gain: 0 });

  it('routes the existing context to the device; null is the default', async () => {
    const ctx = new FakeAudioContext(8000, true);
    const g = new AudioToneGenerator({ audioContextFactory: () => ctx });
    g.unlock();
    await g.setOutputDevice('spk-1');
    await g.setOutputDevice(null);
    expect(ctx.sinkIds).toEqual(['spk-1', '']);
  });

  it('a choice made before the context exists is applied to the context created later', async () => {
    const ctx = new FakeAudioContext(8000, true);
    const g = new AudioToneGenerator({ audioContextFactory: () => ctx });
    await g.setOutputDevice('spk-1');
    expect(ctx.sinkIds).toEqual([]);
    play(g);
    await tick();
    expect(ctx.sinkIds).toEqual(['spk-1']);
  });

  it('is a silent no-op without AudioContext.setSinkId (Firefox, Safari)', async () => {
    const ctx = new FakeAudioContext(8000, false);
    const g = new AudioToneGenerator({ audioContextFactory: () => ctx });
    g.unlock();
    await expect(g.setOutputDevice('spk-1')).resolves.toBeUndefined();
    play(g);
    expect(g.isPlaying).toBe(true);
  });

  it('swallows a refusal; tones keep playing', async () => {
    const ctx = new FakeAudioContext(8000, true);
    ctx.sinkError = new Error('NotAllowedError');
    const g = new AudioToneGenerator({ audioContextFactory: () => ctx });
    g.unlock();
    await expect(g.setOutputDevice('spk-1')).resolves.toBeUndefined();
    play(g);
    expect(g.isPlaying).toBe(true);
  });

  it('a context replaced after the page closed it gets the choice again', async () => {
    const first = new FakeAudioContext(8000, true);
    const second = new FakeAudioContext(8000, true);
    const queue = [first, second];
    const g = new AudioToneGenerator({ audioContextFactory: () => queue.shift()! });
    g.unlock();
    await g.setOutputDevice('spk-1');
    first.state = 'closed';
    play(g);
    await tick();
    expect(second.sinkIds).toEqual(['spk-1']);
  });
});
