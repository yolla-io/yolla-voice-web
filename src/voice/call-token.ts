//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import type { CallerID } from './types';
import * as Errors from './error-mapping';

/** The part of a call token the SDK reads: `jti`, `to`, `cli`. The signature and the other claims are not examined. */
export interface CallToken {
  readonly raw: string;
  /** `jti`: the call id; in platform mode also the SIP user (To and From of REGISTER, From of INVITE, Contact). */
  readonly id: string;
  /** `to`: the destination, exactly as the platform wrote it. */
  readonly to: string;
  /** `cli`: `anonymous` or the caller number, exactly as the platform wrote it. */
  readonly callerID: CallerID;
}

/** Reads the token the app passed to `connect`. Surrounding whitespace is trimmed. */
export function parseCallToken(input: unknown): CallToken {
  if (input === undefined || input === null) throw Errors.callTokenRequired();
  if (typeof input !== 'string') throw Errors.invalidToken('must be a string');
  const raw = input.trim();
  if (raw === '') throw Errors.callTokenRequired();
  const segments = raw.split('.');
  const [, payload] = segments;
  if (segments.length !== 3 || payload === undefined) throw Errors.invalidToken('not a JWT');
  const claims = decodePayload(payload);
  if (!claims) throw Errors.invalidToken('payload is not JSON');
  const jti = claims['jti'];
  if (typeof jti !== 'string' || jti === '') throw Errors.invalidToken('missing jti');
  const to = claims['to'];
  if (typeof to !== 'string' || to === '') throw Errors.invalidToken('missing to');
  const cli = claims['cli'];
  let callerID: CallerID;
  if (cli === undefined || cli === 'anonymous') callerID = { kind: 'anonymous' };
  else if (typeof cli === 'string' && cli !== '') callerID = { kind: 'verified', number: cli };
  else throw Errors.invalidToken('cli is not a string');
  return { raw, id: jti, to, callerID };
}

/** The JWT payload segment (base64url), decoded without verifying the signature. */
export function decodePayload(segment: string): Record<string, unknown> | undefined {
  try {
    let b64 = segment.replaceAll('-', '+').replaceAll('_', '/');
    while (b64.length % 4 !== 0) b64 += '=';
    const binary = atob(b64);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `text` can be the user part of a SIP URI without escaping. */
export function isURIUser(text: string): boolean {
  return /^[A-Za-z0-9\-_.!~*'()&=+$,]+$/.test(text);
}

/**
 * `jti` and `to` go into SIP URIs and headers unescaped: reject anything that is not a plain URI user, before any
 * network request or permission prompt.
 */
export function assertSIPUsers(token: CallToken): void {
  if (!isURIUser(token.id)) throw Errors.invalidToken('jti cannot be a SIP user');
  if (!isURIUser(token.to)) throw Errors.invalidToken('to cannot be a SIP user');
}
