import { type SIPConfiguration, makeConfiguration } from '../../../src/sip/core/configuration';
import { SIPUserAgent, type SIPUserAgentEvent } from '../../../src/sip/core/user-agent';
import { NoopLogger } from '../../../src/sip/logger';
import { type SIPMethod, SIPRequest } from '../../../src/sip/message/message';
import { SIPURI } from '../../../src/sip/message/uri';
import { EventCollector } from './event-collector';
import { FakeTransport } from './fake-transport';
import { FixedRandom } from './fixed-random';
import { TestClock } from './test-clock';
import { response } from './test-messages';

export class UAEnvironment {
  readonly transport = new FakeTransport();
  readonly clock = new TestClock();
  readonly random = new FixedRandom();
  readonly ua: SIPUserAgent;
  readonly events: EventCollector<SIPUserAgentEvent>;
  readonly config: SIPConfiguration;

  constructor(o: { bearerToken?: string; register?: boolean } = {}) {
    this.config = makeConfiguration({
      wssURL: 'wss://sip.example.com/sip',
      domain: 'sip.example.com',
      user: 'alice',
      bearerToken: o.bearerToken ?? 'jwt',
      userAgent: 'YollaVoice-Web/0.0.0',
      register: o.register ?? true,
    });
    this.ua = new SIPUserAgent(this.config, {
      transport: this.transport,
      clock: this.clock,
      random: this.random,
      logger: NoopLogger,
    });
    this.events = new EventCollector(this.ua.events);
  }

  /** Starts the UA and, when registering, answers the REGISTER with 200. */
  async startRegistered(): Promise<void> {
    await this.ua.start();
    if (!this.config.register) return;
    const reg = await this.transport.nextSentRequest();
    this.transport.receive(response(200, reg, { toTag: 'reg', contact: reg.headers.get('Contact') ?? null }));
    await this.events.waitFor((e) => e.type === 'registrationStateChanged' && e.state.kind === 'registered');
  }

  /** Builds a server-side out-of-dialog request addressed to this UA. */
  serverRequest(method: SIPMethod, branch = 'z9hG4bKsrvX'): SIPRequest {
    const r = new SIPRequest(method, new SIPURI({ user: 'alice', host: 'tok1.invalid' }));
    r.headers.add('Via', `SIP/2.0/UDP 10.0.0.1:5060;branch=${branch}`);
    r.headers.add('Max-Forwards', '70');
    r.headers.add('To', '<sip:alice@sip.example.com>');
    r.headers.add('From', '<sip:gw@sip.example.com>;tag=gw1');
    r.headers.add('Call-ID', `srv-${branch}`);
    r.headers.add('CSeq', `1 ${method}`);
    return r;
  }
}
