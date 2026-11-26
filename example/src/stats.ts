import type { CallQualityWarning, CallStats } from '@yolla-io/yolla-voice-web';
import { els } from './dom';
import { isConnected, state } from './state';

/** 1 (poor) .. 4 (excellent), from the MOS when the SDK has one, otherwise from loss / jitter / RTT; warnings cap it. */
function qualityLevel(sample: CallStats['sample'], warnings: ReadonlySet<CallQualityWarning>): number {
  let level: number;
  if (sample.mos !== undefined) {
    level = sample.mos >= 4.0 ? 4 : sample.mos >= 3.6 ? 3 : sample.mos >= 3.1 ? 2 : 1;
  } else if (sample.lossPercent === undefined && sample.jitterMs === undefined && sample.rttMs === undefined) {
    return 0;
  } else {
    const loss = sample.lossPercent ?? 0;
    const jitter = sample.jitterMs ?? 0;
    const rtt = sample.rttMs ?? 0;
    level = loss > 8 || jitter > 80 || rtt > 600 ? 1 : loss > 3 || jitter > 40 || rtt > 300 ? 2 : loss > 1 || jitter > 20 || rtt > 150 ? 3 : 4;
  }
  return warnings.size ? Math.min(level, 2) : level;
}

const QUALITY_WORD = ['not measured yet', 'poor', 'fair', 'good', 'excellent'];

function setQuality(level: number, tip: string): void {
  els.quality.dataset.level = String(level);
  els.quality.title = tip;
  els.quality.setAttribute('aria-label', tip);
}

const num = (value: number | undefined, digits: number, unit: string): string =>
  value === undefined ? '-' : `${value.toFixed(digits)} ${unit}`;

export function resetStats(): void {
  for (const tile of [els.mRx, els.mTx, els.mLevel, els.mRtt, els.mJitter, els.mCodec]) tile.textContent = '-';
  els.mLevelBar.style.width = '0';
  setQuality(0, 'Call quality: not measured yet');
}

/** Reads call.stats(): WebRTC numbers for the tiles, MOS / loss / jitter for the signal bars. */
export function updateStats(): void {
  const call = state.call;
  if (!call || !isConnected()) return;
  const { media: m, sample: s, warnings } = call.stats();
  els.mRx.textContent = `${m.packetsReceived} (${m.packetsLost} lost)`;
  els.mTx.textContent = String(m.packetsSent);
  const level = m.audioLevelIn ?? 0;
  els.mLevel.textContent = m.audioLevelIn === undefined ? '-' : level.toFixed(3);
  els.mLevelBar.style.width = `${Math.min(100, Math.round(Math.sqrt(level) * 100))}%`; // sqrt: speech levels are small numbers
  els.mRtt.textContent = num(m.rttMs, 0, 'ms');
  els.mJitter.textContent = num(m.jitterMs, 1, 'ms');
  const path = m.candidateType === 'relay' ? 'relay' : m.candidateType === 'srflx' ? 'STUN' : m.candidateType === 'host' ? 'direct' : undefined;
  els.mCodec.textContent = `${m.codec ?? '-'}${path ? ` / ${path}` : ''}`;
  const quality = qualityLevel(s, warnings);
  const numbers = `MOS ${s.mos?.toFixed(2) ?? '-'}, loss ${s.lossPercent?.toFixed(1) ?? '-'} %, jitter ${num(s.jitterMs, 1, 'ms')}, RTT ${num(s.rttMs, 0, 'ms')}`;
  setQuality(quality, `Call quality: ${QUALITY_WORD[quality]} (${numbers}${warnings.size ? `; warnings: ${[...warnings].join(', ')}` : ''})`);
}
