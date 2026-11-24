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
