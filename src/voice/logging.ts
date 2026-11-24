import { type LogLevel, type LogSource, type Logger, levelAtLeast } from '../sip/logger';

const LABELS: Record<LogLevel, string> = { trace: 'TRACE', debug: 'DEBUG', info: 'INFO ', warning: 'WARN ', error: 'ERROR' };

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1***'],
  [/(response=")[^"]*(")/gi, '$1***$2'],
  [/("(?:password|credential)"\s*:\s*")[^"]*(")/gi, '$1***$2'],
  [/((?:password|credential)=)[^\s,;"]+/gi, '$1***'],
  [/(a=ice-pwd:)[^\s]*/gi, '$1***'],
  [/eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '***'],
  [/("(?:[A-Za-z]+_)?token"\s*:\s*")[^"]*(")/gi, '$1***$2'],
  [/([?&](?:[A-Za-z]+_)?token=)[^\s&"'#]+/gi, '$1***'],
];

/** Masks bearer tokens, bare JWTs, JSON and query `token`/`access_token`, digest responses, passwords, TURN credentials and `a=ice-pwd`. */
export function redactSecrets(text: string): string {
  let result = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) result = result.replace(pattern, replacement);
  return result;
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
    const line = `${this.now().toISOString()} ${LABELS[level]} [${source.module}.${source.component}] ${redactSecrets(message())}`;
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
