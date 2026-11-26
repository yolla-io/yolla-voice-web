//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import type { RequestSender } from '../auth/request-sender';
import { type Clock, MAX_TIMEOUT_MS, Timer } from '../../common/clock';
import { SIPError } from '../error';
import { type Logger, ComponentLogger } from '../logger';
import type { SIPResponse } from '../message/message';
import type { SIPURI } from '../message/uri';
import type { SIPConfiguration } from './configuration';
import type { RequestFactory } from './request-factory';

export type SIPRegistrationState =
  | { kind: 'unregistered' }
  | { kind: 'registering' }
  | { kind: 'registered'; expires: number }
  | { kind: 'failed'; error: SIPError };

interface Waiter {
  resolve: () => void;
  reject: (error: unknown) => void;
}

/** REGISTER with refresh, 423 handling, retry backoff and un-REGISTER on stop. */
export class Registration {
  private readonly callID: string;
  private cseq = 0;
  private active = false;
  private inFlight = false;
  private reregisterAfterInFlight = false;
  private refreshTimer: Timer | undefined;
  private retryTimer: Timer | undefined;
  private failures = 0;
  private waiters = new Set<Waiter>();
  private readonly log: ComponentLogger;
  state: SIPRegistrationState = { kind: 'unregistered' };

  constructor(
    private readonly factory: RequestFactory,
    private readonly sender: RequestSender,
    private readonly clock: Clock,
    private readonly configuration: SIPConfiguration,
    logger: Logger,
    private readonly onStateChange: (state: SIPRegistrationState) => void,
  ) {
    this.callID = factory.newCallID();
    this.log = new ComponentLogger(logger, 'Registration');
  }

  get isActive(): boolean {
    return this.active;
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.registerNow();
  }

  /** Called by the UA when the transport (re)connects: binds the registration to the new connection. */
  transportDidConnect(): void {
    if (!this.active) return;
    if (this.inFlight) {
      this.reregisterAfterInFlight = true;
      return;
    }
    this.refreshTimer?.cancel();
    this.refreshTimer = undefined;
    this.retryTimer?.cancel();
    this.retryTimer = undefined;
    this.registerNow();
  }

  async stop(): Promise<void> {
    if (!this.active) return;
    this.active = false;
    this.refreshTimer?.cancel();
    this.refreshTimer = undefined;
    this.retryTimer?.cancel();
    this.retryTimer = undefined;
    if (this.state.kind === 'registered') {
      this.cseq += 1;
      const request = this.factory.register(this.callID, this.cseq, 0);
      const done = this.sender.send(request).then(
        () => {},
        () => {},
      );
      const limit = new AbortController();
      await Promise.race([done, this.clock.sleep(2000, limit.signal).catch(() => {})]);
      limit.abort();
    }
    this.setState({ kind: 'unregistered' });
  }

