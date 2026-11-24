import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { SIPRequest } from '../../../src/sip/message/message';
import { FakeTransport } from '../support/fake-transport';

describe('FakeTransport', () => {
  it('records sent messages and delivers events', async () => {
    const t = new FakeTransport();
    const it = t.events[Symbol.asyncIterator]();
    await t.connect();
    expect((await it.next()).value).toMatchObject({ type: 'connected' });
    await t.send('OPTIONS sip:a SIP/2.0\r\nContent-Length: 0\r\n\r\n');
    const sent = await t.waitForSent(1);
    const r = sent[0];
    expect(r).toBeInstanceOf(SIPRequest);
    expect((r as SIPRequest).method).toBe('OPTIONS');
    t.receive('SIP/2.0 200 OK\r\nContent-Length: 0\r\n\r\n');
    const received = (await it.next()).value;
    expect(received.type).toBe('received');
    expect(received.type === 'received' && received.data.startsWith('SIP/2.0 200')).toBe(true);
    t.dropConnection();
    expect((await it.next()).value).toMatchObject({ type: 'disconnected' });
  });

  it('propagates a send error', async () => {
    const t = new FakeTransport();
    t.sendError = SIPError.transport();
    await expect(t.send('')).rejects.toBeInstanceOf(SIPError);
  });
});
