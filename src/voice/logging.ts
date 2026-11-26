//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { type LogLevel, type LogSource, type Logger, levelAtLeast } from '../sip/logger';

const LABELS: Record<LogLevel, string> = { trace: 'TRACE', debug: 'DEBUG', info: 'INFO ', warning: 'WARN ', error: 'ERROR' };

/** Key names whose values are secrets, in JSON, query strings and `key=value` pairs (case-insensitive, part of a name). */
const SECRET_KEY = String.raw`[A-Za-z0-9_-]{0,40}(?:token|secret|password|passwd|credential|jwt|auth|apikey|api_key|username)[A-Za-z0-9_-]{0,40}`;

// Every repetition is bounded: the patterns run on every log line, and a crafted server frame must not make them slow.
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/(Bearer\s+)[A-Za-z0-9\-._~+/]{1,8192}=*/gi, '$1***'],
  [/(Basic\s+)[A-Za-z0-9+/]{1,8192}=*/gi, '$1***'],
  [/(response=")[^"]{0,8192}(")/gi, '$1***$2'],
  [new RegExp(String.raw`("${SECRET_KEY}"\s{0,10}:\s{0,10}")(?:[^"\\]|\\.){0,8192}(")`, 'gi'), '$1***$2'],
  [new RegExp(String.raw`('${SECRET_KEY}'\s{0,10}:\s{0,10}')(?:[^'\\]|\\.){0,8192}(')`, 'gi'), '$1***$2'],
  [new RegExp(String.raw`(\b${SECRET_KEY}=)[^\s&,;"'#]{1,8192}`, 'gi'), '$1***'],
  [/((?:Cookie|Set-Cookie|X-[A-Za-z0-9-]{0,40}(?:Token|Auth|Key|Secret)[A-Za-z0-9-]{0,40})\s{0,10}:\s{0,10})[^\r\n]{0,8192}/gi, '$1***'],
  [/(a=ice-pwd:)\S{0,8192}/gi, '$1***'],
  [/(inline:)[^\s|]{1,8192}/gi, '$1***'],
  [/eyJ[A-Za-z0-9_-]{0,4096}\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{0,4096}/g, '***'],
];

/** Longest line kept, in UTF-16 code units; the rest is cut before masking (a server frame can be of any size). */
export const MAX_LOG_LINE = 8192;

/**
 * Masks bearer and basic credentials, bare JWTs, values of secret-looking keys (`token`, `accessToken`, `secret`,
 * `password`, `credential`, `auth…`, TURN `username`) in JSON, query strings and `key=value` pairs, cookies and
 * `X-…-Token` headers, digest responses, `a=ice-pwd` and SDES `inline:` keys.
 */
export function redactSecrets(text: string): string {
  let result = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) result = result.replace(pattern, replacement);
  return result;
}

/** Cuts a line to `MAX_LOG_LINE`, saying how much was dropped. */
function capped(text: string): string {
  return text.length <= MAX_LOG_LINE ? text : `${text.slice(0, MAX_LOG_LINE)} …[${text.length - MAX_LOG_LINE} more characters cut]`;
}

/** A logger whose lines can be taken out and, once delivered, dropped. */
export interface ExportableLogger extends Logger {
  /** Everything logged so far, oldest first. */
  text(): string;
  /** Position after the newest line: take it together with `text()`, hand it to `discard()` once the text was delivered. */
  readonly cursor: number;
  /** Drops the lines logged before `cursor` that are still held; lines logged since (and any already evicted) are unaffected. */
  discard(cursor: number): void;
}

export function isExportableLogger(logger: Logger): logger is ExportableLogger {
  return typeof (logger as Partial<ExportableLogger>).text === 'function' && typeof (logger as Partial<ExportableLogger>).discard === 'function';
}

export interface RingBufferLoggerOptions {
  minimum?: LogLevel;
  /** Upper bound of the kept text in UTF-16 code units; the oldest lines go first. Default 256 000. */
  maxSize?: number;
  /** Copy every line to `console` (SDK development only). */
  console?: boolean;
  now?: () => Date;
}

/**
 * The SDK's own log: an in-memory ring buffer. Lines carry their origin as `[Module.Component]`; secrets are masked
 * before a line is stored. The log belongs to the SDK: the public API has no way to read it.
 */
export class RingBufferLogger implements ExportableLogger {
  private lines: string[] = [];
  private size = 0;
  /** Lines ever logged; `total - lines.length` is the absolute position of the oldest line held. */
  private total = 0;
  private readonly minimum: LogLevel;
  private readonly maxSize: number;
  private readonly mirror: boolean;
  private readonly now: () => Date;

  constructor(options: RingBufferLoggerOptions = {}) {
    this.minimum = options.minimum ?? 'trace';
    this.maxSize = options.maxSize ?? 256_000;
    this.mirror = options.console ?? false;
    this.now = options.now ?? (() => new Date());
  }

  log(level: LogLevel, message: () => string, source: LogSource): void {
    if (!levelAtLeast(level, this.minimum)) return;
    const line = `${this.now().toISOString()} ${LABELS[level]} [${source.module}.${source.component}] ${redactSecrets(capped(message()))}`;
    this.lines.push(line);
    this.total++;
    this.size += line.length + 1;
    this.discardWhile(() => this.size > this.maxSize && this.lines.length > 1);
    if (this.mirror) console.log(line);
  }

  private discardWhile(condition: () => boolean): void {
    while (condition()) this.size -= (this.lines.shift() as string).length + 1;
  }

  /** Everything logged so far, oldest first. */
  text(): string {
    return this.lines.length === 0 ? '' : this.lines.join('\n') + '\n';
  }

  get lineCount(): number {
    return this.lines.length;
  }

  get cursor(): number {
    return this.total;
  }

  discard(cursor: number): void {
    this.discardWhile(() => this.total - this.lines.length < cursor && this.lines.length > 0);
  }
}