  /**
   * Resolves once the user is registered; rejects with the error of a REGISTER that failed, or `cancelled` when the
   * registration is stopped or `signal` aborts. A caller that arrives after a failure waits for the retry's outcome.
   */
  waitUntilRegistered(signal?: AbortSignal): Promise<void> {
    if (this.state.kind === 'registered') return Promise.resolve();
    if (signal?.aborted) return Promise.reject(SIPError.cancelled());
    return new Promise<void>((resolve, reject) => {
      // The listener is removed when the wait settles, or a long-lived `signal` would keep one per call.
      const onAbort = (): void => {
        if (this.waiters.delete(waiter)) reject(SIPError.cancelled());
      };
      const waiter: Waiter = {
        resolve: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
        reject: (error) => {
          signal?.removeEventListener('abort', onAbort);
          reject(error instanceof Error ? error : SIPError.transport(error));
        },
      };
      this.waiters.add(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private resumeWaiters(error?: unknown): void {
    const waiting = [...this.waiters];
    this.waiters.clear();
    for (const w of waiting) {
      if (error === undefined) w.resolve();
      else w.reject(error);
    }
  }

  private registerNow(): void {
    if (this.inFlight) return;
    this.inFlight = true;
    this.perform(this.configuration.registerExpires).catch((error: unknown) => {
      this.log.error(() => `REGISTER loop failed: ${String(error)}`);
      this.finishInFlight();
    });
  }

  private async perform(expires: number): Promise<void> {
    this.setState({ kind: 'registering' });
    this.cseq += 1;
    const request = this.factory.register(this.callID, this.cseq, expires);
    try {
      const result = await this.sender.send(request);
      const n = result.request.cseq?.number;
      if (n !== undefined) this.cseq = Math.max(this.cseq, n);
      const response = result.response;
      if (response.statusCode >= 200 && response.statusCode < 300) {
        const effective = Registration.effectiveExpires(response, expires, this.factory.contact.uri);
        this.failures = 0;
        if (this.active) {
          this.setState({ kind: 'registered', expires: effective });
          this.scheduleRefresh(effective);
        }
      } else if (response.statusCode === 423) {
        const minExpires = response.headers.get('Min-Expires');
        const min = minExpires !== undefined && /^\d+$/.test(minExpires.trim()) ? Number(minExpires) : undefined;
        // Not after stop(): the un-REGISTER is the last request this registration sends.
        if (min !== undefined && min > expires && this.active) {
          await this.perform(min);
          return;
        }
        this.handleFailure(SIPError.rejected(423, response.reasonPhrase, response.headers));
      } else {
        this.handleFailure(SIPError.rejected(response.statusCode, response.reasonPhrase, response.headers));
      }
    } catch (error) {
      this.handleFailure(error instanceof SIPError ? error : SIPError.transport(error));
    }
    this.finishInFlight();
  }

  private finishInFlight(): void {
    this.inFlight = false;
    if (this.reregisterAfterInFlight && this.active) {
      this.reregisterAfterInFlight = false;
      this.refreshTimer?.cancel();
      this.refreshTimer = undefined;
      this.retryTimer?.cancel();
      this.retryTimer = undefined;
      this.registerNow();
    }
  }

  private handleFailure(error: SIPError): void {
    if (!this.active) return;
    this.failures += 1;
    this.log.warning(() => `REGISTER failed (${this.failures}): ${error.message}`);
    this.setState({ kind: 'failed', error });
    this.retryTimer = new Timer(this.clock, Registration.retryDelay(this.failures), () => this.registerNow());
  }

  private scheduleRefresh(expires: number): void {
    this.refreshTimer?.cancel();
    this.refreshTimer = new Timer(this.clock, Registration.refreshDelay(expires), () => this.registerNow());
  }

  private setState(state: SIPRegistrationState): void {
    this.state = state;
    switch (state.kind) {
      case 'registered':
        this.resumeWaiters();
        break;
      case 'failed':
        this.resumeWaiters(state.error);
        break;
      case 'unregistered':
        this.resumeWaiters(SIPError.cancelled());
        break;
      case 'registering':
        break;
    }
    this.onStateChange(state);
  }

  // MARK: Pure helpers

  static effectiveExpires(response: SIPResponse, requested: number, contact: SIPURI): number {
    const match = response.contacts.find((c) => c.uri.user === contact.user && c.uri.host === contact.host);
    const granted = match?.expires ?? response.expires ?? requested;
    // `expires <= 0` in a 2xx means the registrar granted no lease (the binding is removed or the value is garbage):
    // keep the requested lease instead of refreshing in a tight loop.
    return granted > 0 ? granted : requested;
  }

  /**
   * Refresh 10 % before expiry, but at least 5 s before; clamped to `[5 s, 2^31 - 1 ms]`, the largest delay
   * `setTimeout` can express (an `expires` of 30 days would otherwise overflow it into an immediate refresh loop).
   * Returns milliseconds.
   */
  static refreshDelay(expires: number): number {
    const lead = Math.max(5, Math.floor(expires / 10));
    const ms = (expires - lead) * 1000;
    return Math.min(MAX_TIMEOUT_MS, Math.max(5000, Number.isFinite(ms) ? ms : 5000));
  }

  /** 5, 10, 20, 40, 60, 60, … seconds; returns milliseconds. */
  static retryDelay(failures: number): number {
    return Math.min(60, 5 * 2 ** Math.max(0, failures - 1)) * 1000;
  }
}
