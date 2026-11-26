//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

// Not public API. Test seams reach the `VoiceClient` constructor without a parameter in its public signature: `internal.ts`
// registers them under the configuration object, the constructor takes them back out.
import type { VoiceClientInternals } from './internal';

const pending = new WeakMap<object, VoiceClientInternals>();

export function provideInternals(configuration: object, internals: VoiceClientInternals): void {
  pending.set(configuration, internals);
}

export function takeInternals(configuration: object): VoiceClientInternals {
  const internals = pending.get(configuration) ?? {};
  pending.delete(configuration);
  return internals;
}
