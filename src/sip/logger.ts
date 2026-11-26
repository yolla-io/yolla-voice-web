//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

export type LogLevel = 'trace' | 'debug' | 'info' | 'warning' | 'error';

const ORDER: Record<LogLevel, number> = { trace: 0, debug: 1, info: 2, warning: 3, error: 4 };

export function levelAtLeast(level: LogLevel, minimum: LogLevel): boolean {
  return ORDER[level] >= ORDER[minimum];
}

/** Where a line comes from, printed as `[Module.Component]`. */
export interface LogSource {
  module: string;
  component: string;
}

export interface Logger {
  log(level: LogLevel, message: () => string, source: LogSource): void;
}

export const NoopLogger: Logger = { log() {} };

/** Binds a component name so call sites read `log.warning(() => '…')`. */
export class ComponentLogger {
  private readonly source: LogSource;
  constructor(
    private readonly logger: Logger,
    component: string,
    module = 'YollaSIP',
  ) {
    this.source = { module, component };
  }
  trace(message: () => string): void {
    this.logger.log('trace', message, this.source);
  }
  debug(message: () => string): void {
    this.logger.log('debug', message, this.source);
  }
  info(message: () => string): void {
    this.logger.log('info', message, this.source);
  }
  warning(message: () => string): void {
    this.logger.log('warning', message, this.source);
  }
  error(message: () => string): void {
    this.logger.log('error', message, this.source);
  }
}
