import { EventStream } from '../../../src/common/event-stream';
import type { SIPReason } from '../../../src/sip/message/message';
import type { SIPCallEvent, SIPEndReason } from '../../../src/sip/core/call-session';
import { SIPError } from '../../../src/sip/error';
import type { SignalingSession } from '../../../src/voice/call-engine';
import { sleepReal } from './wait';

export class FakeSignaling implements SignalingSession {
  readonly callID = 'fake-call-id';
  readonly events = new EventStream<SIPCallEvent>();
  cancelled = 0;
  hangups = 0;
  hangupReasons: Array<SIPReason | undefined> = [];
  reinvites: string[] = [];
  reinviteAnswer = 'answer-reinvite';
  reinviteError: unknown;
  /** Milliseconds of real time a re-INVITE takes. */
  reinviteDelay: number | undefined;
  /** Like `SIPCallSession` on a final failure: emit `terminated(failed(error))` before throwing `reinviteError`. */
  reinviteErrorEndsSession = false;

  async cancel(): Promise<void> {
    this.cancelled += 1;
  }

  async hangup(reason?: SIPReason): Promise<void> {
    this.hangups += 1;
    this.hangupReasons.push(reason);
    this.emit({ type: 'terminated', reason: { kind: 'localHangup' } });
  }

  async reinvite(offer: string): Promise<string> {
    this.reinvites.push(offer);
    if (this.reinviteDelay !== undefined) await sleepReal(this.reinviteDelay);
    const error = this.reinviteError;
    if (error !== undefined && error !== null) {
      if (this.reinviteErrorEndsSession && error instanceof SIPError) {
        this.emit({ type: 'terminated', reason: { kind: 'failed', error } });
      }
      throw error;
    }
    return this.reinviteAnswer;
  }

  emit(event: SIPCallEvent): void {
    this.events.emit(event);
  }

  ring(earlyMedia?: string): void {
    this.emit({ type: 'stateChanged', state: 'early' });
    if (earlyMedia !== undefined) this.emit({ type: 'remoteAnswer', sdp: earlyMedia, early: true });
    this.emit({ type: 'provisional', status: earlyMedia === undefined ? 180 : 183, reason: 'x', hasSDP: earlyMedia !== undefined });
  }

  answer(sdp: string | null = 'answer-200'): void {
    if (sdp !== null) this.emit({ type: 'remoteAnswer', sdp, early: false });
    this.emit({ type: 'stateChanged', state: 'confirmed' });
  }

  terminate(reason: SIPEndReason): void {
    this.emit({ type: 'terminated', reason });
    this.events.finish();
  }
}
