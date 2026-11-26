//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import * as tones from '../media/tones/tone-spec';
import type { ToneSpec } from '../media';

export type RingbackRegion = 'automatic' | 'europe' | 'northAmerica' | 'uk';

/** A call-progress tone: `frequencies` in Hz, `cadence` in milliseconds, `cycles` undefined to loop, `gain` 0…1. */
export type CallTone = ToneSpec;

export const CallTone = {
  ringbackEurope: tones.ringbackEurope,
  ringbackNorthAmerica: tones.ringbackNorthAmerica,
  ringbackUK: tones.ringbackUK,
  busy: tones.busy,
  reorder: tones.reorder,
  ended: tones.ended,
  noAnswer: tones.noAnswer,
  reconnecting: tones.reconnecting,
} as const;

export interface CallTonesConfig {
  /** `null` = no local ringback. */
  ringback: RingbackRegion | null;
  /** Played on busy (486, 600). */
  busy: CallTone | null;
  /** Played when the network is congested or the number is unavailable. */
  reorder: CallTone | null;
  /** Played when the call ends normally. */
  ended: CallTone | null;
  /** Played when the callee does not answer (`noAnswer`: 480, 408, 487). */
  noAnswer: CallTone | null;
  /** Looped while the call is `reconnecting`. */
  reconnecting: CallTone | null;
  /** Early media (18x with SDP) that stays inaudible this long (ms) triggers local ringback. */
  earlyMediaSilence: number;
  /** How often (ms) early media is checked for audibility. */
  earlyMediaPollInterval: number;
}

export const defaultCallTones: CallTonesConfig = {
  ringback: 'automatic',
  busy: CallTone.busy,
  reorder: CallTone.reorder,
  ended: CallTone.ended,
  noAnswer: CallTone.noAnswer,
  reconnecting: CallTone.reconnecting,
  earlyMediaSilence: 1500,
  earlyMediaPollInterval: 500,
};

/** The ringback for a dialled number, or `null` when ringback is off. */
export function ringbackSpec(tones: CallTonesConfig, number: string): CallTone | null {
  switch (tones.ringback) {
    case null:
      return null;
    case 'europe':
      return CallTone.ringbackEurope;
    case 'northAmerica':
      return CallTone.ringbackNorthAmerica;
    case 'uk':
      return CallTone.ringbackUK;
    case 'automatic': {
      // The number comes as the platform wrote it, with or without `+`. Only a full phone number (7–15 digits) has a
      // country code: `1001` or `l4917…` is not one.
      const digits = number.startsWith('+') ? number.slice(1) : number;
      if (digits.length < 7 || digits.length > 15 || !/^[0-9]+$/.test(digits)) return CallTone.ringbackEurope;
      if (digits.startsWith('1')) return CallTone.ringbackNorthAmerica;
      if (digits.startsWith('44')) return CallTone.ringbackUK;
      return CallTone.ringbackEurope;
    }
  }
}
