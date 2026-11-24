import { describe, expect, it } from 'vitest';
import { TestClock } from '../../sip/support/test-clock';
import { APIClient } from '../../../src/voice/network/api-client';
import { DefaultLogsNetwork } from '../../../src/voice/network/requests';
import { FetchStub, json, reply } from './fetch-stub';

describe('DefaultLogsNetwork', () => {
  it('posts a multipart form with deviceId and the zip as "logs", authorised by the call token', async () => {
    const stub = new FetchStub([reply(204)]);
    const network = new DefaultLogsNetwork(new APIClient({ baseURL: 'https://api.example.com', fetch: stub.fetch, clock: new TestClock() }));
    await network.upload(new Uint8Array([80, 75, 3, 4]), 'logs.zip', 'urn:uuid:dev', 'tok');
    const request = stub.requests[0]!;
    expect(request.url).toBe('https://api.example.com/v1/logs');
    expect(request.headers['Authorization']).toBe('Bearer tok');
    expect(request.headers['Content-Type']).toBeUndefined(); // the browser adds the multipart boundary
    const form = request.body as FormData;
    expect(form.get('deviceId')).toBe('urn:uuid:dev');
    const file = form.get('logs') as File;
    expect(file.name).toBe('logs.zip');
    expect(file.type).toBe('application/zip');
    expect(file.size).toBe(4);
  });

  it('maps a platform refusal to its error code and does not retry', async () => {
    const stub = new FetchStub([json(413, '{"error":{"code":"payload_too_large","message":"max 5 MB"}}'), reply(204)]);
    const network = new DefaultLogsNetwork(new APIClient({ baseURL: 'https://api.example.com', fetch: stub.fetch, clock: new TestClock() }));
    await expect(network.upload(new Uint8Array(), 'l.zip', 'd', 't')).rejects.toMatchObject({ code: 'payload_too_large' });
    expect(stub.requests).toHaveLength(1);
  });
});
