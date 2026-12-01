//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import type { RequestSender } from '../auth/request-sender';
import { type Clock, Timer } from '../../common/clock';
import { SIPDialog } from '../dialog/dialog';
import { SIPError } from '../error';
import { EventStream } from '../../common/event-stream';
import { type Logger, ComponentLogger } from '../logger';
import type { SIPRequest} from '../message/message';
import { Method, SIPReason, SIPResponse } from '../message/message';
import { NameAddr } from '../message/uri';
import { SIPParameters } from '../message/params';
import type { RandomSource } from '../random';
import type { ServerTransactionID, TransactionLayer } from '../transaction/transaction-layer';
import type { SIPTimers } from '../timers';
import type { SIPConfiguration } from './configuration';
import type { RequestFactory } from './request-factory';

export interface SIPCallSessionDelegate {
  /** Called for an incoming re-INVITE; return the SDP answer or throw to reject with 488 (`invalidState` → 491). */
  didReceiveOffer(session: SIPCallSession, sdp: string): Promise<string>;
}

export type SIPCallState = 'idle' | 'calling' | 'proceeding' | 'early' | 'confirmed' | 'cancelling' | 'terminated';

export type SIPEndReason =
  | { kind: 'localHangup' }
  | { kind: 'localCancel' }
  | { kind: 'remoteHangup'; reason: SIPReason | undefined }
  | { kind: 'failed'; error: SIPError }
  | { kind: 'timeout' };

export type SIPCallEvent =
  | { type: 'stateChanged'; state: SIPCallState }
  | { type: 'provisional'; status: number; reason: string; hasSDP: boolean }
  | { type: 'remoteAnswer'; sdp: string; early: boolean }
  | { type: 'terminated'; reason: SIPEndReason }
  | { type: 'info'; body: string | undefined };

/** One outgoing call: INVITE, early media, CANCEL, BYE, redirects, re-INVITE in both directions (RFC 3261 §13–15). */
export class SIPCallSession {
  static readonly glareRetryLimit = 3;
  /** Redirect responses followed per call. */
  static readonly maxRedirects = 3;

  readonly events = new EventStream<SIPCallEvent>();
  readonly callID: string;
  state: SIPCallState = 'idle';
  dialog: SIPDialog | undefined;

  private currentInvite: SIPRequest;
  private inviteTimeoutTimer: Timer | undefined;
  private earlyAnswerDelivered = false;
  private cancelSent = false;
  /** The caller asked to cancel (or the INVITE timed out); true even after the call ended without the CANCEL going out. */
  private cancelRequested = false;
  private inviteSettled = false;
  private settleWaiters: Array<() => void> = [];
  /** Branch of the INVITE the CANCEL went out for. */
  private cancelledBranch: string | undefined;
  private endReason: SIPEndReason | undefined;
  private pendingCancelOutcome: SIPEndReason = { kind: 'localCancel' };
  private cancelTimeoutTimer: Timer | undefined;
  private pendingByeReason: SIPReason | undefined;
  private byeInFlight = false;
  private terminationWaiters: Array<() => void> = [];
  private redirectHops = 0;
  private visitedTargets = new Set<string>();
  private outgoingReinviteInFlight = false;
  private reinviteWaiters: Array<() => void> = [];
  private ackWaitTimer: Timer | undefined;
  private pendingIncomingReinvite: ServerTransactionID | undefined;
  private readonly log: ComponentLogger;

  constructor(
    invite: SIPRequest,
    private readonly localTag: string,
    private readonly sender: RequestSender,
    private readonly transactions: TransactionLayer,
    private readonly factory: RequestFactory,
    private readonly random: RandomSource,
    private readonly clock: Clock,
    private readonly timers: SIPTimers,
    private readonly configuration: SIPConfiguration,
    logger: Logger,
    private readonly delegate: SIPCallSessionDelegate,
  ) {
    this.currentInvite = invite;
    this.callID = invite.callID ?? '';
    this.log = new ComponentLogger(logger, 'SIPCallSession');
  }

