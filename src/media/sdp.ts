//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

export type SDPDirection = 'sendrecv' | 'sendonly' | 'recvonly' | 'inactive';

const DIRECTIONS = new Set<string>(['sendrecv', 'sendonly', 'recvonly', 'inactive']);

function lines(sdp: string): string[] {
  return sdp.split(/\r?\n/).filter((l) => l !== '');
}

const asDirection = (v: string): SDPDirection | undefined => (DIRECTIONS.has(v) ? (v as SDPDirection) : undefined);

export function hasAudio(sdp: string): boolean {
  return lines(sdp).some((l) => l.startsWith('m=audio '));
}

export function iceUfrag(sdp: string): string | undefined {
  const line = lines(sdp).find((l) => l.startsWith('a=ice-ufrag:'));
  return line?.slice('a=ice-ufrag:'.length);
}

/** Direction of the first audio section; session-level attribute as fallback; `sendrecv` when absent (RFC 3264). */
export function direction(sdp: string): SDPDirection {
  let sessionLevel: SDPDirection | undefined;
  let inAudio = false;
  for (const line of lines(sdp)) {
    if (line.startsWith('m=')) {
      if (inAudio) break;
      inAudio = line.startsWith('m=audio ');
      continue;
    }
    if (line.startsWith('a=')) {
      const d = asDirection(line.slice(2));
      if (d) {
        if (inAudio) return d;
        sessionLevel ??= d;
      }
    }
  }
  return sessionLevel ?? 'sendrecv';
}

/** Replaces (or inserts at the end of) the direction attribute of the first audio section. */
export function settingDirection(sdp: string, to: SDPDirection): string {
  const out: string[] = [];
  let inAudio = false;
  let replaced = false;
  let audioDone = false;
  for (const line of lines(sdp)) {
    if (line.startsWith('m=')) {
      if (inAudio && !replaced) {
        out.push(`a=${to}`);
        replaced = true;
      }
      if (inAudio) audioDone = true;
      inAudio = !audioDone && line.startsWith('m=audio ');
      out.push(line);
      continue;
    }
    if (inAudio && line.startsWith('a=') && asDirection(line.slice(2))) {
      if (!replaced) {
        out.push(`a=${to}`);
        replaced = true;
      }
      continue;
    }
    out.push(line);
  }
  if (inAudio && !replaced) out.push(`a=${to}`);
  return out.join('\r\n') + '\r\n';
}

/**
 * An answer to a bundled offer that came back without `a=group:BUNDLE` (FreeSWITCH does this, and may leave out `a=mid`
 * too, or answer with a different one): a `max-bundle` peer connection needs the group and the mid of the offer, so the
 * single media section gets the OFFER's mid (rewritten when different, added when missing) and the group is put back
 * (or corrected). Only for an answer with a single media section and an offer with BUNDLE and a mid; anything else is
 * returned as it is, and an answer that is already consistent is returned unchanged.
 */
export function restoringBundle(answer: string, offer: string): string {
  const offerLines = lines(offer);
  const offerMid = offerLines.find((l) => l.startsWith('a=mid:'));
  if (!offerLines.some((l) => l.startsWith('a=group:BUNDLE ')) || offerMid === undefined) return answer;
  const out = lines(answer);
  const media = out.findIndex((l) => l.startsWith('m='));
  if (media < 0 || out.filter((l) => l.startsWith('m=')).length !== 1) return answer;
  const wantedGroup = 'a=group:BUNDLE ' + offerMid.slice('a=mid:'.length);
  let changed = false;

  const midIndex = out.findIndex((l) => l.startsWith('a=mid:'));
  if (midIndex < 0) {
    out.push(offerMid);
    changed = true;
  } else if (out[midIndex] !== offerMid) {
    out[midIndex] = offerMid;
    changed = true;
  }

  const groupIndex = out.findIndex((l) => l.startsWith('a=group:BUNDLE'));
  if (groupIndex < 0) {
    out.splice(media, 0, wantedGroup);
    changed = true;
  } else if (out[groupIndex] !== wantedGroup) {
    out[groupIndex] = wantedGroup;
    changed = true;
  }
  return changed ? out.join('\r\n') + '\r\n' : answer;
}
