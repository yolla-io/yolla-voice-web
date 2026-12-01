//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { RequestSender } from '../auth/request-sender';
import { type Clock, SystemClock } from '../../common/clock';
import { SIPError } from '../error';
import { EventStream } from '../../common/event-stream';
import { type Logger, ComponentLogger, NoopLogger } from '../logger';
import type { SIPHeader } from '../message/headers';
import { Method, SIPRequest, SIPResponse, redactedDescription } from '../message/message';
import { CSeq, NameAddr, SIPURI } from '../message/uri';
import { parseSIP, serializeSIP } from '../parser';
import { type RandomSource, SystemRandom } from '../random';
import { type SIPTimers, standardTimers } from '../timers';
import { type ServerTransactionID, TransactionLayer } from '../transaction/transaction-layer';
import type { SIPTransport, SIPTransportEvent } from '../transport/transport';
import { WebSocketTransport } from '../transport/websocket-transport';
import { SIPCallSession, type SIPCallSessionDelegate } from './call-session';
import type { SIPConfiguration } from './configuration';
import { Registration, type SIPRegistrationState } from './registration';
import { RequestFactory } from './request-factory';

export type SIPTransportState =
  | { kind: 'connected' }
  | { kind: 'disconnected'; error?: unknown }
  | { kind: 'reconnecting'; attempt: number };

export type SIPUserAgentEvent =
  | { type: 'transportStateChanged'; state: SIPTransportState }
  | { type: 'registrationStateChanged'; state: SIPRegistrationState }
  | { type: 'incomingRequestRejected'; method: string; status: number };

export interface SIPUserAgentOptions {
  transport?: SIPTransport;
  clock?: Clock;
  random?: RandomSource;
  logger?: Logger;
  timers?: SIPTimers;
}

/** How long `stop()` waits for a call it hung up to end before disconnecting anyway. */
const CALL_END_WAIT_MS = 2000;

/** The SIP user agent: one WebSocket, optional registration, at most one call at a time. */
export class SIPUserAgent {
  /** Bounded: the oldest events are dropped beyond 1000 while nobody reads them. */
  readonly events = new EventStream<SIPUserAgentEvent>(1000);
  readonly instanceHost: string;

  private readonly configuration: SIPConfiguration;
  private readonly transport: SIPTransport;
  private readonly clock: Clock;
  private readonly random: RandomSource;
  private readonly logger: Logger;
  private readonly timers: SIPTimers;
  private readonly factory: RequestFactory;
  private readonly transactions: TransactionLayer;
  private readonly sender: RequestSender;
  private readonly log: ComponentLogger;
  private registration: Registration | undefined;
  private session: SIPCallSession | undefined;
  private receiveLoop: Promise<void> | undefined;
  private started = false;

  constructor(configuration: SIPConfiguration, options: SIPUserAgentOptions = {}) {
    this.configuration = configuration;
    this.clock = options.clock ?? new SystemClock();
    this.random = options.random ?? new SystemRandom();
    this.logger = options.logger ?? NoopLogger;
    this.timers = options.timers ?? standardTimers;
    this.log = new ComponentLogger(this.logger, 'SIPUserAgent');
    this.instanceHost = this.random.token(8) + '.invalid';
    this.factory = new RequestFactory(
      configuration,
      this.instanceHost,
      configuration.instanceID ?? this.random.uuid(),
      this.random,
    );
    this.transport =
      options.transport ??
      new WebSocketTransport({ url: configuration.wssURL, keepaliveInterval: configuration.keepaliveInterval, clock: this.clock, logger: this.logger });
    this.transactions = new TransactionLayer(this.transport, this.clock, this.timers, this.logger);
    this.sender = new RequestSender(this.transactions, configuration.bearerToken);
  }

