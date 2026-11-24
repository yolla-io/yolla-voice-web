import { describe, expect, it } from 'vitest';
import { TestClock } from '../../sip/support/test-clock';
import { APIClient } from '../../../src/voice/network/api-client';
import { DefaultGatewayNetwork, decodeGateway } from '../../../src/voice/network/requests';
import { makeDeviceInfo, type DeviceInfo } from '../../../src/voice/network/device-info';
import { FetchStub, type Reply, hang, json, reply, settled } from './fetch-stub';
import * as Errors from '../../../src/voice/error-mapping';

const specExample = `{
  "ttl": 3600,
  "sip": { "wssUrl": "wss://sip-fra.example.com/sip", "domain": "sip.example.com", "uri": "sip:user-12345@sip.example.com" },
  "iceServers": [
    { "urls": ["stun:stun-fra.example.com:3478"] },
    { "urls": ["turn:turn-fra.example.com:3478?transport=udp", "turns:turn-fra.example.com:5349?transport=tcp"],
      "username": "1760433600:user-12345", "credential": "base64hmac==" }
  ]
}`;

const device: DeviceInfo = makeDeviceInfo({
  deviceId: 'urn:uuid:2b1a7c3e-9f4d-4e0a-8b6c-1d2e3f4a5b6c',
  network: 'wifi',
  app: { bundleId: 'com.example.app', version: '2.4.1', build: '287' },
  environment: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0', language: 'en-DE', timeZone: 'Europe/Berlin' },
});

function network(replies: Reply[], random = () => 0) {
  const stub = new FetchStub(replies);
  const clock = new TestClock();
  return { stub, clock, gateway: new DefaultGatewayNetwork(new APIClient({ baseURL: 'https://api.example.com', fetch: stub.fetch, clock, random })) };
}

describe('GatewayNetwork', () => {
  it('a transient failure is retried because the request is idempotent', async () => {
    const { stub, clock, gateway } = network([reply(503), json(200, specExample)]);
    const s = settled(gateway.gateway(device, 'jwt'));
    await clock.advance(250);
    expect(s.result()).toMatchObject({ ok: true, value: { ttl: 3600 } });
    expect(stub.requests).toHaveLength(2);
  });

  it('a network failure is retried up to two extra times', async () => {
    const { stub, clock, gateway } = network([new TypeError('x'), new TypeError('x'), json(200, specExample)]);
    const s = settled(gateway.gateway(device, 'jwt'));
    await clock.advance(250 + 500);
    expect(s.result()).toMatchObject({ ok: true });
    expect(stub.requests).toHaveLength(3);
  });

  it('decodes the spec example', () => {
    const g = decodeGateway(JSON.parse(specExample));
    expect(g.ttl).toBe(3600);
    expect(g.sip).toEqual({ wssURL: 'wss://sip-fra.example.com/sip', domain: 'sip.example.com', uri: 'sip:user-12345@sip.example.com' });
    expect(g.iceServers).toEqual([
      { urls: ['stun:stun-fra.example.com:3478'] },
      {
        urls: ['turn:turn-fra.example.com:3478?transport=udp', 'turns:turn-fra.example.com:5349?transport=tcp'],
        username: '1760433600:user-12345',
        credential: 'base64hmac==',
      },
    ]);
  });

  it('ice servers default to empty and unknown fields are ignored', () => {
    const g = decodeGateway(JSON.parse('{"ttl":60,"sip":{"wssUrl":"wss://g.example.com/sip","domain":"d","uri":"sip:u@d","registrationRequired":false}}'));
    expect(g.iceServers).toEqual([]);
    expect(g.sendLogsAfterCall).toBe(false);
  });

  it('sendLogsAfterCall is read', () => {
    const g = decodeGateway(JSON.parse('{"ttl":60,"sendLogsAfterCall":true,"sip":{"wssUrl":"wss://g.example.com/sip","domain":"d","uri":"sip:u@d"}}'));
    expect(g.sendLogsAfterCall).toBe(true);
    expect(decodeGateway(JSON.parse('{"ttl":60,"sendLogsAfterCall":"yes","sip":{"wssUrl":"wss://g.example.com/sip","domain":"d","uri":"u"}}')).sendLogsAfterCall).toBe(false);
  });

  it('posts the device info to the gateway path', async () => {
    const { stub, gateway } = network([json(200, specExample)]);
    expect((await gateway.gateway(device, 'jwt')).ttl).toBe(3600);
    const r = stub.requests[0]!;
    expect(r.method).toBe('POST');
    expect(r.url).toBe('https://api.example.com/v1/gateway');
    expect(r.headers['Authorization']).toBe('Bearer jwt');
    const body = stub.jsonBody() as Record<string, Record<string, unknown> & string>;
    expect(body['deviceId']).toBe(device.deviceId);
    expect(body['device']?.['platform']).toBe('web');
    expect(body['sdk']?.['name']).toBe('YollaVoice-Web');
    expect(body['app']?.['bundleId']).toBe('com.example.app');
    expect(DefaultGatewayNetwork.path).toBe('/v1/gateway');
  });

  it('malformed answers are protocol_error', async () => {
    const bad = [
      '{"ttl":60,"sip":{"wssUrl":1,"domain":"d","uri":"u"}}',
      '{"ttl":"60","sip":{"wssUrl":"w","domain":"d","uri":"u"}}',
      '{"sip":{"wssUrl":"w","domain":"d","uri":"u"}}',
      '{"ttl":60}',
      '{"ttl":60,"sip":{"wssUrl":"w","domain":"d","uri":"u"},"iceServers":"x"}',
      '{"ttl":60,"sip":{"wssUrl":"w","domain":"d","uri":"u"},"iceServers":[{"urls":"stun:a"}]}',
      '{"ttl":60,"sip":{"wssUrl":"w","domain":"d","uri":"u"},"iceServers":[{"urls":[1]}]}',
      '[]',
    ];
    for (const body of bad) {
      const { stub, gateway } = network([json(200, body)]);
      await expect(gateway.gateway(device, 'jwt')).rejects.toMatchObject({ code: Errors.protocolError().code });
      expect(stub.requests).toHaveLength(1);
    }
  });

  it('a platform error is passed through without retry', async () => {
    const { stub, gateway } = network([json(426, '{"error":{"code":"sdk_unsupported","message":"Update the SDK"}}')]);
    await expect(gateway.gateway(device, 'jwt')).rejects.toMatchObject({ code: 'sdk_unsupported', message: 'Update the SDK' });
    expect(stub.requests).toHaveLength(1);
  });

  it('a 401 is not retried', async () => {
    const { stub, gateway } = network([reply(401, ''), json(200, specExample)]);
    await expect(gateway.gateway(device, 'jwt')).rejects.toMatchObject({ code: 'invalid_token' });
    expect(stub.requests).toHaveLength(1);
  });

  it('passes the abort signal', async () => {
    const { stub, gateway } = network([json(200, specExample)]);
    const ac = new AbortController();
    await gateway.gateway(device, 'jwt', ac.signal);
    expect(stub.requests).toHaveLength(1);
    const ac2 = new AbortController();
    ac2.abort();
    const { gateway: g2 } = network([hang]);
    await expect(g2.gateway(device, 'jwt', ac2.signal)).rejects.toMatchObject({ code: Errors.cancelled().code });
  });
});
