//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { SIPError } from '../error';
import { SIPHeaders } from './headers';
import { SIPParameters } from './params';
import type { SIPURI} from './uri';
import { CSeq, NameAddr, Via } from './uri';

/** Max-Forwards of every request the SDK originates (RFC 3261 §8.1.1.4 recommends 70). */
export const MAX_FORWARDS = '70';

export const Method = {
  INVITE: 'INVITE',
  ACK: 'ACK',
  BYE: 'BYE',
  CANCEL: 'CANCEL',
  REGISTER: 'REGISTER',
  OPTIONS: 'OPTIONS',
  INFO: 'INFO',
  NOTIFY: 'NOTIFY',
  REFER: 'REFER',
  MESSAGE: 'MESSAGE',
  UPDATE: 'UPDATE',
  PRACK: 'PRACK',
} as const;

/** Upper-case method name; unknown methods are kept as written. */
export type SIPMethod = string;

abstract class SIPMessageBase {
  headers: SIPHeaders;
  body: string | undefined;

  protected constructor(headers: SIPHeaders, body: string | undefined) {
    this.headers = headers;
    this.body = body;
  }

  get callID(): string | undefined {
    return this.headers.get('Call-ID');
  }
  get cseq(): CSeq | undefined {
    return tryParse(this.headers.get('CSeq'), CSeq.parse);
  }
  get from(): NameAddr | undefined {
    return tryParse(this.headers.get('From'), NameAddr.parse);
  }
  get to(): NameAddr | undefined {
    return tryParse(this.headers.get('To'), NameAddr.parse);
  }
  get vias(): Via[] {
    return parseAll(this.headers.values('Via'), Via.parse);
  }
  get topVia(): Via | undefined {
    return this.vias[0];
  }
  get contacts(): NameAddr[] {
    return parseAll(this.headers.values('Contact'), NameAddr.parse);
  }
  get recordRoutes(): NameAddr[] {
    return parseAll(this.headers.values('Record-Route'), NameAddr.parse);
  }
  get expires(): number | undefined {
    const v = this.headers.get('Expires');
    return v !== undefined && /^-?\d+$/.test(v.trim()) ? Number(v) : undefined;
  }
  get contentType(): string | undefined {
    return this.headers.get('Content-Type');
  }

  setBody(text: string, contentType: string): void {
    this.body = text;
    this.headers.set('Content-Type', contentType);
  }
}

function tryParse<T>(value: string | undefined, parse: (s: string) => T): T | undefined {
  if (value === undefined) return undefined;
  try {
    return parse(value);
  } catch {
    return undefined;
  }
}

function parseAll<T>(values: string[], parse: (s: string) => T): T[] {
  const out: T[] = [];
  for (const v of values) {
    try {
      out.push(parse(v));
    } catch {
      /* skipped, like the iOS compactMap */
    }
  }
  return out;
}

export class SIPRequest extends SIPMessageBase {
  method: SIPMethod;
  uri: SIPURI;

  constructor(method: SIPMethod, uri: SIPURI, headers: SIPHeaders = new SIPHeaders(), body?: string) {
    super(headers, body);
    this.method = method;
    this.uri = uri;
  }

  clone(): SIPRequest {
    return new SIPRequest(this.method, this.uri.clone(), this.headers.clone(), this.body);
  }
}

const REASON_PHRASES: Record<number, string> = {
  100: 'Trying', 180: 'Ringing', 181: 'Call Is Being Forwarded', 182: 'Queued', 183: 'Session Progress', 200: 'OK',
  202: 'Accepted', 300: 'Multiple Choices', 301: 'Moved Permanently', 302: 'Moved Temporarily', 400: 'Bad Request',
  401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed',
  407: 'Proxy Authentication Required', 408: 'Request Timeout', 415: 'Unsupported Media Type', 420: 'Bad Extension',
  423: 'Interval Too Brief', 480: 'Temporarily Unavailable', 481: 'Call/Transaction Does Not Exist',
  486: 'Busy Here', 487: 'Request Terminated', 488: 'Not Acceptable Here', 491: 'Request Pending',
  500: 'Server Internal Error', 501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable',
  504: 'Server Time-out', 603: 'Decline',
};