  // MARK: Lifecycle

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    if (this.configuration.register) {
      // Started on the first `connected` event.
      this.registration = new Registration(this.factory, this.sender, this.clock, this.configuration, this.logger, (state) =>
        this.events.emit({ type: 'registrationStateChanged', state }),
      );
    }
    // One receive loop for the UA's lifetime: the transport's event stream is a single-consumer stream, so cancelling
    // and recreating the loop on stop/start would leave the UA deaf after a restart.
    this.receiveLoop ??= this.runReceiveLoop();
    try {
      await this.transport.connect();
    } catch (error) {
      this.started = false;
      this.registration = undefined;
      if (error instanceof SIPError && error.kind === 'unauthorized') throw error;
      throw SIPError.transport(error);
    }
  }

  private async runReceiveLoop(): Promise<void> {
    for await (const event of this.transport.events) {
      try {
        await this.handleTransportEvent(event);
      } catch (error) {
        this.log.error(() => `transport event failed: ${String(error)}`);
      }
    }
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    const session = this.session;
    if (session && session.state !== 'terminated') {
      // Before the answer `hangup()` only asks for a CANCEL: it goes out on its own, or on the first provisional. Give
      // the call time to end, or the socket closes before the CANCEL is written. `hangup()` itself is inside the race:
      // in a confirmed call it awaits the BYE's answer (Timer F, 32 s), which must not hold `stop()` up.
      const limit = new AbortController();
      const ended = (async () => {
        await session.hangup();
        await session.waitUntilTerminated();
      })().catch((error: unknown) => this.log.warning(() => `hangup during stop failed: ${String(error)}`));
      await Promise.race([ended, this.clock.sleep(CALL_END_WAIT_MS, limit.signal).catch(() => {})]);
      limit.abort();
    }
    // Also for a call that has ended while its INVITE has not (see `stopWhenCallSettles`): the last chance.
    await session?.sendCancelBeforeClosing();
    this.session = undefined;
    await this.registration?.stop();
    this.registration = undefined;
    await this.transport.disconnect();
  }

  /**
   * Stops the user agent once the INVITE of its call has its final answer, for at most Timer B.
   *
   * A call that was hung up ends for the app after a short wait, with the INVITE possibly still live at the gateway.
   * Until it is over the connection has to stay: a late provisional still needs its CANCEL, a late 2xx its ACK and BYE.
   * A call that ended in the ordinary way has nothing left and stops at once.
   */
  async stopWhenCallSettles(): Promise<void> {
    const session = this.session;
    if (this.started && session) {
      const limit = new AbortController();
      await Promise.race([session.waitUntilSettled(), this.clock.sleep(this.timers.timerB, limit.signal).catch(() => {})]);
      limit.abort();
    }
    await this.stop();
  }

  // MARK: Transport events

  private async handleTransportEvent(event: SIPTransportEvent): Promise<void> {
    switch (event.type) {
      case 'connected':
        this.events.emit({ type: 'transportStateChanged', state: { kind: 'connected' } });
        if (this.registration) {
          if (this.registration.isActive) this.registration.transportDidConnect();
          else this.registration.start();
        }
        return;
      case 'reconnecting':
        this.events.emit({ type: 'transportStateChanged', state: { kind: 'reconnecting', attempt: event.attempt } });
        return;
      case 'disconnected':
        this.transactions.transportDidDisconnect(event.error);
        this.events.emit({ type: 'transportStateChanged', state: { kind: 'disconnected', error: event.error } });
        return;
      case 'received': {
        let message;
        try {
          message = parseSIP(event.data);
        } catch (error) {
          this.log.warning(() => `dropping unparsable frame: ${String(error)}`);
          return;
        }
        this.log.trace(() => `←\n${redactedDescription(message, serializeSIP)}`);
        await this.dispatch(message);
      }
    }
  }

  private async dispatch(message: SIPRequest | SIPResponse): Promise<void> {
    if (message instanceof SIPResponse) {
      const matched = await this.transactions.receiveResponse(message);
      if (!matched && message.isSuccess && message.cseq?.method === Method.INVITE) {
        if (this.session && (await this.session.handleRetransmitted2xx(message))) return;
        this.terminateStrayDialog(message);
      }
      return;
    }
    const outcome = await this.transactions.receiveRequest(message);
    switch (outcome.type) {
      case 'absorbed':
        return;
      case 'ack':
        this.session?.handleAck();
        return;
      case 'new':
        await this.handleNew(outcome.request, outcome.id);
    }
  }

  private async handleNew(request: SIPRequest, id: ServerTransactionID): Promise<void> {
    if (this.session?.matches(request)) {
      await this.session.handleRequest(request, id);
      return;
    }
    let response: SIPResponse;
    switch (request.method) {
      case Method.OPTIONS:
        response = SIPResponse.to(request, 200, { toTag: this.factory.newTag() });
        response.headers.add('Allow', RequestFactory.allow);
        response.headers.add('Accept', 'application/sdp');
        break;
      case Method.INVITE:
        response = SIPResponse.to(request, 603, { toTag: this.factory.newTag() });
        break;
      case Method.BYE:
      case Method.CANCEL:
      case Method.ACK:
      case Method.INFO:
      case Method.UPDATE:
      case Method.PRACK:
      case Method.REFER:
      case Method.NOTIFY:
        response = SIPResponse.to(request, 481, { toTag: this.factory.newTag() });
        break;
      default:
        response = SIPResponse.to(request, 405, { toTag: this.factory.newTag() });
        response.headers.add('Allow', RequestFactory.allow);
    }
    response.headers.set('User-Agent', this.configuration.userAgent);
    try {
      await this.transactions.respond(response, id);
    } catch (error) {
      this.log.warning(() => `failed to respond: ${String(error)}`);
    }
    if (response.statusCode !== 200) {
      this.events.emit({ type: 'incomingRequestRejected', method: request.method, status: response.statusCode });
    }
  }

  // MARK: Calls

  async invite(args: {
    to: SIPURI;
    from?: NameAddr;
    offer: string;
    extraHeaders?: SIPHeader[];
    delegate: SIPCallSessionDelegate;
    signal?: AbortSignal;
  }): Promise<SIPCallSession> {
    if (!this.started) throw SIPError.invalidState('user agent not started');
    if (this.session && this.session.state !== 'terminated') throw SIPError.invalidState('a call is already active');
    // With registration on, the INVITE follows a successful REGISTER; a failed REGISTER fails the call.
    if (this.registration) {
      await this.registration.waitUntilRegistered(args.signal);
      if (!this.started) throw SIPError.cancelled();
      if (this.session && this.session.state !== 'terminated') throw SIPError.invalidState('a call is already active');
    }
    const localTag = this.factory.newTag();
    const request = this.factory.invite({
      to: args.to,
      from: args.from ?? this.factory.localAddress,
      callID: this.factory.newCallID(),
      localTag,
      cseq: 1,
      offer: args.offer,
      extraHeaders: args.extraHeaders ?? [],
    });
    const session = new SIPCallSession(
      request, localTag, this.sender, this.transactions, this.factory, this.random, this.clock, this.timers,
      this.configuration, this.logger, args.delegate,
    );
    this.session = session;
    session.start();
    return session;
  }

  /** A 2xx to INVITE that no transaction or session owns (fork or late answer): ACK it and BYE it (RFC 3261 §13.2.2.4). */
  private terminateStrayDialog(response: SIPResponse): void {
    const callID = response.callID;
    const from = response.from;
    const to = response.to;
    const cseq = response.cseq;
    if (callID === undefined || !from || !to || !cseq) return;
    const target = response.contacts[0]?.uri ?? new SIPURI({ host: this.configuration.domain });
    const routes = [...response.recordRoutes].reverse().map((r) => r.uri);
    const make = (method: string, number: number): SIPRequest => {
      const r = new SIPRequest(method, target.clone());
      for (const route of routes) r.headers.add('Route', new NameAddr({ uri: route }).toString());
      r.headers.add('To', to.toString());
      r.headers.add('From', from.toString());
      r.headers.add('Call-ID', callID);
      r.headers.add('CSeq', new CSeq(number, method).toString());
      this.factory.stamp(r);
      return r;
    };
    this.log.info(() => `terminating stray dialog ${callID} to-tag ${to.tag ?? '-'}`);
    const ack = make(Method.ACK, cseq.number);
    const bye = make(Method.BYE, cseq.number + 1);
    // Detached: this runs inside the receive loop, which must stay free to deliver the BYE's response. The BYE goes
    // through the `RequestSender` and so carries the `Authorization: Bearer`; the ACK stays stateless.
    void (async () => {
      await this.transactions.sendStateless(ack).catch(() => {});
      await this.sender.send(bye).catch(() => {});
    })();
  }
}
