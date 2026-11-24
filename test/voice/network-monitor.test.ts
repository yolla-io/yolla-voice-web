import { describe, expect, it } from 'vitest';
import {
  BrowserNetworkMonitor,
  type NetworkInterfaceKind,
  type NetworkPath,
  isSignificantChange,
  preferredInterface,
} from '../../src/voice/network-monitor';

const path = (isSatisfied: boolean, ...kinds: NetworkInterfaceKind[]): NetworkPath => ({ isSatisfied, interfaces: new Set(kinds), isExpensive: false });
const wifi = path(true, 'wifi');
const cell = path(true, 'cellular');
const down = path(false);

describe('isSignificantChange', () => {
  it('the table', () => {
    expect(isSignificantChange(undefined, wifi)).toBe(false);
    expect(isSignificantChange(wifi, wifi)).toBe(false);
    expect(isSignificantChange(wifi, cell)).toBe(true);
    expect(isSignificantChange(wifi, down)).toBe(false);
    expect(isSignificantChange(down, wifi)).toBe(true);
    expect(isSignificantChange(down, down)).toBe(false);
    expect(isSignificantChange(path(true, 'wifi', 'cellular'), wifi)).toBe(true);
    expect(isSignificantChange(path(true, 'wifi', 'cellular'), path(true, 'cellular', 'wifi'))).toBe(false);
    // without the Network Information API the interface set is always empty: only a loss and return counts
    expect(isSignificantChange(path(true), path(true))).toBe(false);
    expect(isSignificantChange(path(false), path(true))).toBe(true);
  });
});

describe('preferredInterface', () => {
  it('prefers Wi-Fi, then wired, cellular, other', () => {
    expect(preferredInterface(path(true, 'cellular', 'wifi'))).toBe('wifi');
    expect(preferredInterface(path(true, 'other', 'cellular', 'wired'))).toBe('wired');
    expect(preferredInterface(path(true, 'other', 'cellular'))).toBe('cellular');
    expect(preferredInterface(path(true, 'other'))).toBe('other');
  });
  it('is undefined when unsatisfied or empty', () => {
    expect(preferredInterface(path(false, 'wifi'))).toBeUndefined();
    expect(preferredInterface(path(true))).toBeUndefined();
  });
});

class FakeTarget {
  listeners = new Map<string, Set<() => void>>();
  adds = 0;
  removes = 0;
  addEventListener(type: string, l: () => void): void {
    this.adds++;
    (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(l);
  }
  removeEventListener(type: string, l: () => void): void {
    this.removes++;
    this.listeners.get(type)?.delete(l);
  }
  fire(type: string): void {
    for (const l of [...(this.listeners.get(type) ?? [])]) l();
  }
  count(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

async function drain<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const v of stream) out.push(v);
  return out;
}

function setup(o: { onLine?: boolean; type?: string; saveData?: boolean; noConnection?: boolean } = {}) {
  const target = new FakeTarget();
  const connection = new FakeTarget() as FakeTarget & { type?: string; saveData?: boolean };
  if (o.type !== undefined) connection.type = o.type;
  if (o.saveData !== undefined) connection.saveData = o.saveData;
  const nav: { onLine: boolean; connection?: unknown } = { onLine: o.onLine ?? true };
  if (!o.noConnection) nav.connection = connection;
  return { target, connection, nav, monitor: new BrowserNetworkMonitor(target, nav) };
}

describe('BrowserNetworkMonitor', () => {
  it('currentPath maps the connection type', () => {
    const map: Array<[string, NetworkInterfaceKind[]]> = [
      ['wifi', ['wifi']], ['cellular', ['cellular']], ['ethernet', ['wired']], ['bluetooth', ['other']], ['wimax', ['other']],
      ['none', []], ['unknown', []],
    ];
    for (const [type, kinds] of map) {
      const p = setup({ type }).monitor.currentPath();
      expect([...p.interfaces]).toEqual(kinds);
      expect(p.isSatisfied).toBe(true);
    }
  });

  it('expensive means cellular or save-data', () => {
    expect(setup({ type: 'cellular' }).monitor.currentPath().isExpensive).toBe(true);
    expect(setup({ type: 'wifi', saveData: true }).monitor.currentPath().isExpensive).toBe(true);
    expect(setup({ type: 'wifi' }).monitor.currentPath().isExpensive).toBe(false);
  });

  it('offline: unsatisfied and no interfaces', () => {
    const p = setup({ onLine: false, type: 'wifi' }).monitor.currentPath();
    expect(p.isSatisfied).toBe(false);
    expect(p.interfaces.size).toBe(0);
  });

  it('without the Network Information API the interface set is empty', () => {
    const p = setup({ noConnection: true }).monitor.currentPath();
    expect(p).toEqual({ isSatisfied: true, interfaces: new Set(), isExpensive: false });
  });

  it('start emits the current path and registers listeners; online/offline/change emit again', async () => {
    const { target, connection, nav, monitor } = setup({ type: 'wifi' });
    monitor.start();
    expect(target.count('online')).toBe(1);
    expect(target.count('offline')).toBe(1);
    expect(connection.count('change')).toBe(1);
    nav.onLine = false;
    target.fire('offline');
    nav.onLine = true;
    target.fire('online');
    connection.type = 'cellular';
    connection.fire('change');
    monitor.stop();
    const paths = await drain(monitor.paths);
    expect(paths.map((p) => [p.isSatisfied, [...p.interfaces]])).toEqual([
      [true, ['wifi']], [false, []], [true, ['wifi']], [true, ['cellular']],
    ]);
    // the sequence feeds the iOS rules: loss alone is not significant, the return and the interface change are
    expect(isSignificantChange(paths[0], paths[1]!)).toBe(false);
    expect(isSignificantChange(paths[1], paths[2]!)).toBe(true);
    expect(isSignificantChange(paths[2], paths[3]!)).toBe(true);
  });

  it('start is idempotent', async () => {
    const { target, connection, monitor } = setup({ type: 'wifi' });
    monitor.start();
    monitor.start();
    expect(target.adds).toBe(2);
    expect(connection.adds).toBe(1);
    target.fire('online');
    monitor.stop();
    expect(await drain(monitor.paths)).toHaveLength(2); // initial + one event, not duplicated
  });

  it('stop removes the listeners, finishes the stream and is idempotent', async () => {
    const { target, connection, monitor } = setup({ type: 'wifi' });
    monitor.start();
    monitor.stop();
    monitor.stop();
    expect(target.count('online') + target.count('offline') + connection.count('change')).toBe(0);
    expect(target.removes).toBe(2);
    expect(connection.removes).toBe(1);
    expect(monitor.paths.isFinished).toBe(true);
    target.fire('online'); // nothing listens any more
    expect(await drain(monitor.paths)).toHaveLength(1);
  });

  it('stop without start removes nothing', () => {
    const { target, monitor } = setup();
    monitor.stop();
    expect(target.removes).toBe(0);
  });
});
