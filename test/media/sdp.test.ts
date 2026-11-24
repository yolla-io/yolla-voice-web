import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as SDPTransform from '../../src/media/sdp';

const sdp =
  'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=group:BUNDLE 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 0.0.0.0\r\na=ice-ufrag:abcd\r\na=ice-pwd:efgh\r\na=sendrecv\r\na=rtpmap:111 opus/48000/2\r\n';

const lines = (s: string): string[] => s.split(/\r?\n/).filter((l) => l !== '');

describe('SDPTransform', () => {
  it('readsDirectionAndUfrag', () => {
    expect(SDPTransform.direction(sdp)).toBe('sendrecv');
    expect(SDPTransform.direction(sdp.replace('a=sendrecv', 'a=sendonly'))).toBe('sendonly');
    expect(SDPTransform.direction(sdp.replace('a=sendrecv\r\n', ''))).toBe('sendrecv'); // default
    expect(SDPTransform.iceUfrag(sdp)).toBe('abcd');
    expect(SDPTransform.hasAudio(sdp) && !SDPTransform.hasAudio('v=0\r\nm=video 9 RTP/AVP 96\r\n')).toBe(true);
  });

  it('rewritesDirectionInsideAudioSectionOnly', () => {
    const out = SDPTransform.settingDirection(sdp, 'inactive');
    expect(out.includes('a=inactive\r\n') && !out.includes('a=sendrecv')).toBe(true);
    const noAttr = sdp.replace('a=sendrecv\r\n', '');
    const inserted = SDPTransform.settingDirection(noAttr, 'recvonly');
    expect(inserted).toContain('a=recvonly\r\n');
    expect(SDPTransform.direction(inserted)).toBe('recvonly');
  });

  it('answerWithoutBundleGroupTakesItFromTheOffer', () => {
    const offer = sdp.replace('a=sendrecv\r\n', 'a=mid:0\r\na=sendrecv\r\n');
    const answer =
      'v=0\r\no=SDK 1 2 IN IP4 198.51.100.1\r\ns=SDK\r\nc=IN IP4 198.51.100.1\r\nt=0 0\r\nm=audio 25956 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=rtcp-mux\r\n';
    const out = SDPTransform.restoringBundle(answer, offer);
    const ls = lines(out);
    const group = ls.indexOf('a=group:BUNDLE 0');
    const media = ls.findIndex((l) => l.startsWith('m=audio '));
    expect(group >= 0 && media >= 0 && group < media).toBe(true);
    expect(ls).toContain('a=mid:0');
    // Untouched: an answer that bundles already, one with several media sections, an offer without a group.
    expect(SDPTransform.restoringBundle(offer, offer)).toBe(offer);
    const two = answer + 'm=video 0 UDP/TLS/RTP/SAVPF 96\r\n';
    expect(SDPTransform.restoringBundle(two, offer)).toBe(two);
    expect(SDPTransform.restoringBundle(answer, answer)).toBe(answer);
  });

  it('answerWithItsOwnMidKeepsIt', () => {
    const offer = sdp.replace('a=sendrecv\r\n', 'a=mid:0\r\na=sendrecv\r\n');
    const answer = 'v=0\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=rtcp-mux\r\n';
    const ls = lines(SDPTransform.restoringBundle(answer, offer));
    expect(ls.includes('a=group:BUNDLE 0') && JSON.stringify(ls.filter((l) => l.startsWith('a=mid:'))) === '["a=mid:0"]').toBe(true);
  });
});

describe('restoringBundle: the offer\'s mid wins', () => {
  const offer = sdp.replace('a=sendrecv\r\n', 'a=mid:0\r\na=sendrecv\r\n');
  const midLines = (s: string): string[] => lines(s).filter((l) => l.startsWith('a=mid:'));

  it('rewrites a mismatched a=mid (FreeSWITCH fixture) and adds the BUNDLE group for it', () => {
    const answer = readFileSync(fileURLToPath(new URL('./fixtures/freeswitch-answer-mismatched-mid.sdp', import.meta.url)), 'utf8');
    expect(midLines(answer)).toEqual(['a=mid:audio']);
    const out = lines(SDPTransform.restoringBundle(answer, offer));
    expect(out.filter((l) => l.startsWith('a=mid:'))).toEqual(['a=mid:0']);
    expect(out.filter((l) => l.startsWith('a=group:BUNDLE'))).toEqual(['a=group:BUNDLE 0']);
    expect(out.indexOf('a=group:BUNDLE 0')).toBeLessThan(out.findIndex((l) => l.startsWith('m=audio ')));
    expect(out).toContain('a=ice-ufrag:fsufrag'); // everything else is kept
  });

  it('corrects a BUNDLE answer that carries a different mid, and adds a missing mid to a BUNDLE answer', () => {
    const wrong = 'v=0\r\ns=-\r\nt=0 0\r\na=group:BUNDLE audio\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:audio\r\na=rtcp-mux\r\n';
    const fixed = lines(SDPTransform.restoringBundle(wrong, offer));
    expect(fixed).toContain('a=group:BUNDLE 0');
    expect(fixed).not.toContain('a=group:BUNDLE audio');
    expect(fixed.filter((l) => l.startsWith('a=mid:'))).toEqual(['a=mid:0']);
    const noMid = 'v=0\r\ns=-\r\nt=0 0\r\na=group:BUNDLE 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtcp-mux\r\n';
    const added = lines(SDPTransform.restoringBundle(noMid, offer));
    expect(added.filter((l) => l.startsWith('a=mid:'))).toEqual(['a=mid:0']);
    expect(added.filter((l) => l.startsWith('a=group:BUNDLE'))).toEqual(['a=group:BUNDLE 0']);
  });

  it('returns a consistent answer unchanged (same string)', () => {
    const ok = 'v=0\r\ns=-\r\nt=0 0\r\na=group:BUNDLE 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\n';
    expect(SDPTransform.restoringBundle(ok, offer)).toBe(ok);
  });

  it('reads LF-only and mixed line endings', () => {
    expect(SDPTransform.iceUfrag('v=0\nm=audio 9 X 1\na=ice-ufrag:lf\n')).toBe('lf');
    expect(SDPTransform.iceUfrag('v=0\r\nm=audio 9 X 1\na=ice-ufrag:mixed\r\n')).toBe('mixed');
  });
});

