//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { ToneSynthesizer } from './tone-synthesizer';
import { type ToneSpec, isLooping } from './tone-spec';

/** Used when a context reports no sample rate (a faked or suspended one); 48 kHz is what browsers pick for audio output. */
const FALLBACK_SAMPLE_RATE = 48_000;

/** Plays call-progress tones through the page's audio output. */
export interface TonePlayer {
  play(spec: ToneSpec): void;
  stop(): void;
  /** The call's audio is active: a tone waiting for it starts. */
  audioDidActivate(): void;
  /** The call's audio is not active: playback stops, the tone is remembered. */
  audioDidDeactivate(): void;
  /**
   * Creates and resumes the audio context. Call it from a user gesture (the click that starts the call): iOS Safari
   * and Chrome keep a context created later, from a SIP event, suspended and the ringback silent. Safe to repeat.
   */
  unlock?(): void;
  /**
   * Routes the tones to an output device (`null` = default). Best effort: `AudioContext.setSinkId` exists in Chrome and
   * Edge only; elsewhere (or on failure) this does nothing and never throws.
   */
  setOutputDevice?(deviceId: string | null): Promise<void>;
  /** Releases the audio context; the player can be used again afterwards. */
  dispose?(): Promise<void> | void;
}

/** The slice of `AudioContext` the generator uses. */
export interface AudioContextLike {
  readonly sampleRate: number;
  readonly destination: unknown;
  createBuffer(channels: number, length: number, sampleRate: number): {
    copyToChannel(source: Float32Array, channel: number): void;
  };
  createBufferSource(): {
    buffer: unknown;
    loop: boolean;
    onended: ((event: Event) => void) | null;
    connect(destination: unknown): void;
    disconnect(): void;
    start(): void;
    stop(): void;
  };
  /** `suspended` before a gesture, `interrupted` (iOS) during a phone call or Siri, `closed` after `close()`. */
  readonly state?: string;
  resume(): Promise<void>;
  close(): Promise<void>;
  /** Chrome 110+; `''` is the default device. */
  setSinkId?(sinkId: string): Promise<void>;
}

export interface AudioToneGeneratorOptions {
  audioContextFactory?: () => AudioContextLike;
  /** `true` (default): tones may sound at once. `false`: they wait for `audioDidActivate()`. */
  isAudioActive?: boolean;
}

/**
 * Synthesizes tones on a Web Audio context. A looping tone renders one cadence cycle into a buffer and loops it; a
 * finite tone renders all its cycles and plays them once.
 */
export class AudioToneGenerator implements TonePlayer {
  private spec: ToneSpec | undefined;
  private audioActive: boolean;
  private context: AudioContextLike | undefined;
  private source: ReturnType<AudioContextLike['createBufferSource']> | undefined;
  private generation = 0;
  /** The chosen output device (`''` = default); applied to every context created later. */
  private sinkId = '';
  private readonly makeContext: () => AudioContextLike;

  constructor(options: AudioToneGeneratorOptions = {}) {
    this.audioActive = options.isAudioActive ?? true;
    this.makeContext =
      options.audioContextFactory ??
      (() => {
        const Ctor = (globalThis as { AudioContext?: new () => AudioContextLike }).AudioContext;
        if (!Ctor) throw new Error('Web Audio is not available');
        return new Ctor();
      });
  }

  get isPlaying(): boolean {
    return this.source !== undefined;
  }
  get currentSpec(): ToneSpec | undefined {
    return this.spec;
  }

  /** See `TonePlayer.unlock`. */
  unlock(): void {
    try {
      const context = this.ensureContext();
      if (context) this.resumeContext(context);
    } catch {
      /* tones are a courtesy, never a failure */
    }
  }

  play(spec: ToneSpec): void {
    this.spec = spec;
    this.generation += 1;
    this.startIfPossible();
  }

  stop(): void {
    this.spec = undefined;
    this.generation += 1;
    this.stopSource();
  }

  audioDidActivate(): void {
    this.audioActive = true;
    this.startIfPossible();
  }

  audioDidDeactivate(): void {
    this.audioActive = false;
    this.stopSource();
  }

  /** See `TonePlayer.setOutputDevice`. */
  async setOutputDevice(deviceId: string | null): Promise<void> {
    this.sinkId = deviceId ?? '';
    const context = this.context;
    if (context && context.state !== 'closed') await this.applySink(context);
  }

  private async applySink(context: AudioContextLike): Promise<void> {
    if (typeof context.setSinkId !== 'function') return;
    try {
      await context.setSinkId(this.sinkId);
    } catch {
      /* the device is gone or refused: tones stay on the previous output */
    }
  }

  /** Releases the audio context (voice calls this on client disposal); a new context is created on demand if reused. */
  async dispose(): Promise<void> {
    this.stop();
    const context = this.context;
    this.context = undefined;
    try {
      await context?.close();
    } catch {
      /* already closed */
    }
  }

  /** The context, created on demand; a closed one (by the page or the OS) is replaced. `undefined` without Web Audio. */
  private ensureContext(): AudioContextLike | undefined {
    if (this.context?.state === 'closed') this.context = undefined;
    try {
      if (!this.context) {
        this.context = this.makeContext();
        if (this.sinkId !== '') void this.applySink(this.context);
      }
      return this.context;
    } catch {
      return undefined;
    }
  }

  /** Resumes a `suspended` or `interrupted` context; the attempt is repeated on every play/activation. */
  private resumeContext(context: AudioContextLike): void {
    if (context.state === 'running') return;
    try {
      void context.resume().catch(() => {});
    } catch {
      /* ignored */
    }
  }

  private startIfPossible(): void {
    // The whole body is guarded: a tone must never break a call (Web Audio absent, buffer allocation, start() ...).
    try {
      this.stopSource();
      const spec = this.spec;
      if (!spec || !this.audioActive) return;
      const context = this.ensureContext();
      if (!context) return;
      const rate = context.sampleRate > 0 ? context.sampleRate : FALLBACK_SAMPLE_RATE;
      const looping = isLooping(spec);
      const synthesizer = new ToneSynthesizer(looping ? { ...spec, cycles: 1 } : spec, rate);
      const cycleSeconds = spec.cadence.reduce((sum, s) => sum + s.on + s.off, 0) / 1000;
      const seconds = cycleSeconds * (looping ? 1 : (spec.cycles ?? 1));
      const length = Math.floor(seconds * rate);
      if (length <= 0 || spec.frequencies.length === 0) return;
      const samples = new Float32Array(length);
      synthesizer.render(samples);
      const buffer = context.createBuffer(1, length, rate);
      buffer.copyToChannel(samples, 0);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = looping;
      source.connect(context.destination);
      const generation = this.generation;
      source.onended = () => {
        if (this.generation === generation && this.source === source) {
          this.source = undefined;
          source.disconnect();
        }
      };
      this.source = source;
      this.resumeContext(context);
      source.start();
    } catch {
      this.source = undefined;
    }
  }

  private stopSource(): void {
    const source = this.source;
    this.source = undefined;
    if (!source) return;
    source.onended = null;
    try {
      source.stop();
    } catch {
      /* already stopped */
    }
    source.disconnect();
  }
}
