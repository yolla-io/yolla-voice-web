//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { SDK_VERSION } from './version';

/** RFC 7230 token characters only (letters, digits, `.`, `-`, `_`); other runs collapse into `-`. */
export function token(raw: string): string {
  let out = '';
  let pendingDash = false;
  for (const ch of raw) {
    const ok = /^[A-Za-z0-9._-]$/.test(ch);
    if (ok) {
      if (pendingDash && out !== '') out += '-';
      pendingDash = false;
      out += ch;
    } else {
      pendingDash = true;
    }
  }
  return out === '' ? '0' : out;
}

/** Comment text: printable ASCII without parentheses or semicolons, whitespace collapsed to single spaces. */
export function comment(raw: string): string {
  let out = '';
  let pendingSpace = false;
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    const printable = code >= 0x20 && code < 0x7f;
    if (printable && ch !== '(' && ch !== ')' && ch !== ';') {
      if (ch === ' ') {
        pendingSpace = true;
        continue;
      }
      if (pendingSpace && out !== '') out += ' ';
      pendingSpace = false;
      out += ch;
    } else {
      pendingSpace = true;
    }
  }
  return out;
}

export interface UserAgentParts {
  appName: string;
  appVersion: string;
  appBuild?: string | undefined;
  /** Browser name and major version, e.g. `Chrome 130`. */
  browser: string;
  sdkVersion?: string;
}

/** `MyApp/1.2.3 (Build 42; Web; Chrome 130) YollaVoiceSDK/0.1.0` */
export function makeUserAgent(parts: UserAgentParts): string {
  const comments: string[] = [];
  if (parts.appBuild !== undefined && comment(parts.appBuild) !== '') comments.push(`Build ${comment(parts.appBuild)}`);
  comments.push('Web');
  const browser = comment(parts.browser);
  if (browser !== '') comments.push(browser);
  return `${token(parts.appName)}/${token(parts.appVersion)} (${comments.join('; ')}) YollaVoiceSDK/${token(parts.sdkVersion ?? SDK_VERSION)}`;
}

export interface BrowserInfo {
  /** `Chrome`, `Firefox`, `Safari`, `Edge`, … */
  name: string;
  /** Major version, or `''` when unknown. */
  version: string;
  osName: string;
  osVersion: string;
}

/** Best-effort browser and OS from a user-agent string (and `userAgentData` brands when present). */
export function detectBrowser(userAgent: string, brands?: ReadonlyArray<{ brand: string; version: string }>): BrowserInfo {
  const ua = userAgent;
  let name = 'Browser';
  let version = '';
  const pick = (re: RegExp): string | undefined => re.exec(ua)?.[1];
  const edge = pick(/\bEdg(?:e|A|iOS)?\/(\d+)/);
  const opera = pick(/\bOPR\/(\d+)/);
  const firefox = pick(/\b(?:Firefox|FxiOS)\/(\d+)/);
  const chrome = pick(/\b(?:Chrome|CriOS)\/(\d+)/);
  const safari = pick(/\bVersion\/(\d+)[\d.]*\s.*Safari\//);
  if (edge) [name, version] = ['Edge', edge];
  else if (opera) [name, version] = ['Opera', opera];
  else if (firefox) [name, version] = ['Firefox', firefox];
  else if (chrome) [name, version] = ['Chrome', chrome];
  else if (safari) [name, version] = ['Safari', safari];
  if (name === 'Browser' && brands) {
    const b = brands.find((x) => !/not.?a.?brand/i.test(x.brand) && x.brand !== 'Chromium');
    if (b) [name, version] = [b.brand, b.version.split('.')[0] ?? ''];
  }
  let osName = 'Unknown';
  let osVersion = '';
  const mac = /Mac OS X (\d+)[._](\d+)/.exec(ua);
  const ios = /(?:iPhone|iPad|iPod).*OS (\d+)[._](\d+)/.exec(ua);
  const android = /Android (\d+(?:\.\d+)?)/.exec(ua);
  const windows = /Windows NT (\d+\.\d+)/.exec(ua);
  if (ios) [osName, osVersion] = [/iPad/.test(ua) ? 'iPadOS' : 'iOS', `${ios[1]}.${ios[2]}`];
  else if (android) [osName, osVersion] = ['Android', android[1] ?? ''];
  else if (mac) [osName, osVersion] = ['macOS', `${mac[1]}.${mac[2]}`];
  else if (windows) [osName, osVersion] = ['Windows', windows[1] ?? ''];
  else if (/CrOS/.test(ua)) osName = 'ChromeOS';
  else if (/Linux/.test(ua)) osName = 'Linux';
  return { name, version, osName, osVersion };
}
