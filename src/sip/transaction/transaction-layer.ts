//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import type { Clock } from '../../common/clock';
import { Timer } from '../../common/clock';
import { SIPError } from '../error';
import { type Logger, ComponentLogger } from '../logger';
import { CSeq } from '../message/uri';
import {
  MAX_FORWARDS, Method, type SIPMessage, SIPRequest, SIPResponse, redactedDescription,
} from '../message/message';
import { serializeSIP } from '../parser';
import type { SIPTimers } from '../timers';
import type { SIPTransport } from '../transport/transport';

export type SIPProvisionalHandler = (response: SIPResponse) => Promise<void> | void;

interface TransactionKey {
  branch: string;
  method: string;
}
const keyString = (k: TransactionKey): string => `${k.branch}|${k.method}`;

interface ClientTransaction {
  key: TransactionKey;
  request: SIPRequest;
  resolve: (response: SIPResponse) => void;
  reject: (error: unknown) => void;
  provisional: SIPProvisionalHandler | undefined;
  timer: Timer | undefined;
  isInvite: boolean;
}

interface ServerTransaction {
  key: TransactionKey;
  request: SIPRequest;
  state: 'proceeding' | 'completed' | 'terminated';
  lastResponse: SIPResponse | undefined;
  ackTimer: Timer | undefined;
}

export interface ServerTransactionID {
  readonly key: string;
}

type IncomingRequestOutcome =
  | { type: 'absorbed' }
  | { type: 'ack'; request: SIPRequest }
  | { type: 'new'; id: ServerTransactionID; request: SIPRequest };

/** Client and server transactions (RFC 3261 §17) for a reliable transport: no retransmissions. */
export class TransactionLayer {
  private readonly clients = new Map<string, ClientTransaction>();
  private readonly servers = new Map<string, ServerTransaction>();
  private readonly log: ComponentLogger;

  constructor(
    private readonly transport: SIPTransport,
    private readonly clock: Clock,
    private readonly timers: SIPTimers,
    logger: Logger,
  ) {
    this.log = new ComponentLogger(logger, 'TransactionLayer');
  }

  get activeClientCount(): number {
    return this.clients.size;
  }
  get activeServerCount(): number {
    return this.servers.size;
  }

  // MARK: Client side

  send(request: SIPRequest, provisional?: SIPProvisionalHandler): Promise<SIPResponse> {
    const branch = request.topVia?.branch;
    if (branch === undefined) return Promise.reject(SIPError.invalidState('request without Via branch'));
    const key: TransactionKey = { branch, method: request.method };
    const ks = keyString(key);
    if (this.clients.has(ks)) return Promise.reject(SIPError.invalidState(`duplicate transaction ${ks}`));
    // Registered before sending so a response that races the send completion still matches.
    return new Promise<SIPResponse>((resolve, reject) => {
      const tx: ClientTransaction = {
        key, request, resolve, reject, provisional, timer: undefined, isInvite: request.method === Method.INVITE,
      };
      this.clients.set(ks, tx);
      tx.timer = new Timer(this.clock, tx.isInvite ? this.timers.timerB : this.timers.timerF, () => this.timeout(ks));
      this.rawSend(request).catch((error: unknown) => this.fail(ks, error));
    });
  }

  private fail(ks: string, error: unknown): void {
    const tx = this.clients.get(ks);
    if (!tx) return;
    this.clients.delete(ks);
    tx.timer?.cancel();
    tx.reject(error instanceof SIPError ? error : SIPError.transport(error));
  }

  private timeout(ks: string): void {
    const tx = this.clients.get(ks);
    if (!tx) return;
    this.clients.delete(ks);
    tx.reject(SIPError.timeout());
  }

  sendStateless(request: SIPRequest): Promise<void> {
    return this.rawSend(request);
  }

  /** Returns whether the response belonged to a client transaction. */
  async receiveResponse(response: SIPResponse): Promise<boolean> {
    const branch = response.topVia?.branch;
    const cseq = response.cseq;
    if (branch === undefined || cseq === undefined) return false;
    const key: TransactionKey = { branch, method: cseq.method };
    const ks = keyString(key);
    const tx = this.clients.get(ks);
    if (!tx) {
      this.log.debug(() => `no client transaction for response ${response.statusCode} ${ks}`);
      return false;
    }
    if (response.isProvisional) {
      if (tx.isInvite) {
        // Timer B only runs in Calling; in Proceeding each provisional restarts Timer C.
        tx.timer?.cancel();
        tx.timer = new Timer(this.clock, this.timers.timerC, () => this.timeout(ks));
      }
      if (tx.provisional) await tx.provisional(response);
      return true;
    }
    tx.timer?.cancel();
    this.clients.delete(ks);
    if (tx.isInvite && !response.isSuccess) {
      const ack = TransactionLayer.makeAck(tx.request, response);
      try {
        await this.rawSend(ack);
      } catch (error) {
        this.log.warning(() => `failed to send ACK: ${String(error)}`);
      }
    }
    tx.resolve(response);
    return true;
  }