  // MARK: Outgoing INVITE

  start(): void {
    if (this.state !== 'idle') return;
    this.visitedTargets.add(this.currentInvite.uri.toString());
    this.setState('calling');
    this.inviteTimeoutTimer = this.timer(this.configuration.inviteTimeout, () => this.inviteTimedOut());
    this.run().catch((error: unknown) => this.log.error(() => `call loop failed: ${String(error)}`));
  }

  private async run(): Promise<void> {
    try {
      await this.runInvite();
    } finally {
      this.inviteDidSettle();
    }
  }

  private inviteDidSettle(): void {
    this.inviteSettled = true;
    const waiters = this.settleWaiters;
    this.settleWaiters = [];
    for (const w of waiters) w();
  }

  /**
   * Resolves once the INVITE has its final answer (and a late 2xx its ACK and BYE). The call can end before that: a
   * hang-up stops waiting for the gateway after `endWait`, while the INVITE transaction is still live there.
   */
  waitUntilSettled(): Promise<void> {
    if (this.inviteSettled) return Promise.resolve();
    return new Promise((resolve) => this.settleWaiters.push(resolve));
  }

  private async runInvite(): Promise<void> {
    for (;;) {
      const request = this.currentInvite;
      try {
        const result = await this.sender.send(
          request,
          (response) => this.handleProvisional(response),
          (sent) => {
            // A challenge answered with a retry INVITE (new branch) after a CANCEL went out: that CANCEL targeted the
            // transaction the 401/407 already ended. Re-arm it, so it goes out on the first provisional of the retry
            // (a CANCEL sent before the INVITE would reach the far end first and get a 481).
            if (this.cancelSent && this.state === 'cancelling' && this.cancelledBranch !== sent.topVia?.branch) {
              this.cancelSent = false;
            }
            this.currentInvite = sent;
          },
        );
        this.currentInvite = result.request;
        if (await this.handleFinal(result.response, result.request)) continue; // redirected: send again
        return;
      } catch (error) {
        await this.failInvite(error instanceof SIPError ? error : SIPError.transport(error));
        return;
      }
    }
  }

  /** A 2xx retransmission for our confirmed dialog (the UAS has not seen our ACK yet): ACK again, nothing else. */
  async handleRetransmitted2xx(response: SIPResponse): Promise<boolean> {
    if (!this.dialog || !this.dialog.matchesResponse(response) || this.state !== 'confirmed') return false;
    await this.sendAck(response);
    return true;
  }

  private async handleProvisional(response: SIPResponse): Promise<void> {
    if (!(this.state === 'calling' || this.state === 'proceeding' || this.state === 'early' || this.state === 'cancelling')) {
      // The hang-up stopped waiting before the gateway said anything: the INVITE is still live there and its CANCEL
      // could not be sent until now (RFC 3261 §9.1).
      if (this.state === 'terminated' && this.cancelRequested && !this.cancelSent) this.sendCancel();
      return;
    }
    if (response.statusCode === 100) {
      if (this.state === 'calling') this.setState('proceeding');
    } else {
      if (response.to?.tag !== undefined && !this.dialog) {
        try {
          this.dialog = new SIPDialog(this.currentInvite, response);
        } catch {
          /* no dialog yet */
        }
      }
      if (this.state === 'calling' || this.state === 'proceeding') this.setState('early');
      if (!this.earlyAnswerDelivered && response.body !== undefined && response.contentType?.toLowerCase().startsWith('application/sdp')) {
        this.earlyAnswerDelivered = true;
        this.events.emit({ type: 'remoteAnswer', sdp: response.body, early: true });
      }
    }
    this.events.emit({ type: 'provisional', status: response.statusCode, reason: response.reasonPhrase, hasSDP: response.body !== undefined });
    this.sendPendingCancelIfNeeded();
  }

