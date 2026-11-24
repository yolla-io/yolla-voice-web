import { describe, expect, it } from 'vitest';
import { languageAndCountry, makeDeviceInfo, networkName, SDK_NAME, type BrowserEnvironment } from '../../../src/voice/network/device-info';
import { SDK_VERSION } from '../../../src/voice/version';
import { detectBrowser } from '../../../src/voice/user-agent-string';

const INSTANCE = '2b1a7c3e-9f4d-4e0a-8b6c-1d2e3f4a5b6c';
const DEVICE_ID = `urn:uuid:${INSTANCE}`;
const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const env = (o: Partial<BrowserEnvironment> = {}): BrowserEnvironment => ({
  userAgent: CHROME_MAC, language: 'de-DE', timeZone: 'Europe/Berlin', hostname: 'app.example.com', ...o,
});
type J = Record<string, unknown> & { device: Record<string, unknown>; app: Record<string, unknown>; sdk: Record<string, unknown> };
const json = (info: unknown) => JSON.parse(JSON.stringify(info)) as J;

describe('DeviceInfo', () => {
  it('deviceId is the URN of the instance id', () => {
    expect(makeDeviceInfo({ deviceId: DEVICE_ID, network: 'wifi', app: {}, environment: env() }).deviceId).toBe(DEVICE_ID);
  });

  it('required fields are present', () => {
    const info = makeDeviceInfo({ deviceId: DEVICE_ID, network: 'cellular', app: {}, environment: env() });
    expect(info.device.platform).toBe('web');
    expect(info.device.model).toBe('Chrome 130');
    expect(info.device.systemName).toBe('macOS');
    expect(info.device.systemVersion).toBe('10.15');
    expect(info.device.timeZone).toBe('Europe/Berlin');
    expect(info.device.language).toHaveLength(2);
    expect(info.device.country).toHaveLength(2);
    expect(info.device.jailbroken).toBe(false);
    expect(info.device.network).toBe('cellular');
    expect(info.sdk).toEqual({ name: 'YollaVoice-Web', version: SDK_VERSION });
    expect(SDK_NAME).toBe('YollaVoice-Web');
  });

  it('works against the real runtime environment', () => {
    const info = makeDeviceInfo({ deviceId: DEVICE_ID, network: undefined, app: {} });
    expect(info.device.platform).toBe('web');
    expect(info.device.model).not.toBe('');
    expect(info.device.systemVersion).not.toBe('');
    expect(info.device.timeZone).not.toBe('');
  });

  it('host app comes from the caller, the bundle id defaults to the page host', () => {
    const info = makeDeviceInfo({ deviceId: DEVICE_ID, network: undefined, app: { version: '2.4.1', build: '287' }, environment: env() });
    expect(info.app).toEqual({ bundleId: 'app.example.com', version: '2.4.1', build: '287' });
    const explicit = makeDeviceInfo({ deviceId: DEVICE_ID, network: undefined, app: { bundleId: 'com.example.app' }, environment: env() });
    expect(explicit.app).toEqual({ bundleId: 'com.example.app' });
  });

  it('json keys match the spec', () => {
    const info = makeDeviceInfo({
      deviceId: 'urn:uuid:x', network: 'wifi', app: { bundleId: 'com.example.app', version: '2.4.1', build: '287' }, environment: env(),
    });
    const j = json(info);
    expect(new Set(Object.keys(j))).toEqual(new Set(['deviceId', 'device', 'app', 'sdk']));
    expect(new Set(Object.keys(j.device))).toEqual(
      new Set(['platform', 'model', 'systemName', 'systemVersion', 'language', 'country', 'timeZone', 'jailbroken', 'network']),
    );
    expect(j.device.jailbroken).toBe(false);
    expect(j.app).toEqual({ bundleId: 'com.example.app', version: '2.4.1', build: '287' });
    expect(j.sdk).toEqual({ name: 'YollaVoice-Web', version: SDK_VERSION });
  });

  it('unknown optional fields are omitted', () => {
    const info = makeDeviceInfo({
      deviceId: 'urn:uuid:x', network: undefined, app: { version: '', build: undefined, bundleId: undefined }, environment: { userAgent: '' },
    });
    const j = json(info);
    expect('network' in j.device).toBe(false);
    expect(j.app).toEqual({});
    expect(j.device.timeZone).toBe('UTC');
    expect(j.device.systemVersion).toBe('0');
    expect(j.device.model).toBe('Browser');
    expect(j.device.language).toBe('en');
    expect(j.device.country).toBe('US');
  });

  it('locale codes are alpha-2 or default', () => {
    expect(makeDeviceInfo({ deviceId: 'x', network: undefined, app: {}, environment: env({ language: 'de-DE' }) }).device).toMatchObject({ language: 'de', country: 'DE' });
    expect(makeDeviceInfo({ deviceId: 'x', network: undefined, app: {}, environment: env({ language: 'haw-150' }) }).device).toMatchObject({ language: 'en', country: 'US' });
    expect(languageAndCountry('pt-br')).toEqual({ language: 'pt', country: 'BR' });
    expect(languageAndCountry('zh-Hans-CN')).toEqual({ language: 'zh', country: 'CN' });
    expect(languageAndCountry('fr')).toEqual({ language: 'fr', country: 'US' });
    expect(languageAndCountry('EN-gb')).toEqual({ language: 'en', country: 'GB' });
    expect(languageAndCountry(undefined)).toEqual({ language: 'en', country: 'US' });
    expect(languageAndCountry('')).toEqual({ language: 'en', country: 'US' });
    expect(languageAndCountry('und')).toEqual({ language: 'en', country: 'US' });
  });

  it('the browser and OS match the user-agent detection', () => {
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0';
    const info = makeDeviceInfo({ deviceId: 'x', network: undefined, app: {}, environment: env({ userAgent: ua }) });
    const b = detectBrowser(ua);
    expect(info.device.model).toBe(`${b.name} ${b.version}`);
    expect(info.device.systemName).toBe(b.osName);
    expect(info.device.systemVersion).toBe(b.osVersion);
  });

  it('network names', () => {
    expect(networkName('wifi')).toBe('wifi');
    expect(networkName('cellular')).toBe('cellular');
    expect(networkName('wired')).toBe('wired');
    expect(networkName('other')).toBe('other');
  });
});
