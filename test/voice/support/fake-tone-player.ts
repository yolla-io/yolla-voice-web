import type { ToneSpec } from '../../../src/media/tones/tone-spec';
import type { TonePlayer } from '../../../src/media/tones/tone-player';

/** Records tone requests from `CallEngine`. */
export class FakeTonePlayer implements TonePlayer {
  played: ToneSpec[] = [];
  stops = 0;
  outputDevices: Array<string | null> = [];
  outputError: Error | undefined;
  current: ToneSpec | undefined;
  play(spec: ToneSpec): void {
    this.played.push(spec);
    this.current = spec;
  }
  stop(): void {
    this.stops += 1;
    this.current = undefined;
  }
  async setOutputDevice(deviceId: string | null): Promise<void> {
    if (this.outputError) throw this.outputError;
    this.outputDevices.push(deviceId);
  }
  audioDidActivate(): void {}
  audioDidDeactivate(): void {}
}
