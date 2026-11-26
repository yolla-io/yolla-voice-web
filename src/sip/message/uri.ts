//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { SIPError } from '../error';
import { SIPParameters, indexOutsideQuotes } from './params';

export class SIPURI {
  scheme: string;
  user: string | undefined;
  host: string;
  port: number | undefined;
  parameters: SIPParameters;
  headers: Record<string, string>;

  constructor(init: {
    scheme?: string;
    user?: string | undefined;
    host: string;
    port?: number | undefined;
    parameters?: SIPParameters;
    headers?: Record<string, string>;
  }) {
    this.scheme = init.scheme ?? 'sip';
    this.user = init.user;
    this.host = init.host;
    this.port = init.port;
    this.parameters = init.parameters ?? new SIPParameters();
    this.headers = init.headers ?? {};
  }

  clone(): SIPURI {
    return new SIPURI({
      scheme: this.scheme,
      user: this.user,
      host: this.host,
      port: this.port,
      parameters: this.parameters.clone(),
      headers: { ...this.headers },
    });
  }

  static parse(text: string): SIPURI {
    let s = text.trim();
    const colon = s.indexOf(':');
    if (colon < 0) throw SIPError.parse(`URI without scheme: ${text}`);
    const scheme = s.slice(0, colon).toLowerCase();
    if (scheme !== 'sip' && scheme !== 'sips') throw SIPError.parse(`unsupported URI scheme: ${scheme}`);
    s = s.slice(colon + 1);

    const headers: Record<string, string> = {};
    const q = s.indexOf('?');
    if (q >= 0) {
      for (const pair of s.slice(q + 1).split('&')) {
        if (pair === '') continue;
        const eq = pair.indexOf('=');
        if (eq >= 0) headers[pair.slice(0, eq)] = pair.slice(eq + 1);
        else headers[pair] = '';
      }
      s = s.slice(0, q);
    }

    // The `@` comes first: a user part may hold `;` (`+1234;phone-context=example.com`, RFC 3966 in a SIP URI), so
    // only what follows the `@` carries URI parameters.
    let user: string | undefined;
    const at = s.indexOf('@');
    if (at >= 0) {
      const userinfo = s.slice(0, at);
      const c = userinfo.indexOf(':');
      user = c >= 0 ? userinfo.slice(0, c) : userinfo;
      s = s.slice(at + 1);
    }

    let parameters = new SIPParameters();
    const semi = s.indexOf(';');
    if (semi >= 0) {
      parameters = SIPParameters.parse(s.slice(semi + 1));
      s = s.slice(0, semi);
    }

    let host = s;
    let port: number | undefined;
    if (host.startsWith('[')) {
      const close = host.indexOf(']');
      if (close < 0) throw SIPError.parse('bad IPv6 host');
      const rest = host.slice(close + 1);
      if (rest.startsWith(':')) port = parseURIPort(rest.slice(1), text);
      else if (rest !== '') throw SIPError.parse(`bad IPv6 host: ${text}`);
      host = host.slice(0, close + 1);
    } else {
      const c = host.indexOf(':');
      if (c >= 0) {
        port = parseURIPort(host.slice(c + 1), text);
        host = host.slice(0, c);
      }
    }
    if (host === '') throw SIPError.parse(`URI without host: ${text}`);
    return new SIPURI({ scheme, user, host, port, parameters, headers });
  }

  toString(): string {
    let s = `${this.scheme}:`;
    if (this.user !== undefined) s += `${this.user}@`;
    s += this.host;
    if (this.port !== undefined) s += `:${this.port}`;
    s += this.parameters.toString();
    const keys = Object.keys(this.headers).sort();
    if (keys.length > 0) s += '?' + keys.map((k) => `${k}=${this.headers[k]}`).join('&');
    return s;
  }
}

/** A URI port must be 1-5 digits and at most 65535; anything else is a parse error, not a silently dropped port. */
function parseURIPort(text: string, uri: string): number {
  const port = parsePort(text);
  if (port === undefined || port > 65535) throw SIPError.parse(`bad port in URI: ${uri}`);
  return port;
}

function parsePort(text: string): number | undefined {
  return /^\d+$/.test(text) ? Number(text) : undefined;
}

export class NameAddr {
  displayName: string | undefined;
  uri: SIPURI;
  parameters: SIPParameters;

  constructor(init: { displayName?: string | undefined; uri: SIPURI; parameters?: SIPParameters }) {
    this.displayName = init.displayName;
    this.uri = init.uri;
    this.parameters = init.parameters ?? new SIPParameters();
  }

