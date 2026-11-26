//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

/** One on/off step of a tone cadence, in milliseconds. */
export interface ToneSegment {
  on: number;
  off: number;
}

/** A tone: frequencies mixed together, played with a cadence. */
export interface ToneSpec {
  frequencies: number[];
  cadence: ToneSegment[];
  /** Number of cadence cycles; `undefined` loops until stopped. */
  cycles?: number | undefined;
  /** Peak amplitude, full scale 1.0. Default 0.15. */
  gain: number;
}

export function toneSpec(init: Omit<ToneSpec, 'gain'> & { gain?: number }): ToneSpec {
  return { gain: 0.15, ...init };
}

export const isLooping = (spec: ToneSpec): boolean => spec.cycles === undefined;

/** 425 Hz, 1 s on / 4 s off (ETSI, most of Europe and Russia). */
export const ringbackEurope = toneSpec({ frequencies: [425], cadence: [{ on: 1000, off: 4000 }] });
/** 440 + 480 Hz, 2 s on / 4 s off. */
export const ringbackNorthAmerica = toneSpec({ frequencies: [440, 480], cadence: [{ on: 2000, off: 4000 }] });
/** 400 + 450 Hz, 0.4 on / 0.2 off / 0.4 on / 2.0 off. */
export const ringbackUK = toneSpec({ frequencies: [400, 450], cadence: [{ on: 400, off: 200 }, { on: 400, off: 2000 }] });
/** 425 Hz, 0.5 s on / 0.5 s off, three times. */
export const busy = toneSpec({ frequencies: [425], cadence: [{ on: 500, off: 500 }], cycles: 3 });
/** 425 Hz, 0.25 s on / 0.25 s off, four times (congestion / call failed). */
export const reorder = toneSpec({ frequencies: [425], cadence: [{ on: 250, off: 250 }], cycles: 4 });
/** 425 Hz, 0.5 s once (call ended). */
export const ended = toneSpec({ frequencies: [425], cadence: [{ on: 500, off: 0 }], cycles: 1 });
/** 425 Hz, 0.2 s on / 0.2 s off, twice, soft (callee did not answer). */
export const noAnswer = toneSpec({ frequencies: [425], cadence: [{ on: 200, off: 200 }], cycles: 2, gain: 0.1 });
/** 425 Hz, 0.1 s tick every 3 s, soft (media is being re-established). */
export const reconnecting = toneSpec({ frequencies: [425], cadence: [{ on: 100, off: 2900 }], gain: 0.1 });
