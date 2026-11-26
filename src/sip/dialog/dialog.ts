//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { SIPError } from '../error';
import type { SIPURI } from '../message/uri';
import { CSeq, NameAddr } from '../message/uri';
import type { SIPResponse } from '../message/message';
import { MAX_FORWARDS, type SIPMethod, SIPRequest } from '../message/message';

type DialogState = 'early' | 'confirmed' | 'terminated';

/** A dialog as seen by the UAC (RFC 3261 §12). */
export class SIPDialog {
  readonly callID: string;
  readonly localTag: string;
  readonly remoteTag: string;
  localCSeq: number;
  remoteCSeq: number | undefined;
  readonly localURI: NameAddr;
  readonly remoteURI: NameAddr;
  remoteTarget: SIPURI;
  routeSet: SIPURI[];
  state: DialogState;

  constructor(request: SIPRequest, response: SIPResponse) {
    const callID = request.callID;
    const from = request.from;
    const to = response.to;
    const cseq = request.cseq;
    const localTag = from?.tag;
    const remoteTag = to?.tag;
    if (callID === undefined || !from || !to || localTag === undefined || remoteTag === undefined || !cseq) {
      throw SIPError.parse('cannot create dialog: missing Call-ID, tags or CSeq');
    }
    from.tag = undefined;
    to.tag = undefined;
    this.callID = callID;
    this.localTag = localTag;
    this.remoteTag = remoteTag;
    this.localURI = from;
    this.remoteURI = to;
    this.localCSeq = cseq.number;
    this.remoteTarget = response.contacts[0]?.uri ?? request.uri.clone();
    this.routeSet = [...response.recordRoutes].reverse().map((r) => r.uri);
    this.state = response.isSuccess ? 'confirmed' : 'early';
  }

  confirm(response: SIPResponse): void {
    // RFC 3261 §13.2.2.4: the 2xx's Record-Route defines the route set, even when an early dialog had one.
    this.routeSet = [...response.recordRoutes].reverse().map((r) => r.uri);
    this.updateRemoteTarget(response.contacts);
    this.state = 'confirmed';
  }

  updateRemoteTarget(contacts: NameAddr[]): void {
    const first = contacts[0];
    if (first) this.remoteTarget = first.uri;
  }

  terminate(): void {
    this.state = 'terminated';
  }

  syncLocalCSeq(number: number): void {
    this.localCSeq = Math.max(this.localCSeq, number);
  }

  /** RFC 3261 §12.2.2: reject requests whose CSeq is lower than the last one seen. */
  acceptRemoteCSeq(number: number): boolean {
    if (this.remoteCSeq !== undefined && number < this.remoteCSeq) return false;
    this.remoteCSeq = number;
    return true;
  }

  /** An in-dialog request without transport headers (RFC 3261 §12.2.1.1); stamp it with `RequestFactory.stamp`. */
  makeRequest(method: SIPMethod, cseq?: number): SIPRequest {
    let number: number;
    if (cseq !== undefined) number = cseq;
    else {
      this.localCSeq += 1;
      number = this.localCSeq;
    }
    let uri = this.remoteTarget;
    let routes = this.routeSet;
    const first = this.routeSet[0];
    if (first && !first.parameters.has('lr')) {
      uri = first;
      routes = [...this.routeSet.slice(1), this.remoteTarget];
    }
    const r = new SIPRequest(method, uri.clone());
    for (const route of routes) r.headers.add('Route', new NameAddr({ uri: route }).toString());
    const to = this.remoteURI.clone();
    to.tag = this.remoteTag;
    const from = this.localURI.clone();
    from.tag = this.localTag;
    r.headers.add('To', to.toString());
    r.headers.add('From', from.toString());
    r.headers.add('Call-ID', this.callID);
    r.headers.add('CSeq', new CSeq(number, method).toString());
    r.headers.add('Max-Forwards', MAX_FORWARDS);
    return r;
  }

  matchesRequest(request: SIPRequest): boolean {
    return request.callID === this.callID && request.to?.tag === this.localTag && request.from?.tag === this.remoteTag;
  }

  matchesResponse(response: SIPResponse): boolean {
    return response.callID === this.callID && response.from?.tag === this.localTag && response.to?.tag === this.remoteTag;
  }
}

