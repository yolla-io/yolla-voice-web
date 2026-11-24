import type { SIPCallEvent, SIPCallSession, SIPCallSessionDelegate, SIPCallState, SIPEndReason } from '../../../src/sip/core/call-session';
import { SIPError } from '../../../src/sip/error';
import type { SIPHeader } from '../../../src/sip/message/headers';
import type { SIPRequest } from '../../../src/sip/message/message';
import { SIPURI } from '../../../src/sip/message/uri';
import { EventCollector } from './event-collector';
import type { FakeTransport } from './fake-transport';
import type { TestClock } from './test-clock';
import { response } from './test-messages';
import { UAEnvironment } from './ua-environment';

export class MediaRefused extends Error {}

export class RecordingDelegate implements SIPCallSessionDelegate {
  answer = 'v=0\r\nanswer\r\n';
  shouldThrow = false;
  throwInvalidState = false;
  readonly offers: string[] = [];

  async didReceiveOffer(_session: SIPCallSession, sdp: string): Promise<string> {
    this.offers.push(sdp);
    if (this.throwInvalidState) throw SIPError.invalidState('busy with a local offer');
    if (this.shouldThrow) throw new MediaRefused();
    return this.answer;
  }
}

export class CallEnvironment {
  private constructor(
    readonly env: UAEnvironment,
    readonly session: SIPCallSession,
    readonly callEvents: EventCollector<SIPCallEvent>,
    readonly invite: SIPRequest,
    readonly delegate: RecordingDelegate,
  ) {}

  get transport(): FakeTransport {
    return this.env.transport;
  }
  get clock(): TestClock {
    return this.env.clock;
  }

  static async create(o: { bearerToken?: string; extraHeaders?: SIPHeader[] } = {}): Promise<CallEnvironment> {
    const env = new UAEnvironment({ ...(o.bearerToken ? { bearerToken: o.bearerToken } : {}), register: false });
    await env.ua.start();
    const delegate = new RecordingDelegate();
    const session = await env.ua.invite({
      to: new SIPURI({ user: '+4915112345678', host: 'sip.example.com' }),
      offer: 'v=0\r\noffer\r\n',
      extraHeaders: o.extraHeaders ?? [],
      delegate,
    });
    const callEvents = new EventCollector(session.events);
    const invite = await env.transport.nextSentRequest();
    return new CallEnvironment(env, session, callEvents, invite, delegate);
  }

  reply(
    status: number,
    o: { toTag?: string | null; sdp?: string; contact?: string | null; recordRoute?: string; extra?: Array<[string, string]>; to?: SIPRequest } = {},
  ): void {
    const { to, ...rest } = o;
    this.transport.receive(response(status, to ?? this.invite, rest));
  }

  waitForState(state: SIPCallState): Promise<SIPCallEvent> {
    return this.callEvents.waitFor((e) => e.type === 'stateChanged' && e.state === state);
  }

  async waitForTerminated(): Promise<SIPEndReason> {
    const e = await this.callEvents.waitFor((e) => e.type === 'terminated');
    if (e.type !== 'terminated') throw SIPError.invalidState('no reason');
    return e.reason;
  }
}