  /** Returns true when the INVITE must be re-sent (redirect). */
  private async handleFinal(response: SIPResponse, request: SIPRequest): Promise<boolean> {
    if (this.state === 'terminated') {
      // Late 2xx after we gave up (cancel timeout, invite timeout): never leave the far end half-open.
      if (response.isSuccess) this.ackAndByeLate(response, request, true);
      return false;
    }
    const status = response.statusCode;
    if (status >= 200 && status < 300) {
      if (this.dialog && this.dialog.remoteTag === response.to?.tag) {
        this.dialog.confirm(response);
      } else {
        try {
          this.dialog = new SIPDialog(request, response);
        } catch {
          await this.failInvite(SIPError.parse('2xx without To tag'));
          return false;
        }
      }
      await this.sendAck(response);
      if (this.isTerminated()) {
        // The call ended while the ACK was being written (invite or cancel timeout, remote BYE).
        if (this.endReason?.kind !== 'remoteHangup') this.ackAndByeLate(response, request, false);
        return false;
      }
      if (this.state === 'cancelling') {
        await this.sendByeAndTerminate(this.pendingCancelOutcome); // a timeout's cancel stays a timeout
        return false;
      }
      this.inviteTimeoutTimer?.cancel();
      this.inviteTimeoutTimer = undefined;
      // The 2xx carries the final answer even when an early one was delivered from 18x: the media layer applied that
      // one provisionally and needs the final answer to leave the pre-answer state (and the SDP may differ).
      if (response.body !== undefined) this.events.emit({ type: 'remoteAnswer', sdp: response.body, early: false });
      this.setState('confirmed');
      return false;
    }
    if (status >= 300 && status < 400) {
      // A redirect that crossed the cancel is not followed: a new INVITE would ring with nobody calling.
      if (this.state === 'cancelling') {
        await this.terminate(this.pendingCancelOutcome);
        return false;
      }
      return this.handleRedirect(response, request);
    }
    if (status === 487 && (this.state === 'cancelling')) {
      await this.terminate(this.pendingCancelOutcome);
      return false;
    }
    await this.failInvite(SIPError.rejected(status, response.reasonPhrase, response.headers));
    return false;
  }

  private ackAndByeLate(response: SIPResponse, request: SIPRequest, sendAck: boolean): void {
    let dialog: SIPDialog;
    try {
      dialog = new SIPDialog(request, response);
    } catch {
      return;
    }
    const cseq = response.cseq;
    if (!cseq) return;
    const ack = dialog.makeRequest(Method.ACK, cseq.number);
    const bye = dialog.makeRequest(Method.BYE);
    this.factory.stamp(ack);
    this.factory.stamp(bye);
    this.log.info(() => `late 2xx for terminated call ${this.callID}: sending ACK and BYE`);
    // The BYE goes through the `RequestSender`, so it carries the `Authorization: Bearer` like every other request. The
    // ACK stays stateless. Detached: this may run inside the UA receive loop, which must stay free to deliver the BYE's
    // response.
    void (async () => {
      if (sendAck) await this.transactions.sendStateless(ack).catch(() => {});
      await this.sender.send(bye).catch(() => {});
    })();
  }

  private async sendAck(response: SIPResponse): Promise<void> {
    const cseq = response.cseq;
    if (!this.dialog || !cseq) return;
    const ack = this.dialog.makeRequest(Method.ACK, cseq.number);
    this.factory.stamp(ack);
    try {
      await this.transactions.sendStateless(ack);
    } catch (error) {
      this.log.warning(() => `ACK failed: ${String(error)}`);
    }
  }

  private async inviteTimedOut(): Promise<void> {
    if (!(this.state === 'calling' || this.state === 'proceeding' || this.state === 'early')) return;
    this.log.info(() => `INVITE timed out after ${this.configuration.inviteTimeout} ms`);
    await this.cancelWith({ kind: 'timeout' });
  }

