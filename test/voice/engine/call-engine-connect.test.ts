import { describe, expect, it } from 'vitest';
import { SIPError } from '../../../src/sip/error';
import { SIPHeaders } from '../../../src/sip/message/headers';
import { SIPReason } from '../../../src/sip/message/message';
import { CallEngine } from '../../../src/voice/call-engine';
import { isSignificantChange } from '../../../src/voice/network-monitor';
import { EngineEnvironment } from '../support/engine-environment';
import { cell, down, wifi } from '../support/fake-network-monitor';

describe('CallEngine connect', () => {
  it('ringing then connected delivers the answer and starts the network monitor', async () => {
    const env = new EngineEnvironment();
    expect(env.engine.state).toBe('connecting');
    env.signaling.ring();
    await env.delegate.waitFor('ringing:false');
    expect(env.engine.state).toBe('ringing');
    env.signaling.answer('answer-200');
    await env.delegate.waitFor('connected');
    expect(env.engine.state).toBe('connected');
    expect(env.media.remoteAnswers).toEqual(['answer-200']);
    expect(env.network.started).toBe(1);
  });

  it('early media is provisional and the final answer is applied', async () => {
    const env = new EngineEnvironment();
    env.signaling.ring('answer-183');
    await env.delegate.waitFor('ringing:true');
    env.signaling.answer('answer-183'); // the 2xx always carries the final answer, identical or not
    await env.delegate.waitFor('connected');
    expect(env.media.provisionalAnswers).toEqual(['answer-183']);
    expect(env.media.remoteAnswers).toEqual(['answer-183']);
  });

  it('maps SIP end reasons', () => {
    const rejected = (status: number, reason: string, headers = new SIPHeaders()) =>
      CallEngine.map({ kind: 'failed', error: SIPError.rejected(status, reason, headers) });
    const headers = new SIPHeaders([{ name: 'X-Error-Code', value: 'insufficient_balance' }]);
    expect(rejected(486, 'Busy').endReason).toBe('busy');
    expect(rejected(600, 'Busy Everywhere').endReason).toBe('busy');
    expect(rejected(480, 'x').endReason).toBe('noAnswer');
    expect(rejected(408, 'x').endReason).toBe('noAnswer');
    expect(rejected(487, 'x').endReason).toBe('noAnswer');
    expect(rejected(603, 'x').endReason).toBe('rejected');
    const paid = rejected(402, 'Payment Required', headers);
    expect(paid.endReason).toBe('failed');
    expect(paid.error?.code).toBe('insufficient_balance');
    expect(paid.error?.sipStatus).toBe(402);
    expect(CallEngine.map({ kind: 'remoteHangup', reason: undefined }).endReason).toBe('remoteHangup');
    expect(CallEngine.map({ kind: 'localCancel' }).endReason).toBe('cancelled');
    expect(CallEngine.map({ kind: 'localHangup' }).endReason).toBe('localHangup');
    expect(CallEngine.map({ kind: 'timeout' }).error?.code).toBe('timeout');
    expect(CallEngine.map({ kind: 'failed', error: SIPError.transport() }).error?.code).toBe('connection_lost');
  });

  it('network path significance', () => {
    expect(isSignificantChange(undefined, wifi)).toBe(false);
    expect(isSignificantChange(wifi, wifi)).toBe(false);
    expect(isSignificantChange(wifi, cell)).toBe(true);
    expect(isSignificantChange(wifi, down)).toBe(false);
    expect(isSignificantChange(down, wifi)).toBe(true);
  });

  it('a throwing delegate never breaks the engine', async () => {
    const boom = (): never => {
      throw new Error('delegate bug');
    };
    const env = new EngineEnvironment({
      delegate: {
        callDidStartRinging: boom,
        callDidConnect: boom,
        callIsReconnecting: boom,
        callDidReconnect: boom,
        callDidFailToConnect: boom,
        callDidDisconnect: boom,
        callDidReceiveQualityWarnings: boom,
      },
    });
    env.signaling.ring();
    env.signaling.answer();
    await env.waitForState('connected');
    env.media.emit('iceFailed');
    await env.waitForState('reconnecting');
    env.media.emit('iceConnected');
    await env.waitForState('connected');
    env.signaling.terminate({ kind: 'remoteHangup', reason: new SIPReason('SIP', 200, 'bye') });
    await env.engine.waitUntilEnded();
    expect(env.engine.state).toBe('disconnected');
    expect(env.engine.endReason).toBe('remoteHangup');
    expect(env.media.closed).toBe(true);
  });
});
