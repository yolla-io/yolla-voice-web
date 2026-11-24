import { describe, expect, it } from 'vitest';
import { RequestSender } from '../../../src/sip/auth/request-sender';
import type { RequestFactory } from '../../../src/sip/core/request-factory';
import { SIPError } from '../../../src/sip/error';
import { NoopLogger } from '../../../src/sip/logger';
import type { SIPRequest } from '../../../src/sip/message/message';
import { standardTimers } from '../../../src/sip/timers';
import { TransactionLayer } from '../../../src/sip/transaction/transaction-layer';
import { FakeTransport } from '../support/fake-transport';
import { makeFactory } from '../support/request-factory-env';
import { TestClock } from '../support/test-clock';
import { response } from '../support/test-messages';

class Env {
  readonly transport = new FakeTransport();
  readonly clock = new TestClock();
  readonly layer = new TransactionLayer(this.transport, this.clock, standardTimers, NoopLogger);
  readonly factory: RequestFactory = makeFactory();
  readonly sender = new RequestSender(this.layer, 'jwt');

  /** Replies to the next sent request with `status` and returns the request it answered. */
  async reply(status: number): Promise<SIPRequest> {
    const req = await this.transport.nextSentRequest();
    await this.layer.receiveResponse(response(status, req, { toTag: null, contact: null }));
    return req;
  }

  register(cseq: number): SIPRequest {
    return this.factory.register('c', cseq, 600);
  }
}

describe('RequestSender (bearer)', () => {
  it('sends Authorization: Bearer with the first request', async () => {
    const env = new Env();
    const sent = env.sender.send(env.register(1));
    const request = await env.reply(200);
    expect(request.headers.get('Authorization')).toBe('Bearer jwt');
    expect((await sent).response.statusCode).toBe(200);
  });

  it('does not touch the request it is given', async () => {
    const env = new Env();
    const original = env.register(1);
    const sent = env.sender.send(original);
    await env.reply(200);
    await sent;
    expect(original.headers.get('Authorization')).toBeUndefined();
  });

  it('reports each request actually sent to onSend', async () => {
    const env = new Env();
    const seen: string[] = [];
    const sent = env.sender.send(env.register(1), undefined, (r) => void seen.push(r.headers.get('Authorization') ?? ''));
    await env.reply(200);
    await sent;
    expect(seen).toEqual(['Bearer jwt']);
  });

  it.each([401, 407])('a %i is final: unauthorized, no second attempt', async (status) => {
    const env = new Env();
    const sent = env.sender.send(env.register(1));
    const outcome = sent.catch((e: unknown) => e);
    await env.reply(status);
    const error = await outcome;
    expect(error).toBeInstanceOf(SIPError);
    expect((error as SIPError).kind).toBe('unauthorized');
    expect(env.transport.sentRequests).toHaveLength(1);
  });

  it('other statuses are returned as they are', async () => {
    const env = new Env();
    const sent = env.sender.send(env.register(1));
    await env.reply(403);
    expect((await sent).response.statusCode).toBe(403);
  });
});