  private async failInvite(error: SIPError): Promise<void> {
    if (this.state === 'cancelling') {
      await this.terminate(this.pendingCancelOutcome);
      return;
    }
    await this.terminate({ kind: 'failed', error });
  }

  // MARK: CANCEL

  async cancel(): Promise<void> {
    await this.cancelWith({ kind: 'localCancel' });
  }

  private async cancelWith(outcome: SIPEndReason): Promise<void> {
    switch (this.state) {
      case 'calling':
        this.cancelRequested = true;
        this.pendingCancelOutcome = outcome;
        this.setState('cancelling'); // CANCEL goes out on the first provisional (RFC 3261 §9.1)
        break;
      case 'proceeding':
      case 'early':
        this.cancelRequested = true;
        this.pendingCancelOutcome = outcome;
        this.setState('cancelling');
        this.sendCancel();
        break;
      case 'cancelling':
        // Already being cancelled for the INVITE timeout: the user's own hang-up is what ends the call now.
        if (outcome.kind === 'localCancel') this.pendingCancelOutcome = outcome;
        return;
      case 'confirmed':
        // The 2xx got here before the caller's cancel (or the caller could not use the answer): there is nothing left
        // to CANCEL, the dialog ends with a BYE (RFC 3261 §15).
        await this.sendByeAndTerminate({ kind: 'localHangup' });
        return;
      default:
        return;
    }
    this.cancelTimeoutTimer = this.timer(this.timers.cancelWait, () => this.terminate(this.pendingCancelOutcome));
  }

  /**
   * Sends CANCEL on its own: this may run inside the UA's receive loop (via a provisional handler), and awaiting the
   * CANCEL's 200 there would block the loop that has to deliver it.
   */
  private sendCancel(): void {
    if (this.cancelSent) return;
    this.cancelSent = true;
    this.cancelledBranch = this.currentInvite.topVia?.branch;
    const cancel = this.factory.cancel(this.currentInvite);
    this.transactions.send(cancel).catch((error: unknown) => this.log.warning(() => `CANCEL failed: ${String(error)}`));
  }

  /** Answers an in-dialog request with a bare status; a failed write is not worth failing the call over. */
  private reply(request: SIPRequest, id: ServerTransactionID, status: number): Promise<void> {
    return this.transactions.respond(SIPResponse.to(request, status), id).catch(() => {});
  }

  /**
   * For the user agent that is about to close its connection: no provisional has come, so the CANCEL has not gone out,
   * and after the close it never could. It cannot overtake the INVITE on the same WebSocket, which is what RFC 3261 §9.1
   * waits for a provisional for. Resolves once the CANCEL is written.
   */
  async sendCancelBeforeClosing(): Promise<void> {
    if (!this.cancelRequested || this.cancelSent || this.inviteSettled) return;
    this.cancelSent = true;
    this.cancelledBranch = this.currentInvite.topVia?.branch;
    try {
      await this.transactions.sendStateless(this.factory.cancel(this.currentInvite));
    } catch (error) {
      this.log.warning(() => `CANCEL failed: ${String(error)}`);
    }
  }

  private sendPendingCancelIfNeeded(): void {
    if (this.state === 'cancelling' && !this.cancelSent) this.sendCancel();
  }

  // MARK: Termination

  private async terminate(reason: SIPEndReason): Promise<void> {
    if (this.state === 'terminated') return;
    this.endReason = reason;
    this.inviteTimeoutTimer?.cancel();
    this.inviteTimeoutTimer = undefined;
    this.cancelTimeoutTimer?.cancel();
    this.cancelTimeoutTimer = undefined;
    this.ackWaitTimer?.cancel();
    this.ackWaitTimer = undefined;
    this.dialog?.terminate();
    this.setState('terminated');
    this.events.emit({ type: 'terminated', reason });
    this.events.finish();
    const waiters = this.terminationWaiters;
    this.terminationWaiters = [];
    for (const w of waiters) w();
  }