export class SIPResponse extends SIPMessageBase {
  statusCode: number;
  reasonPhrase: string;

  constructor(statusCode: number, reasonPhrase: string, headers: SIPHeaders = new SIPHeaders(), body?: string) {
    super(headers, body);
    this.statusCode = statusCode;
    this.reasonPhrase = reasonPhrase;
  }

  /** A response to `request` copying its transaction/dialog identification headers (RFC 3261 §8.2.6.2). */
  static to(request: SIPRequest, status: number, options: { reason?: string | undefined; toTag?: string | undefined } = {}): SIPResponse {
    const h = new SIPHeaders();
    for (const via of request.headers.all('Via')) h.add('Via', via);
    if (status >= 200 && status < 300) for (const rr of request.headers.all('Record-Route')) h.add('Record-Route', rr);
    const from = request.headers.get('From');
    if (from !== undefined) h.add('From', from);
    const toRaw = request.headers.get('To');
    if (toRaw !== undefined) {
      let to: NameAddr | undefined;
      try {
        to = NameAddr.parse(toRaw);
      } catch {
        to = undefined;
      }
      if (options.toTag !== undefined && to && to.tag === undefined) {
        to.tag = options.toTag;
        h.add('To', to.toString());
      } else {
        h.add('To', toRaw);
      }
    }
    const callID = request.headers.get('Call-ID');
    if (callID !== undefined) h.add('Call-ID', callID);
    const cseq = request.headers.get('CSeq');
    if (cseq !== undefined) h.add('CSeq', cseq);
    return new SIPResponse(status, options.reason ?? SIPResponse.reasonPhraseFor(status), h);
  }

  get isProvisional(): boolean {
    return this.statusCode >= 100 && this.statusCode < 200;
  }
  get isFinal(): boolean {
    return this.statusCode >= 200;
  }
  get isSuccess(): boolean {
    return this.statusCode >= 200 && this.statusCode < 300;
  }

  static reasonPhraseFor(status: number): string {
    return REASON_PHRASES[status] ?? 'Unknown';
  }
}

export type SIPMessage = SIPRequest | SIPResponse;

export function isRequest(message: SIPMessage): message is SIPRequest {
  return message instanceof SIPRequest;
}

/** The `Reason` header (RFC 3326). */
export class SIPReason {
  constructor(
    public protocol = 'SIP',
    public cause?: number,
    public text?: string,
  ) {}

  static parse(text: string): SIPReason {
    const semi = text.indexOf(';');
    const head = (semi >= 0 ? text.slice(0, semi) : text).trim();
    if (head === '') throw SIPError.parse(`bad Reason: ${text}`);
    const reason = new SIPReason(head);
    if (semi >= 0) {
      const params = SIPParameters.parse(text.slice(semi + 1));
      const cause = params.value('cause');
      if (cause !== undefined && /^\d+$/.test(cause)) reason.cause = Number(cause);
      const t = params.value('text');
      if (t !== undefined) reason.text = t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
    }
    return reason;
  }

  toString(): string {
    let s = this.protocol;
    if (this.cause !== undefined) s += `;cause=${this.cause}`;
    if (this.text !== undefined) s += `;text="${this.text}"`;
    return s;
  }
}

/** Full message for trace logs with credentials replaced by `***`. */
export function redactedDescription(message: SIPMessage, serialize: (m: SIPMessage) => string): string {
  const copy = message instanceof SIPRequest ? message.clone() : cloneResponse(message);
  for (const name of ['Authorization', 'Proxy-Authorization']) {
    if (copy.headers.has(name)) copy.headers.set(name, '***');
  }
  return serialize(copy);
}

function cloneResponse(r: SIPResponse): SIPResponse {
  return new SIPResponse(r.statusCode, r.reasonPhrase, r.headers.clone(), r.body);
}
