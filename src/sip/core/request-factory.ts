//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { SIPParameters } from '../message/params';
import { MAX_FORWARDS, Method, SIPRequest } from '../message/message';
import { CSeq, NameAddr, SIPURI, Via } from '../message/uri';
import type { RandomSource } from '../random';
import type { SIPConfiguration } from './configuration';
import type { SIPHeader } from '../message/headers';

/** Builds the requests of the user agent; the wire shape matches the iOS `RequestFactory`. */
export class RequestFactory {
  static readonly allow = 'INVITE, ACK, CANCEL, BYE, OPTIONS';

  constructor(
    readonly configuration: SIPConfiguration,
    readonly instanceHost: string,
    readonly instanceID: string,
    readonly random: RandomSource,
  ) {}

  get aor(): SIPURI {
    return new SIPURI({ user: this.configuration.user, host: this.configuration.domain });
  }

  get localAddress(): NameAddr {
    return new NameAddr({ displayName: this.configuration.displayName, uri: this.aor });
  }

  get contact(): NameAddr {
    const uri = new SIPURI({ user: this.configuration.user, host: this.instanceHost });
    uri.parameters.set('transport', 'ws');
    return new NameAddr({ uri });
  }

  /** `Contact` with `+sip.instance` (RFC 5626): the gateway reads the device id from it on REGISTER and INVITE. */
  get instanceContact(): NameAddr {
    const c = this.contact;
    c.parameters.set('+sip.instance', `"<urn:uuid:${this.instanceID.toLowerCase()}>"`);
    return c;
  }

  newBranch(): string {
    return 'z9hG4bK' + this.random.token(12);
  }
  newTag(): string {
    return this.random.token(10);
  }
  newCallID(): string {
    return this.random.token(16) + '@' + this.instanceHost;
  }

  via(): Via {
    return new Via({
      transport: 'WSS',
      host: this.instanceHost,
      parameters: new SIPParameters([{ name: 'branch', value: this.newBranch() }]),
    });
  }

  /** Adds transport-level headers (fresh top Via, Max-Forwards, User-Agent) to a request. */
  stamp(request: SIPRequest): void {
    request.headers.remove('Via');
    request.headers.items.unshift({ name: 'Via', value: this.via().toString() });
    if (!request.headers.has('Max-Forwards')) request.headers.add('Max-Forwards', MAX_FORWARDS);
    request.headers.set('User-Agent', this.configuration.userAgent);
  }

  withFreshBranch(request: SIPRequest): SIPRequest {
    const copy = request.clone();
    copy.headers.set('Via', this.via().toString());
    return copy;
  }

  bumpCSeq(request: SIPRequest): SIPRequest {
    const copy = request.clone();
    const cseq = request.cseq;
    if (cseq) copy.headers.set('CSeq', new CSeq(cseq.number + 1, cseq.method).toString());
    return copy;
  }

  register(callID: string, cseq: number, expires: number): SIPRequest {
    const r = new SIPRequest(Method.REGISTER, new SIPURI({ host: this.configuration.domain }));
    this.stamp(r);
    r.headers.add('To', this.localAddress.toString());
    const from = this.localAddress;
    from.tag = this.newTag();
    r.headers.add('From', from.toString());
    r.headers.add('Call-ID', callID);
    r.headers.add('CSeq', new CSeq(cseq, Method.REGISTER).toString());
    const c = this.instanceContact;
    c.parameters.set('expires', String(expires));
    r.headers.add('Contact', c.toString());
    r.headers.add('Expires', String(expires));
    r.headers.add('Allow', RequestFactory.allow);
    return r;
  }

  invite(args: {
    to: SIPURI;
    from: NameAddr;
    callID: string;
    localTag: string;
    cseq: number;
    offer: string;
    extraHeaders: SIPHeader[];
  }): SIPRequest {
    const r = new SIPRequest(Method.INVITE, args.to.clone());
    this.stamp(r);
    const toAddr = new NameAddr({ uri: args.to.clone() });
    toAddr.uri.parameters = new SIPParameters();
    toAddr.uri.headers = {};
    r.headers.add('To', toAddr.toString());
    const from = args.from.clone();
    from.tag = args.localTag;
    r.headers.add('From', from.toString());
    r.headers.add('Call-ID', args.callID);
    r.headers.add('CSeq', new CSeq(args.cseq, Method.INVITE).toString());
    r.headers.add('Contact', this.instanceContact.toString());
    r.headers.add('Allow', RequestFactory.allow);
    for (const h of args.extraHeaders) r.headers.add(h.name, h.value);
    r.setBody(args.offer, 'application/sdp');
    return r;
  }

  /** CANCEL per RFC 3261 §9.1: same Request-URI, Call-ID, To, From, CSeq number, top Via and Route as the INVITE. */
  cancel(invite: SIPRequest): SIPRequest {
    const c = new SIPRequest(Method.CANCEL, invite.uri.clone());
    for (const name of ['Via', 'To', 'From', 'Call-ID']) {
      const v = invite.headers.get(name);
      if (v !== undefined) c.headers.add(name, v);
    }
    for (const route of invite.headers.all('Route')) c.headers.add('Route', route);
    const cseq = invite.cseq;
    if (cseq) c.headers.add('CSeq', new CSeq(cseq.number, Method.CANCEL).toString());
    c.headers.add('Max-Forwards', MAX_FORWARDS);
    c.headers.add('User-Agent', this.configuration.userAgent);
    return c;
  }
}