  /** Resolves once the call has ended, immediately if it already has. */
  waitUntilTerminated(): Promise<void> {
    if (this.state === 'terminated') return Promise.resolve();
    return new Promise((resolve) => this.terminationWaiters.push(resolve));
  }

  // MARK: Incoming

  matches(request: SIPRequest): boolean {
    if (this.dialog) return this.dialog.matchesRequest(request);
    return request.callID === this.callID && request.to?.tag === this.localTag;
  }

  async handleRequest(request: SIPRequest, id: ServerTransactionID): Promise<void> {
    const cseq = request.cseq;
    if (!cseq) return;
    if (this.dialog) {
      if (!this.dialog.acceptRemoteCSeq(cseq.number)) {
        await this.reply(request, id, 500);
        return;
      }
    }
    switch (request.method) {
      case Method.BYE: {
        await this.reply(request, id, 200);
        const raw = request.headers.get('Reason');
        let reason: SIPReason | undefined;
        try {
          reason = raw === undefined ? undefined : SIPReason.parse(raw);
        } catch {
          reason = undefined;
        }
        await this.terminate({ kind: 'remoteHangup', reason });
        return;
      }
      case Method.INFO:
        await this.reply(request, id, 200);
        this.events.emit({ type: 'info', body: request.body });
        return;
      case Method.OPTIONS: {
        const ok = SIPResponse.to(request, 200);
        ok.headers.add('Allow', SIPCallSessionAllow);
        ok.headers.add('Accept', 'application/sdp');
        await this.transactions.respond(ok, id).catch(() => {});
        return;
      }
      case Method.INVITE:
        await this.handleIncomingReinvite(request, id);
        return;
      case Method.CANCEL:
        // The transaction layer answers a CANCEL that matches a pending INVITE; one that reaches the dialog matches none.
        await this.reply(request, id, 481);
        return;
      case Method.UPDATE:
      case Method.PRACK:
      case Method.REFER:
      case Method.NOTIFY:
      case Method.MESSAGE:
        await this.reply(request, id, 501);
        return;
      default: {
        const r = SIPResponse.to(request, 405);
        r.headers.add('Allow', SIPCallSessionAllow);
        await this.transactions.respond(r, id).catch(() => {});
      }
    }
  }

  handleAck(): void {
    this.ackWaitTimer?.cancel();
    this.ackWaitTimer = undefined;
  }

  // MARK: BYE

  async hangup(reason?: SIPReason): Promise<void> {
    switch (this.state) {
      case 'calling':
      case 'proceeding':
      case 'early':
      case 'cancelling':
        await this.cancelWith({ kind: 'localCancel' });
        return;
      case 'confirmed':
        this.pendingByeReason = reason;
        await this.sendByeAndTerminate({ kind: 'localHangup' });
        return;
      default:
        return;
    }
  }

  private async sendByeAndTerminate(reason: SIPEndReason): Promise<void> {
    // Re-entered while the BYE waits for its answer: a second hangup (or the ACK timeout) must not send another BYE; it
    // waits for the first one to end the call.
    if (this.byeInFlight) {
      await this.waitUntilTerminated();
      return;
    }
    const dialog = this.dialog;
    if (!dialog || dialog.state === 'terminated') {
      await this.terminate(reason);
      return;
    }
    this.byeInFlight = true;
    const bye = dialog.makeRequest(Method.BYE);
    if (this.pendingByeReason) bye.headers.add('Reason', this.pendingByeReason.toString());
    this.factory.stamp(bye);
    // The BYE gets `endWait` to be answered; then the call ends anyway and the transaction is left to time out.
    const limit = this.timer(this.timers.endWait, async () => {
      if (this.state === 'terminated') return;
      this.log.warning(() => `no answer to BYE in ${this.timers.endWait} ms, ending the call`);
      await this.terminate(this.reasonAfterBye(reason));
    });
    void (async () => {
      try {
        const result = await this.sender.send(bye);
        this.dialog?.syncLocalCSeq(result.request.cseq?.number ?? 0);
      } catch (error) {
        if (this.state !== 'terminated') this.log.warning(() => `BYE failed: ${String(error)}`);
      }
      await this.terminate(this.reasonAfterBye(reason));
    })();
    await this.waitUntilTerminated();
    limit.cancel();
  }

