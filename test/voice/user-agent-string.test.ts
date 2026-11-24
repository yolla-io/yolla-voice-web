import { describe, expect, it } from 'vitest';
import { comment, detectBrowser, makeUserAgent, token } from '../../src/voice/user-agent-string';
import { SDK_VERSION } from '../../src/voice/version';

describe('UserAgentString', () => {
  it('formats product tokens with comments', () => {
    const ua = makeUserAgent({ appName: 'YollaVoiceExample', appVersion: '1.2.3', appBuild: '42', browser: 'Chrome 130', sdkVersion: '0.1.0' });
    expect(ua).toBe('YollaVoiceExample/1.2.3 (Build 42; Web; Chrome 130) YollaVoiceSDK/0.1.0');
  });

  it('sanitises tokens and comments for the SIP header', () => {
    const ua = makeUserAgent({ appName: 'My App (β)/x', appVersion: '', browser: 'Chrome\n(beta) 130', sdkVersion: '0.1.0' });
    expect(ua).toBe('My-App-x/0 (Web; Chrome beta 130) YollaVoiceSDK/0.1.0');
    expect(ua).not.toContain('\n');
    expect(/^[\x20-\x7e]*$/.test(ua)).toBe(true);
  });

  it('omits an empty build and an empty browser', () => {
    expect(makeUserAgent({ appName: 'A', appVersion: '1', appBuild: ' \n ', browser: '', sdkVersion: '0.1.0' })).toBe('A/1 (Web) YollaVoiceSDK/0.1.0');
  });

  it('defaults the SDK version', () => {
    const ua = makeUserAgent({ appName: 'A', appVersion: '1', browser: 'Chrome 1' });
    expect(ua).toMatch(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+ \(Web; [^()]+\) YollaVoiceSDK\/[0-9.]+$/);
    expect(ua.endsWith(`YollaVoiceSDK/${SDK_VERSION}`)).toBe(true);
  });

  it('token collapses runs of foreign characters, trims them and never returns empty', () => {
    expect(token('a  b')).toBe('a-b');
    expect(token('--x--')).toBe('--x--'); // `-` is itself a token character
    expect(token('  x  y  ')).toBe('x-y');
    expect(token('')).toBe('0');
    expect(token('(β)')).toBe('0');
  });

  it('comment strips parentheses and semicolons and collapses whitespace', () => {
    expect(comment('  a ;; (b)\t\n c  ')).toBe('a b c');
    expect(comment('é')).toBe('');
  });
});

describe('detectBrowser', () => {
  const cases: Array<[string, string, string, string, string, string]> = [
    ['Chrome macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36', 'Chrome', '130', 'macOS', '10.15'],
    ['Chrome Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.6668.58 Safari/537.36', 'Chrome', '129', 'Windows', '10.0'],
    ['Chrome Linux', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36', 'Chrome', '128', 'Linux', ''],
    ['Chrome Android', 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36', 'Chrome', '130', 'Android', '14'],
    ['Chrome iOS', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.37 Mobile/15E148 Safari/604.1', 'Chrome', '130', 'iOS', '17.5'],
    ['Firefox macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:131.0) Gecko/20100101 Firefox/131.0', 'Firefox', '131', 'macOS', '10.15'],
    ['Firefox Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0', 'Firefox', '132', 'Windows', '10.0'],
    ['Firefox Linux', 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0', 'Firefox', '131', 'Linux', ''],
    ['Firefox Android', 'Mozilla/5.0 (Android 14; Mobile; rv:131.0) Gecko/131.0 Firefox/131.0', 'Firefox', '131', 'Android', '14'],
    ['Firefox iOS', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/131.0 Mobile/15E148 Safari/605.1.15', 'Firefox', '131', 'iOS', '17.6'],
    ['Safari macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15', 'Safari', '17', 'macOS', '10.15'],
    ['Safari iOS', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1', 'Safari', '17', 'iOS', '17.6'],
    ['Safari iPad', 'Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1', 'Safari', '17', 'iPadOS', '17.6'],
    ['Edge Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.2849.46', 'Edge', '130', 'Windows', '10.0'],
    ['Edge macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.2849.46', 'Edge', '130', 'macOS', '10.15'],
    ['Edge Android', 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 EdgA/130.0.2849.48', 'Edge', '130', 'Android', '13'],
    ['Edge iOS', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 EdgiOS/130.0.2849.52 Mobile/15E148 Safari/605.1.15', 'Edge', '130', 'iOS', '17.6'],
    ['Opera', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0', 'Opera', '115', 'Windows', '10.0'],
    ['ChromeOS', 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36', 'Chrome', '130', 'ChromeOS', ''],
  ];
  it.each(cases)('%s', (_label, ua, name, version, osName, osVersion) => {
    expect(detectBrowser(ua)).toEqual({ name, version, osName, osVersion });
  });

  it('an unknown agent is Browser / Unknown', () => {
    expect(detectBrowser('')).toEqual({ name: 'Browser', version: '', osName: 'Unknown', osVersion: '' });
  });

  it('falls back to userAgentData brands, skipping GREASE and Chromium', () => {
    const info = detectBrowser('', [
      { brand: 'Not/A)Brand', version: '8' },
      { brand: 'Chromium', version: '130' },
      { brand: 'Brave', version: '130.1.2' },
    ]);
    expect(info.name).toBe('Brave');
    expect(info.version).toBe('130');
  });

  it('brands do not override a recognised user agent', () => {
    const info = detectBrowser('Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0', [{ brand: 'Brave', version: '1' }]);
    expect(info.name).toBe('Firefox');
  });
});
