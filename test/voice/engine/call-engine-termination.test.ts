import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { SIPHeaders } from '../../../src/sip/message/headers';
import { SIPReason } from '../../../src/sip/message/message';
import { EngineEnvironment } from '../support/engine-environment';

describe('CallEngine termination', () => {
  it('busy before answer fails to connect with the status', async () => {
    const env = new EngineEnvironment();
    env.signaling.ring();
    env.signaling.terminate({ kind: 'failed', error: SIPError.rejected(486, 'Busy Here', new SIPHeaders()) });
    await env.delegate.waitFor('failed');
    expect(env.engine.endReason).toBe('busy');
    expect(env.delegate.errors[0]?.sipStatus).toBe(486);
    expect(env.media.closed).toBe(true);
    expect(env.network.stopped).toBe(1);
    expect(env.engine.state).toBe('disconnected');
  });

  it('hangup before answer cancels', async () => {
    const env = new EngineEnvironment();
    env.signaling.ring();
    await env.delegate.waitFor('ringing:false');
    await env.call.hangup();
    expect(env.signaling.cancelled).toBe(1);
    env.signaling.terminate({ kind: 'localCancel' });
    await env.delegate.waitFor('disconnected');
    expect(env.delegate.endReasons).toEqual(['cancelled']);
  });

  it('hangup after answer sends BYE and reports local hangup', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    await env.call.hangup();
    expect(env.signaling.hangups).toBe(1);
    await env.delegate.waitFor('disconnected');
    expect(env.delegate.endReasons).toEqual(['localHangup']);
    expect(env.media.closed).toBe(true);
  });

  it('a remote BYE reports remote hangup', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.signaling.terminate({ kind: 'remoteHangup', reason: new SIPReason('SIP', 200, 'bye') });
    await env.delegate.waitFor('disconnected');
    expect(env.delegate.endReasons).toEqual(['remoteHangup']);
  });

  it('transport loss before the answer is connection_lost', async () => {
    const env = new EngineEnvironment();
    env.signaling.terminate({ kind: 'failed', error: SIPError.transport() });
    await env.delegate.waitFor('failed');
    expect(env.delegate.errors[0]?.code).toBe('connection_lost');
  });

  it('hangup after disconnect is a no-op', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.signaling.terminate({ kind: 'remoteHangup', reason: undefined });
    await env.delegate.waitFor('disconnected');
    await env.call.hangup();
    expect(env.signaling.hangups).toBe(0);
    expect(env.signaling.cancelled).toBe(0);
  });
});
