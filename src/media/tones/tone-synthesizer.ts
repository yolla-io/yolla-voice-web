//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import type { ToneSpec } from './tone-spec';

/** Fade-in and fade-out length of every tone burst, in milliseconds. */
const RAMP_MS = 5;

/** Renders a tone spec to PCM samples, frame by frame; pure, so it is testable without audio hardware. */
export class ToneSynthesizer {
  private readonly segments: Array<{ on: number; off: number }>;
  private readonly cycleFrames: number;
  private readonly increments: number[];
  private readonly scale: number;
  private readonly rampFrames: number;
  private readonly phases: number[];
  private positionInCycle = 0;
  private cycle = 0;
  isFinished = false;

  constructor(
    private readonly spec: ToneSpec,
    readonly sampleRate: number,
  ) {
    this.segments = spec.cadence.map((s) => ({ on: frames(s.on, sampleRate), off: frames(s.off, sampleRate) }));
    this.cycleFrames = this.segments.reduce((sum, s) => sum + s.on + s.off, 0);
    this.phases = spec.frequencies.map(() => 0);
    this.increments = spec.frequencies.map((f) => (2 * Math.PI * f) / sampleRate);
    this.rampFrames = frames(RAMP_MS, sampleRate);
    this.scale = spec.gain / Math.max(1, spec.frequencies.length);
    if (this.cycleFrames === 0 || spec.frequencies.length === 0 || spec.cycles === 0) this.isFinished = true;
  }

  /** Fills `buffer` with the next frames; frames after the last cycle are zero. */
  render(buffer: Float32Array): void {
    for (let i = 0; i < buffer.length; i++) {
      if (this.isFinished) {
        buffer[i] = 0;
        continue;
      }
      const on = this.onSegment(this.positionInCycle);
      if (on) {
        let sum = 0;
        for (let k = 0; k < this.phases.length; k++) {
          sum += Math.sin(this.phases[k] as number);
          let p = (this.phases[k] as number) + (this.increments[k] as number);
          if (p >= 2 * Math.PI) p -= 2 * Math.PI;
          this.phases[k] = p;
        }
        buffer[i] = sum * this.scale * this.envelope(on.index, on.length);
      } else {
        buffer[i] = 0;
      }
      this.positionInCycle += 1;
      if (this.positionInCycle >= this.cycleFrames) {
        this.positionInCycle = 0;
        this.cycle += 1;
        this.phases.fill(0);
        if (this.spec.cycles !== undefined && this.cycle >= this.spec.cycles) this.isFinished = true;
      }
    }
  }

  /** The "on" step the position falls into: offset inside it and its length; `undefined` while silent. */
  private onSegment(position: number): { index: number; length: number } | undefined {
    let offset = 0;
    for (const s of this.segments) {
      if (position < offset + s.on) return { index: position - offset, length: s.on };
      offset += s.on + s.off;
      if (position < offset) return undefined;
    }
    return undefined;
  }

  /**
   * Linear fade over `RAMP_MS` at the start and end of every "on" step, so the tone does not click. Only the first and
   * last few milliseconds of a step are scaled; a step shorter than two ramps fades over half its length.
   */
  private envelope(index: number, length: number): number {
    const ramp = Math.min(this.rampFrames, Math.floor(length / 2));
    if (ramp <= 0) return 1;
    return Math.min(1, index / ramp, (length - 1 - index) / ramp);
  }
}

function frames(ms: number, rate: number): number {
  return Math.floor((ms / 1000) * rate);
}
