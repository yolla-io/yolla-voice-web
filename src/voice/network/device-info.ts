//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { SDK_VERSION } from '../version';
import { type BrowserInfo, detectBrowser } from '../user-agent-string';
import type { NetworkInterfaceKind } from '../network-monitor';

/** The body of `POST /v1/gateway` (platform spec §5.1). Optional fields that could not be collected are omitted. */
export interface DeviceInfo {
  deviceId: string;
  device: {
    platform: string;
    model: string;
    systemName: string;
    systemVersion: string;
    language: string;
    country: string;
    timeZone: string;
    jailbroken: boolean;
    network?: string;
  };
  app: { bundleId?: string; version?: string; build?: string };
  sdk: { name: string; version: string };
}

export const SDK_NAME = 'YollaVoice-Web';

export interface BrowserEnvironment {
  userAgent: string;
  brands?: ReadonlyArray<{ brand: string; version: string }>;
  language?: string;
  timeZone?: string;
  hostname?: string;
}

export function currentEnvironment(): BrowserEnvironment {
  const nav = globalThis.navigator as (Navigator & { userAgentData?: { brands?: Array<{ brand: string; version: string }> } }) | undefined;
  let timeZone: string | undefined;
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    timeZone = undefined;
  }
  return {
    userAgent: nav?.userAgent ?? '',
    ...(nav?.userAgentData?.brands ? { brands: nav.userAgentData.brands } : {}),
    ...(nav?.language ? { language: nav.language } : {}),
    ...(timeZone ? { timeZone } : {}),
    ...(globalThis.location?.hostname ? { hostname: globalThis.location.hostname } : {}),
  };
}

export function networkName(kind: NetworkInterfaceKind): string {
  return kind;
}

/** ISO 639-1 / ISO 3166-1 alpha-2 from a BCP 47 tag; spec defaults otherwise. */
export function languageAndCountry(tag: string | undefined): { language: string; country: string } {
  const parts = (tag ?? '').split('-');
  const language = /^[A-Za-z]{2}$/.test(parts[0] ?? '') ? (parts[0] as string).toLowerCase() : 'en';
  const region = parts.slice(1).find((p) => /^[A-Za-z]{2}$/.test(p));
  return { language, country: region ? region.toUpperCase() : 'US' };
}

export function makeDeviceInfo(args: {
  deviceId: string;
  network: NetworkInterfaceKind | undefined;
  app: { version?: string | undefined; build?: string | undefined; bundleId?: string | undefined };
  environment?: BrowserEnvironment;
  browser?: BrowserInfo;
}): DeviceInfo {
  const env = args.environment ?? currentEnvironment();
  const browser = args.browser ?? detectBrowser(env.userAgent, env.brands);
  const { language, country } = languageAndCountry(env.language);
  const bundleId = args.app.bundleId ?? env.hostname;
  return {
    deviceId: args.deviceId,
    device: {
      platform: 'web',
      model: browser.version ? `${browser.name} ${browser.version}` : browser.name,
      systemName: browser.osName,
      systemVersion: browser.osVersion || '0',
      language,
      country,
      timeZone: env.timeZone ?? 'UTC',
      jailbroken: false,
      ...(args.network ? { network: networkName(args.network) } : {}),
    },
    app: {
      ...(bundleId ? { bundleId } : {}),
      ...(args.app.version ? { version: args.app.version } : {}),
      ...(args.app.build ? { build: args.app.build } : {}),
    },
    sdk: { name: SDK_NAME, version: SDK_VERSION },
  };
}
