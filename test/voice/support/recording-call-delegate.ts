import type { VoiceError } from '../../../src/voice/error';
import type { Call } from '../../../src/voice/call';
import type { CallDelegate, CallEndReason, CallQualityWarning } from '../../../src/voice/types';
import { waitUntil } from './wait';

export class RecordingCallDelegate implements CallDelegate {
  events: string[] = [];
  errors: VoiceError[] = [];
  endReasons: CallEndReason[] = [];
  warnings: Array<ReadonlySet<CallQualityWarning>> = [];

  callDidStartRinging(_call: Call, earlyMedia: boolean): void {
    this.events.push(`ringing:${earlyMedia}`);
  }
  callDidConnect(): void {
    this.events.push('connected');
  }
  callIsReconnecting(_call: Call, error: VoiceError): void {
    this.events.push('reconnecting');
    this.errors.push(error);
  }
  callDidReconnect(): void {
    this.events.push('reconnected');
  }
  callDidFailToConnect(_call: Call, error: VoiceError): void {
    this.events.push('failed');
    this.errors.push(error);
  }
  callDidDisconnect(_call: Call, reason: CallEndReason, error: VoiceError | undefined): void {
    this.events.push('disconnected');
    this.endReasons.push(reason);
    if (error) this.errors.push(error);
  }
  callDidReceiveQualityWarnings(_call: Call, current: ReadonlySet<CallQualityWarning>): void {
    this.events.push('warnings');
    this.warnings.push(current);
  }

  callMicrophoneDidEnd(): void {
    this.events.push('microphoneEnded');
  }

  count(event: string): number {
    return this.events.filter((e) => e === event).length;
  }

  waitFor(event: string, timeoutMs = 2000): Promise<void> {
    return waitUntil(() => this.events.includes(event), '', timeoutMs).catch(() => {
      throw new Error(`test_timeout: no ${event} event; got ${JSON.stringify(this.events)}`);
    });
  }
}