// Android OfferParityTests: the Android and iOS offers must agree on what the gateway reads.
describe('OfferParity (fixtures)', () => {
  const load = (name: string): string[] => {
    const text = readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');
    expect(text.length, `${name} is empty`).toBeGreaterThan(0);
    expect(SDPTransform.hasAudio(text), `${name} has no audio section`).toBe(true);
    return lines(text);
  };
  const mLine = (l: string[]): string => l.find((x) => x.startsWith('m=audio ')) as string;
  const payloads = (l: string[]): string[] => mLine(l).split(' ').slice(3);
  const codecsInOrder = (l: string[]): string[] =>
    payloads(l).map((pt) => {
      const r = l.find((x) => x.startsWith(`a=rtpmap:${pt} `));
      if (!r) throw new Error(`no rtpmap for ${pt}`);
      return r.slice(r.indexOf(`${pt} `) + pt.length + 1);
    });
  const opusFmtp = (l: string[]): Set<string> => {
    const r = l.find((x) => x.startsWith('a=rtpmap:') && x.slice(x.indexOf(' ') + 1).startsWith('opus/'));
    if (!r) throw new Error('no opus');
    const pt = r.slice('a=rtpmap:'.length, r.indexOf(' '));
    const f = l.find((x) => x.startsWith(`a=fmtp:${pt} `));
    if (!f) throw new Error('no opus fmtp');
    return new Set(
      f
        .slice(f.indexOf(' ') + 1)
        .split(';')
        .map((s) => s.trim())
        .filter((s) => s !== ''),
    );
  };
  const value = (l: string[], prefix: string): string[] => l.filter((x) => x.startsWith(prefix));
  const dirs = new Set(['a=sendrecv', 'a=sendonly', 'a=recvonly', 'a=inactive']);
  const direction = (l: string[]): string[] => l.filter((x) => dirs.has(x));

  it('androidOfferMatchesIOSOfferInWhatTheGatewayReads', () => {
    const android = load('android-offer.sdp');
    const ios = load('ios-offer.sdp');

    expect(codecsInOrder(android), 'payload types by codec name, in order').toEqual(codecsInOrder(ios));
    expect(opusFmtp(ios).size, 'iOS opus fmtp has parameters').toBeGreaterThan(0);
    expect(opusFmtp(android).size, 'Android opus fmtp has parameters').toBeGreaterThan(0);
    expect([...opusFmtp(android)].sort(), 'opus fmtp parameter set').toEqual([...opusFmtp(ios)].sort());
    for (const l of [android, ios]) {
      expect(codecsInOrder(l)).toContain('telephone-event/8000');
      expect(codecsInOrder(l)).toContain('telephone-event/48000');
    }
    expect(value(android, 'a=rtcp-mux')).toEqual(value(ios, 'a=rtcp-mux'));
    expect(value(android, 'a=rtcp-mux'), 'rtcp-mux present').toEqual(['a=rtcp-mux']);
    expect(value(android, 'a=group:BUNDLE')).toEqual(value(ios, 'a=group:BUNDLE'));
    expect(value(android, 'a=group:BUNDLE')).toHaveLength(1);
    expect(value(android, 'a=mid:')).toEqual(value(ios, 'a=mid:'));
    expect(value(android, 'a=mid:')).toHaveLength(1);
    expect(value(android, 'a=setup:')).toEqual(value(ios, 'a=setup:'));
    expect(value(android, 'a=setup:')).toEqual(['a=setup:actpass']);
    expect(direction(android), 'direction').toEqual(direction(ios));
    expect(direction(android)).toHaveLength(1);
    expect(value(android, 'a=ice-options:')).toEqual(value(ios, 'a=ice-options:'));
    expect(value(android, 'a=ice-options:')).toHaveLength(1);
  });

  it('the sdp helpers read the fixtures like the gateway does', () => {
    for (const name of ['android-offer.sdp', 'ios-offer.sdp']) {
      const text = readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');
      expect(SDPTransform.direction(text)).toBe('sendrecv');
      expect(SDPTransform.iceUfrag(text)).toBe('UFRG');
      expect(direction(lines(SDPTransform.settingDirection(text, 'sendonly')))).toEqual(['a=sendonly']);
    }
  });
});
