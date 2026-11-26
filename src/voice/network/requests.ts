//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import type { ICEServer } from '../../media/types';
import type { APIClient } from './api-client';
import type { DeviceInfo } from './device-info';
import * as Errors from '../error-mapping';

export interface Gateway {
  /** Seconds the answer (and the TURN credentials in it) stay valid. */
  ttl: number;
  sip: { wssURL: string; domain: string; uri: string };
  iceServers: ICEServer[];
  /** The platform wants the SDK's log after every call (`POST /v1/logs`). */
  sendLogsAfterCall: boolean;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `wss:` with a host and no credentials; the SDK never signals over a clear-text socket (there is no exception). */
export function isSecureWebSocketURL(text: string): boolean {
  if (/[\s\u0000-\u001f]/.test(text)) return false;
  try {
    const url = new URL(text);
    if (url.hostname === '' || url.username !== '' || url.password !== '') return false;
    return url.protocol === 'wss:';
  } catch {
    return false;
  }
}

/** ICE servers from the gateway: STUN/TURN URLs only, and a bounded list (a browser throws on anything else). */
const MAX_ICE_SERVERS = 10;
const ICE_URL = /^(?:stun|turns?):[^\s]{1,512}$/i;

/** A host name or IP literal, optionally with a port; rejects whitespace, CR/LF and every character that could break a SIP header. */
export function isHost(text: string): boolean {
  return /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/.test(text);
}

export function decodeGateway(json: unknown): Gateway {
  if (!isObject(json) || typeof json['ttl'] !== 'number' || !isObject(json['sip'])) throw Errors.protocolError();
  const sip = json['sip'];
  const wssURL = sip['wssUrl'];
  const domain = sip['domain'];
  const uri = sip['uri'];
  if (typeof wssURL !== 'string' || typeof domain !== 'string' || typeof uri !== 'string') throw Errors.protocolError();
  if (!isSecureWebSocketURL(wssURL) || !isHost(domain)) throw Errors.protocolError();
  const rawServers = json['iceServers'] ?? [];
  if (!Array.isArray(rawServers) || rawServers.length > MAX_ICE_SERVERS) throw Errors.protocolError();
  const iceServers: ICEServer[] = rawServers.map((s: unknown) => {
    if (!isObject(s) || !Array.isArray(s['urls']) || s['urls'].length === 0 || s['urls'].length > MAX_ICE_SERVERS) throw Errors.protocolError();
    if (!s['urls'].every((u) => typeof u === 'string' && ICE_URL.test(u))) throw Errors.protocolError();
    return {
      urls: s['urls'],
      ...(typeof s['username'] === 'string' ? { username: s['username'] } : {}),
      ...(typeof s['credential'] === 'string' ? { credential: s['credential'] } : {}),
    };
  });
  return { ttl: json['ttl'], sip: { wssURL, domain, uri }, iceServers, sendLogsAfterCall: json['sendLogsAfterCall'] === true };
}

export interface GatewayNetwork {
  gateway(device: DeviceInfo, bearer: string, signal?: AbortSignal): Promise<Gateway>;
}

export class DefaultGatewayNetwork implements GatewayNetwork {
  static readonly path = '/v1/gateway';
  constructor(private readonly client: APIClient) {}
  gateway(device: DeviceInfo, bearer: string, signal?: AbortSignal): Promise<Gateway> {
    return this.client.post(DefaultGatewayNetwork.path, device, bearer, {
      retryable: true,
      ...(signal ? { signal } : {}),
      decode: decodeGateway,
    });
  }
}

export interface IntervalStatsBody {
  deviceId: string;
  seq: number;
  /** RFC 3339 with milliseconds, UTC. */
  at: string;
  windowSec: number;
  network?: string;
  iceCandidateType?: string;
  audio?: {
    rttMs?: number; jitterMs?: number; packetsSent?: number; packetsReceived?: number; packetsLost?: number;
    packetLossPct?: number; bitrateKbps?: number; audioLevel?: number; mosEstimate?: number;
  };
  warnings: string[];
}

export interface FinalStatsBody {
  deviceId: string;
  sipCallId: string;
  duration: number;
  endReason: string;
  sipCode?: number;
  codec?: string;
  network?: string;
  iceCandidateType?: string;
  timing?: Record<string, number>;
  events?: Record<string, number>;
  audio?: {
    rttMsAvg?: number; rttMsMax?: number; jitterMsAvg?: number; jitterMsMax?: number; packetLossPct?: number;
    mosEstimate?: number; mosMin?: number; packetsSent: number; packetsReceived: number; packetsLost: number;
  };
  intervalsSent: number;
  warnings: string[];
  warningsTimeline?: Array<{ atSec: number; raised?: string[]; cleared?: string[] }>;
}

export interface StatsNetwork {
  postInterval(callID: string, body: IntervalStatsBody, bearer: string): Promise<void>;
  postFinal(callID: string, body: FinalStatsBody, bearer: string): Promise<void>;
}

export class DefaultStatsNetwork implements StatsNetwork {
  constructor(private readonly client: APIClient) {}
  static finalPath(callID: string): string {
    return `/v1/calls/${encodeURIComponent(callID)}/stats`;
  }
  static intervalPath(callID: string): string {
    return `${DefaultStatsNetwork.finalPath(callID)}/interval`;
  }
  postInterval(callID: string, body: IntervalStatsBody, bearer: string): Promise<void> {
    return this.client.postWithoutResponse(DefaultStatsNetwork.intervalPath(callID), body, bearer);
  }
  postFinal(callID: string, body: FinalStatsBody, bearer: string): Promise<void> {
    return this.client.postWithoutResponse(DefaultStatsNetwork.finalPath(callID), body, bearer);
  }
}

/** Form fields of `POST /v1/logs`: the zip is the `logs` file part; the account, user and call come from the bearer token. */
export interface LogsNetwork {
  upload(zip: Uint8Array, fileName: string, deviceId: string, bearer: string): Promise<void>;
}

export class DefaultLogsNetwork implements LogsNetwork {
  static readonly path = '/v1/logs';
  constructor(private readonly client: APIClient) {}
  upload(zip: Uint8Array, fileName: string, deviceId: string, bearer: string): Promise<void> {
    const form = new FormData();
    form.append('deviceId', deviceId);
    form.append('logs', new Blob([zip as BlobPart], { type: 'application/zip' }), fileName);
    return this.client.upload(DefaultLogsNetwork.path, form, bearer);
  }
}
