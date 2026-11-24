import { EventStream } from '../../../src/common/event-stream';
import type { NetworkPath, NetworkPathMonitoring } from '../../../src/voice/network-monitor';

export class FakeNetworkMonitor implements NetworkPathMonitoring {
  readonly paths = new EventStream<NetworkPath>();
  started = 0;
  stopped = 0;
  start(): void {
    this.started += 1;
  }
  stop(): void {
    this.stopped += 1;
  }
  emit(path: NetworkPath): void {
    this.paths.emit(path);
  }
}

export const wifi: NetworkPath = { isSatisfied: true, interfaces: new Set(['wifi']), isExpensive: false };
export const cell: NetworkPath = { isSatisfied: true, interfaces: new Set(['cellular']), isExpensive: true };
export const down: NetworkPath = { isSatisfied: false, interfaces: new Set(), isExpensive: false };