  /** The BYE of a cancel that the answer crossed ends the call as that cancel does now: the user may have hung up since. */
  private reasonAfterBye(reason: SIPEndReason): SIPEndReason {
    return this.cancelRequested ? this.pendingCancelOutcome : reason;
  }

  // MARK: re-INVITE

  async reinvite(offer: string): Promise<string> {
    if (this.state !== 'confirmed' || !this.dialog) throw SIPError.invalidState('re-INVITE requires a confirmed dialog');
    await this.acquireReinviteSlot();
    try {
      let glareRetries = 0;
      for (;;) {
        const dialog = this.dialog;
        if (this.state !== 'confirmed' || !dialog) throw SIPError.invalidState('dialog ended');
        const request = dialog.makeRequest(Method.INVITE);
        request.headers.add('Contact', this.factory.contact.toString());
        request.headers.add('Allow', SIPCallSessionAllow);
        request.setBody(offer, 'application/sdp');
        this.factory.stamp(request);
        let result;
        try {
          result = await this.sender.send(request);
        } catch (error) {
          if (error instanceof SIPError && error.kind === 'timeout') {
            await this.terminate({ kind: 'failed', error });
            throw error;
          }
          // A rejected token is final for the call, as on the initial INVITE: there is nothing to retry with.
          if (error instanceof SIPError && error.kind === 'unauthorized') {
            await this.terminate({ kind: 'failed', error });
          }
          throw error;
        }
        this.dialog?.syncLocalCSeq(result.request.cseq?.number ?? 0);
        const response = result.response;
        const status = response.statusCode;
        if (status >= 200 && status < 300) {
          this.dialog?.updateRemoteTarget(response.contacts);
          await this.sendAck(response);
          return response.body ?? '';
        }
        if (status === 491) {
          glareRetries += 1;
          if (glareRetries > SIPCallSession.glareRetryLimit) {
            throw SIPError.rejected(491, response.reasonPhrase, response.headers);
          }
          // This UA created the Call-ID, so RFC 3261 §14.1 gives it 2.1–4 s.
          await this.clock.sleep(Math.floor(this.random.double(2.1, 4.0) * 1000));
          continue;
        }
        const error = SIPError.rejected(status, response.reasonPhrase, response.headers);
        if (status === 481 || status === 408) await this.terminate({ kind: 'failed', error });
        throw error;
      }
    } finally {
      this.releaseReinviteSlot();
    }
  }

  private acquireReinviteSlot(): Promise<void> {
    if (!this.outgoingReinviteInFlight) {
      this.outgoingReinviteInFlight = true;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.reinviteWaiters.push(resolve));
  }

  private releaseReinviteSlot(): void {
    const next = this.reinviteWaiters.shift();
    if (next) next(); // the slot passes to the next waiter and stays taken
    else this.outgoingReinviteInFlight = false;
  }

  /**
   * Incoming re-INVITE: the delegate's answer is awaited on its own so the UA receive loop is not blocked while the
   * media layer negotiates.
   */
  private async handleIncomingReinvite(request: SIPRequest, id: ServerTransactionID): Promise<void> {
    if (this.state !== 'confirmed' || !this.dialog) {
      await this.reply(request, id, 481);
      return;
    }
    if (this.outgoingReinviteInFlight || this.pendingIncomingReinvite) {
      await this.reply(request, id, 491);
      return;
    }
    const offer = request.body;
    if (offer === undefined) {
      await this.reply(request, id, 488);
      return;
    }
    this.pendingIncomingReinvite = id;
    this.answerIncomingReinvite(request, id, offer).catch((error: unknown) =>
      this.log.error(() => `re-INVITE answer failed: ${String(error)}`),
    );
  }