  clone(): NameAddr {
    return new NameAddr({ displayName: this.displayName, uri: this.uri.clone(), parameters: this.parameters.clone() });
  }

  get tag(): string | undefined {
    return this.parameters.value('tag');
  }
  set tag(value: string | undefined) {
    if (value !== undefined) this.parameters.set('tag', value);
    else this.parameters.remove('tag');
  }

  get expires(): number | undefined {
    const v = this.parameters.value('expires');
    return v !== undefined && /^-?\d+$/.test(v) ? Number(v) : undefined;
  }

  /** Parses `"Name" <uri>;params`, `Name <uri>;params`, `<uri>;params` or `uri;params`. */
  static parse(text: string): NameAddr {
    const s = text.trim();
    const open = indexOutsideQuotes(s, '<'); // a display name may contain `<`: `"a<b" <sip:x@y>`
    if (open >= 0) {
      const close = s.indexOf('>', open);
      if (close < 0) throw SIPError.parse(`unterminated name-addr: ${text}`);
      let display = s.slice(0, open).trim();
      if (display.length >= 2 && display.startsWith('"') && display.endsWith('"')) {
        display = display.slice(1, -1).replace(/\\(.)/g, '$1');
      }
      const uri = SIPURI.parse(s.slice(open + 1, close));
      const rest = s.slice(close + 1).trim();
      const parameters = rest.startsWith(';') ? SIPParameters.parse(rest.slice(1)) : new SIPParameters();
      return new NameAddr({ displayName: display === '' ? undefined : display, uri, parameters });
    }
    // addr-spec form: everything after the first ';' is a header parameter (RFC 3261 §20.10)
    const semi = s.indexOf(';');
    if (semi >= 0) {
      return new NameAddr({ uri: SIPURI.parse(s.slice(0, semi)), parameters: SIPParameters.parse(s.slice(semi + 1)) });
    }
    return new NameAddr({ uri: SIPURI.parse(s) });
  }

  toString(): string {
    let out = '';
    if (this.displayName !== undefined) out += `"${this.displayName.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}" `;
    out += `<${this.uri.toString()}>`;
    out += this.parameters.toString();
    return out;
  }
}

export class Via {
  transport: string;
  host: string;
  port: number | undefined;
  parameters: SIPParameters;

  constructor(init: { transport: string; host: string; port?: number | undefined; parameters?: SIPParameters }) {
    this.transport = init.transport;
    this.host = init.host;
    this.port = init.port;
    this.parameters = init.parameters ?? new SIPParameters();
  }

  get branch(): string | undefined {
    return this.parameters.value('branch');
  }

  static parse(text: string): Via {
    const s = text.trim();
    if (!s.toUpperCase().startsWith('SIP/2.0/')) throw SIPError.parse(`bad Via: ${text}`);
    const afterProto = s.slice('SIP/2.0/'.length);
    const space = afterProto.search(/[ \t]/);
    if (space < 0) throw SIPError.parse(`bad Via: ${text}`);
    const transport = afterProto.slice(0, space).toUpperCase();
    let rest = afterProto.slice(space).trim();
    let parameters = new SIPParameters();
    const semi = rest.indexOf(';');
    if (semi >= 0) {
      parameters = SIPParameters.parse(rest.slice(semi + 1));
      rest = rest.slice(0, semi);
    }
    let host = rest;
    let port: number | undefined;
    if (host.startsWith('[')) {
      const close = host.indexOf(']');
      if (close < 0) throw SIPError.parse('bad Via host');
      const tail = host.slice(close + 1);
      if (tail.startsWith(':')) port = parsePort(tail.slice(1));
      host = host.slice(0, close + 1);
    } else {
      const c = host.indexOf(':');
      if (c >= 0) {
        port = parsePort(host.slice(c + 1));
        host = host.slice(0, c);
      }
    }
    if (host === '') throw SIPError.parse('bad Via host');
    return new Via({ transport, host, port, parameters });
  }

  toString(): string {
    let s = `SIP/2.0/${this.transport} ${this.host}`;
    if (this.port !== undefined) s += `:${this.port}`;
    return s + this.parameters.toString();
  }
}

export class CSeq {
  constructor(
    public number: number,
    public method: string,
  ) {}

  static parse(text: string): CSeq {
    const parts = text.split(/[ \t]+/).filter((p) => p !== '');
    const n = parts[0];
    const method = parts[1];
    if (parts.length !== 2 || n === undefined || method === undefined || !/^\d+$/.test(n)) {
      throw SIPError.parse(`bad CSeq: ${text}`);
    }
    return new CSeq(Number(n), method.toUpperCase());
  }

  toString(): string {
    return `${this.number} ${this.method}`;
  }
}
