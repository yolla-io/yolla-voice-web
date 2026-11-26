//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { EventStream } from '../common/event-stream';

export type NetworkInterfaceKind = 'wifi' | 'cellular' | 'wired' | 'other';

export interface NetworkPath {
  isSatisfied: boolean;
  interfaces: ReadonlySet<NetworkInterfaceKind>;
  isExpensive: boolean;
}

/** A change worth an ICE restart: interface set changed, or connectivity came back. The first path is never a change. */
export function isSignificantChange(old: NetworkPath | undefined, next: NetworkPath): boolean {
  if (!old) return false;
  if (!next.isSatisfied) return false;
  return !sameSet(old.interfaces, next.interfaces) || !old.isSatisfied;
}

function sameSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/** The interface to report: Wi-Fi, then wired, cellular, other. */
export function preferredInterface(path: NetworkPath): NetworkInterfaceKind | undefined {
  if (!path.isSatisfied) return undefined;
  for (const kind of ['wifi', 'wired', 'cellular', 'other'] as const) if (path.interfaces.has(kind)) return kind;
  return undefined;
}

export interface NetworkPathMonitoring {
  readonly paths: EventStream<NetworkPath>;
  start(): void;
  stop(): void;
}

interface NetworkInformationLike {
  type?: string;
  saveData?: boolean;
  addEventListener(type: 'change', listener: () => void): void;
  removeEventListener(type: 'change', listener: () => void): void;
}

/**
 * `online`/`offline` events plus the Network Information API where it exists (Chrome, Edge; not Safari or Firefox). Where
 * it does not, the interface set is empty, so only a loss and return of connectivity counts as a change.
 */
export class BrowserNetworkMonitor implements NetworkPathMonitoring {
  readonly paths = new EventStream<NetworkPath>();
  private started = false;
  private readonly connection: NetworkInformationLike | undefined;
  private readonly onChange = (): void => {
    this.paths.emit(this.currentPath());
  };

  constructor(
    private readonly target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | undefined = globalThis,
    private readonly navigatorLike: { onLine?: boolean; connection?: unknown } | undefined = globalThis.navigator,
  ) {
    this.connection = navigatorLike?.connection as NetworkInformationLike | undefined;
  }

  currentPath(): NetworkPath {
    const online = this.navigatorLike?.onLine ?? true;
    const interfaces = new Set<NetworkInterfaceKind>();
    const type = this.connection?.type;
    if (online && type) {
      if (type === 'wifi') interfaces.add('wifi');
      else if (type === 'cellular') interfaces.add('cellular');
      else if (type === 'ethernet') interfaces.add('wired');
      else if (type !== 'none' && type !== 'unknown') interfaces.add('other');
    }
    return { isSatisfied: online, interfaces, isExpensive: type === 'cellular' || this.connection?.saveData === true };
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.target?.addEventListener('online', this.onChange);
    this.target?.addEventListener('offline', this.onChange);
    this.connection?.addEventListener('change', this.onChange);
    this.paths.emit(this.currentPath());
  }

  stop(): void {
    if (this.started) {
      this.target?.removeEventListener('online', this.onChange);
      this.target?.removeEventListener('offline', this.onChange);
      this.connection?.removeEventListener('change', this.onChange);
    }
    this.started = false;
    this.paths.finish();
  }
}