  private async answerIncomingReinvite(request: SIPRequest, id: ServerTransactionID, offer: string): Promise<void> {
    try {
      const answer = await this.delegate.didReceiveOffer(this, offer);
      if (this.state !== 'confirmed') {
        await this.reply(request, id, 487); // the call ended while the answer was being made
        return;
      }
      const ok = SIPResponse.to(request, 200);
      ok.headers.add('Contact', this.factory.contact.toString());
      ok.headers.add('Allow', SIPCallSessionAllow);
      ok.setBody(answer, 'application/sdp');
      await this.transactions.respond(ok, id);
      this.dialog?.updateRemoteTarget(request.contacts);
      this.ackWaitTimer?.cancel();
      this.ackWaitTimer = this.timer(this.timers.timerH, () => this.ackTimedOut());
    } catch (error) {
      if (error instanceof SIPError && error.kind === 'invalidState') {
        // The media layer has a local offer in flight: glare, retry later (RFC 3261 §14.2).
        this.log.info(() => `re-INVITE deferred with 491: ${error.message}`);
        await this.reply(request, id, 491);
      } else {
        this.log.warning(() => `re-INVITE rejected: ${String(error)}`);
        await this.reply(request, id, 488);
      }
    } finally {
      this.pendingIncomingReinvite = undefined;
    }
  }

  private async ackTimedOut(): Promise<void> {
    if (this.state !== 'confirmed') return;
    this.log.warning(() => 'no ACK for re-INVITE 200 OK, ending call');
    await this.sendByeAndTerminate({ kind: 'failed', error: SIPError.timeout() });
  }

  // MARK: Redirects

  private async handleRedirect(response: SIPResponse, request: SIPRequest): Promise<boolean> {
    const candidates = response.contacts.filter((c) => c.uri.scheme === 'sip' || c.uri.scheme === 'sips');
    const target = candidates.find((c) => !this.visitedTargets.has(c.uri.toString()));
    if (this.state === 'cancelling') {
      // The caller gave up: do not start another INVITE (it would also leave `cancelling` for `calling`).
      await this.failInvite(SIPError.redirected(response.contacts));
      return false;
    }
    if (!this.configuration.followRedirects || this.redirectHops >= SIPCallSession.maxRedirects || !target) {
      await this.failInvite(SIPError.redirected(response.contacts));
      return false;
    }
    this.redirectHops += 1;
    this.visitedTargets.add(target.uri.toString());
    let next = request.clone();
    next.uri = target.uri.clone();
    const to = new NameAddr({ uri: target.uri.clone() });
    to.uri.parameters = new SIPParameters();
    to.uri.headers = {};
    next.headers.set('To', to.toString());
    next = this.factory.bumpCSeq(this.factory.withFreshBranch(next));
    this.currentInvite = next;
    this.dialog = undefined;
    this.earlyAnswerDelivered = false;
    this.log.info(() => `following ${response.statusCode} redirect to ${target.uri.toString()} (hop ${this.redirectHops})`);
    this.setState('calling');
    return true;
  }

  // MARK: Helpers

  /** A method, not a `=== 'terminated'` test: the compiler narrows `state` across the awaits and would reject it. */
  private isTerminated(): boolean {
    return this.state === 'terminated';
  }

  private setState(state: SIPCallState): void {
    // `terminated` is final: a late transition (a BYE that arrived inside `await sendAck`) must not revive the call.
    if (this.state === state || this.state === 'terminated') return;
    this.state = state;
    this.events.emit({ type: 'stateChanged', state });
  }

  private timer(ms: number, action: () => void | Promise<void>): Timer {
    return new Timer(this.clock, ms, action, (error) => this.log.error(() => `timer action failed: ${String(error)}`));
  }
}

const SIPCallSessionAllow = 'INVITE, ACK, CANCEL, BYE, OPTIONS';
