import type { MediaStats } from '../../media/types';
import type { QualitySample, QualityWarning } from '../../media/quality-monitor';
import type { NetworkInterfaceKind } from '../network-monitor';
import type { CallEndReason } from '../types';

export type CallStatsEvent =
  | { type: 'ringing' }
  | { type: 'answered' }
  | { type: 'iceConnected' }
  | { type: 'reconnectStarted' }
  | { type: 'reconnectSucceeded' }
  | { type: 'reconnectFailed' }
  | { type: 'holdChanged'; held: boolean }
  /** Every path the engine sees; `significant` = `isSignificantChange`, the only ones counted as changes. */
  | { type: 'networkPath'; kind: NetworkInterfaceKind | undefined; significant: boolean };

export interface CallStatsSink {
  record(event: CallStatsEvent): void;
  recordMedia(media: MediaStats, sample: QualitySample, warnings: ReadonlySet<QualityWarning>): void;
  finish(endReason: CallEndReason, sipStatus: number | undefined): void;
}
