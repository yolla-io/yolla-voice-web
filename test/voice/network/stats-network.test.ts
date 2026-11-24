import { describe, expect, it } from 'vitest';
import { TestClock } from '../../sip/support/test-clock';
import { APIClient } from '../../../src/voice/network/api-client';
import { DefaultStatsNetwork, type FinalStatsBody, type IntervalStatsBody } from '../../../src/voice/network/requests';
import { endReasonWireName } from '../../../src/voice/types';
import { FetchStub, type Reply, json, reply } from './fetch-stub';

function network(replies: Reply[]) {
  const stub = new FetchStub(replies);
  return { stub, stats: new DefaultStatsNetwork(new APIClient({ baseURL: 'https://api.example.com', fetch: stub.fetch, clock: new TestClock() })) };
}

const interval: IntervalStatsBody = { deviceId: 'dev-1', seq: 1, at: '2026-10-28T10:22:45.980Z', windowSec: 30, audio: { rttMs: 42.5 }, warnings: ['high_rtt'] };
const final: FinalStatsBody = { deviceId: 'dev-1', sipCallId: 'sip-1', duration: 0, endReason: 'no_answer', intervalsSent: 0, warnings: [] };
const path = (url: string) => new URL(url).pathname;

describe('StatsNetwork', () => {
  it('interval posts to the call path with bearer and body', async () => {
    const { stub, stats } = network([reply(204)]);
    await stats.postInterval('call_01J9', interval, 'tok');
    const r = stub.requests[0]!;
    expect(r.method).toBe('POST');
    expect(path(r.url)).toBe('/v1/calls/call_01J9/stats/interval');
    expect(r.headers['Authorization']).toBe('Bearer tok');
    expect(r.headers['Content-Type']).toBe('application/json');
    const body = stub.jsonBody();
    expect(body['deviceId']).toBe('dev-1');
    expect(body['seq']).toBe(1);
    expect(body['at']).toBe('2026-10-28T10:22:45.980Z');
    expect(body['windowSec']).toBe(30);
    expect((body['audio'] as Record<string, unknown>)['rttMs']).toBe(42.5);
    expect(body['warnings']).toEqual(['high_rtt']);
    expect(body['network']).toBeUndefined();
  });

  it('final posts to the stats path', async () => {
    const { stub, stats } = network([reply(204)]);
    await stats.postFinal('call_01J9', final, 'tok');
    expect(path(stub.requests[0]!.url)).toBe('/v1/calls/call_01J9/stats');
    const body = stub.jsonBody();
    expect(body['sipCallId']).toBe('sip-1');
    expect(body['duration']).toBe(0);
    expect(body['endReason']).toBe('no_answer');
    expect(body['audio']).toBeUndefined();
  });

  it('an envelope error maps to its code', async () => {
    const { stats } = network([json(409, '{"error":{"code":"invalid_call_state","message":"over","requestId":"r1"}}')]);
    await expect(stats.postFinal('call_01J9', final, 'tok')).rejects.toMatchObject({ code: 'invalid_call_state', message: 'over' });
  });

  it('a bare status maps to the HTTP code and is not retried', async () => {
    const { stub, stats } = network([reply(503, '<html>down</html>'), reply(204)]);
    await expect(stats.postInterval('call_01J9', interval, 'tok')).rejects.toMatchObject({ code: 'http_503' });
    expect(stub.requests).toHaveLength(1);
  });

  it('a network failure is network_error and goes out once', async () => {
    const { stub, stats } = network([new TypeError('x'), reply(204)]);
    await expect(stats.postFinal('c', final, 't')).rejects.toMatchObject({ code: 'network_error' });
    expect(stub.requests).toHaveLength(1);
  });

  it('the call id is percent-encoded in the path', async () => {
    expect(DefaultStatsNetwork.intervalPath('a/b c')).toBe('/v1/calls/a%2Fb%20c/stats/interval');
    expect(DefaultStatsNetwork.finalPath('a/b c')).toBe('/v1/calls/a%2Fb%20c/stats');
    const { stub, stats } = network([reply(204)]);
    await stats.postFinal('a/b c', final, 'tok');
    expect(stub.requests[0]!.url).toBe('https://api.example.com/v1/calls/a%2Fb%20c/stats');
  });

  it('end reason wire names', () => {
    expect(endReasonWireName('localHangup')).toBe('local_hangup');
    expect(endReasonWireName('remoteHangup')).toBe('remote_hangup');
    expect(endReasonWireName('busy')).toBe('busy');
    expect(endReasonWireName('noAnswer')).toBe('no_answer');
    expect(endReasonWireName('rejected')).toBe('rejected');
    expect(endReasonWireName('failed')).toBe('failed');
    expect(endReasonWireName('cancelled')).toBe('cancelled');
  });
});
