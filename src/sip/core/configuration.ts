//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

export interface SIPConfiguration {
  wssURL: string;
  domain: string;
  user: string;
  displayName?: string | undefined;
  /** Constant for the life of the user agent, sent as `Authorization: Bearer` on every request except CANCEL and ACK. */
  bearerToken: string;
  userAgent: string;
  /** Register before calls (`REGISTER` first, `INVITE` after its `200 OK`). Default `true`. */
  register: boolean;
  /** Seconds. */
  registerExpires: number;
  /**
   * CRLFCRLF keepalive ping interval, milliseconds; `0` (default) disables it. Browsers cannot send WebSocket ping
   * frames, so this is the RFC 5626 §4.4.1 ping that only a server answering it with a CRLF pong supports; enable it
   * only against such a gateway. Any inbound frame counts as proof of life; two silent intervals drop the connection.
   */
  keepaliveInterval: number;
  /** Milliseconds. */
  inviteTimeout: number;
  followRedirects: boolean;
  /** Stable per-installation id for `+sip.instance` (RFC 5626); `undefined` generates one per user agent. */
  instanceID?: string | undefined;
}

export function makeConfiguration(
  required: Pick<SIPConfiguration, 'wssURL' | 'domain' | 'user' | 'bearerToken' | 'userAgent'> & Partial<SIPConfiguration>,
): SIPConfiguration {
  return {
    register: true,
    registerExpires: 600,
    keepaliveInterval: 0,
    inviteTimeout: 90_000,
    followRedirects: true,
    ...required,
  };
}