  transportDidDisconnect(error?: unknown): void {
    const pending = [...this.clients.values()];
    this.clients.clear();
    for (const tx of pending) {
      tx.timer?.cancel();
      tx.reject(SIPError.transport(error));
    }
    for (const st of this.servers.values()) st.ackTimer?.cancel();
    this.servers.clear();
  }

  /** Non-2xx ACK per RFC 3261 §17.1.1.3. */
  static makeAck(invite: SIPRequest, response: SIPResponse): SIPRequest {
    const ack = new SIPRequest(Method.ACK, invite.uri.clone());
    const via = invite.headers.get('Via');
    if (via !== undefined) ack.headers.add('Via', via);
    ack.headers.add('Max-Forwards', MAX_FORWARDS);
    for (const route of invite.headers.all('Route')) ack.headers.add('Route', route);
    const to = response.headers.get('To');
    if (to !== undefined) ack.headers.add('To', to);
    const from = invite.headers.get('From');
    if (from !== undefined) ack.headers.add('From', from);
    const callID = invite.headers.get('Call-ID');
    if (callID !== undefined) ack.headers.add('Call-ID', callID);
    const cseq = invite.cseq;
    if (cseq) ack.headers.add('CSeq', new CSeq(cseq.number, Method.ACK).toString());
    return ack;
  }

  // MARK: Server side

  async receiveRequest(request: SIPRequest): Promise<IncomingRequestOutcome> {
    const branch = request.topVia?.branch;
    if (branch === undefined) {
      this.log.warning(() => `dropping request without Via branch: ${request.method}`);
      return { type: 'absorbed' };
    }
    switch (request.method) {
      case Method.ACK: {
        const inviteKey = keyString({ branch, method: Method.INVITE });
        const st = this.servers.get(inviteKey);
        if (st && st.state === 'completed') {
          st.ackTimer?.cancel();
          st.state = 'terminated';
          this.servers.delete(inviteKey);
          return { type: 'absorbed' };
        }
        return { type: 'ack', request };
      }
      case Method.CANCEL: {
        const inviteKey = keyString({ branch, method: Method.INVITE });
        const invite = this.servers.get(inviteKey);
        if (!invite || invite.state !== 'proceeding') {
          return this.registerNew(request, { branch, method: Method.CANCEL });
        }
        await this.rawSend(SIPResponse.to(request, 200)).catch(() => {});
        const terminated = SIPResponse.to(invite.request, 487, { toTag: invite.lastResponse?.to?.tag });
        await this.respond(terminated, { key: inviteKey }).catch(() => {});
        return { type: 'absorbed' };
      }
      default: {
        const ks = keyString({ branch, method: request.method });
        const existing = this.servers.get(ks);
        if (existing) {
          if (existing.lastResponse) await this.rawSend(existing.lastResponse).catch(() => {});
          return { type: 'absorbed' };
        }
        return this.registerNew(request, { branch, method: request.method });
      }
    }
  }

  private registerNew(request: SIPRequest, key: TransactionKey): IncomingRequestOutcome {
    const ks = keyString(key);
    this.servers.set(ks, { key, request, state: 'proceeding', lastResponse: undefined, ackTimer: undefined });
    return { type: 'new', id: { key: ks }, request };
  }

  async respond(response: SIPResponse, id: ServerTransactionID): Promise<void> {
    const st = this.servers.get(id.key);
    if (!st) throw SIPError.invalidState(`no server transaction ${id.key}`);
    // Only a transaction that is still proceeding may answer: after a final response (the layer's own 487 for a
    // CANCEL, a 200 already sent) a second one would contradict the first on the wire.
    if (st.state !== 'proceeding') throw SIPError.invalidState(`server transaction ${id.key} is ${st.state}`);
    st.lastResponse = response;
    if (response.isFinal) {
      // The state moves before the send, so two concurrent `respond` calls cannot both send a final response.
      if (st.request.method === Method.INVITE && !response.isSuccess) {
        st.state = 'completed';
        st.ackTimer = new Timer(this.clock, this.timers.timerH, () => this.expireServer(id.key));
      } else {
        st.state = 'terminated';
        this.servers.delete(id.key);
      }
    }
    await this.rawSend(response);
  }

  private expireServer(ks: string): void {
    if (!this.servers.delete(ks)) return;
    this.log.warning(() => `no ACK for non-2xx response, transaction ${ks} expired`);
  }

  // MARK: Shared

  async rawSend(message: SIPMessage): Promise<void> {
    try {
      const wire = serializeSIP(message); // throws `parse` for a line break in a header or the start line
      this.log.trace(() => `→\n${redactedDescription(message, serializeSIP)}`);
      await this.transport.send(wire);
    } catch (error) {
      throw error instanceof SIPError ? error : SIPError.transport(error);
    }
  }
}
