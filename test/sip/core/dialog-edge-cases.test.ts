import { describe, expect, it } from 'vitest';
import { CallEnvironment } from '../support/call-environment';
import { inDialogRequest } from '../support/test-messages';
import { sleep } from '../support/util';

async function confirmed(): Promise<CallEnvironment> {
  const c = await CallEnvironment.create();
  c.reply(200, { sdp: 'v=0\r\n' });
  await c.waitForState('confirmed');
  await c.transport.nextSentRequest(); // ACK
  return c;
}

const responses = (c: CallEnvironment): string[] => c.transport.sentResponses.map((r) => `${r.statusCode} ${r.cseq?.method}`);

describe('dialog edge cases', () => {
  it('answers a re-INVITE with 487 when the call ended while its answer was being made', async () => {
    const c = await confirmed();
    let release!: (sdp: string) => void;
    c.delegate.didReceiveOffer = () => new Promise<string>((resolve) => (release = resolve));
    c.transport.receive(inDialogRequest('INVITE', c.invite, { cseq: 5, branch: 'z9hG4bKre1', sdp: 'o' }));
    await sleep(20);
    c.transport.receive(inDialogRequest('BYE', c.invite, { cseq: 6, branch: 'z9hG4bKbye' }));
    await sleep(20);
    expect(c.session.state).toBe('terminated');
    release('answer');
    await sleep(20);
    expect(responses(c)).toContain('487 INVITE');
    expect(responses(c)).not.toContain('200 INVITE');
  });

  it('answers an in-dialog CANCEL that matches no transaction with 481', async () => {
    const c = await confirmed();
    c.transport.receive(inDialogRequest('CANCEL', c.invite, { cseq: 5, branch: 'z9hG4bKnone' }));
    await sleep(20);
    expect(responses(c)).toEqual(['481 CANCEL']);
  });

  it('takes the route set from the 2xx even when an 18x created the early dialog', async () => {
    const c = await CallEnvironment.create();
    c.reply(180, { recordRoute: '<sip:p1.example.com;lr>' });
    await c.waitForState('early');
    c.reply(200, { sdp: 'v=0\r\n', recordRoute: '<sip:p2.example.com;lr>' });
    await c.waitForState('confirmed');
    expect(c.session.dialog!.routeSet.map(String)).toEqual(['sip:p2.example.com;lr']);
  });
});
