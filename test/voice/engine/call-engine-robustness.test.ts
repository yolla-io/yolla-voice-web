import { describe, expect, it } from 'vitest';
import { MediaError } from '../../../src/media/types';
import { SIPError } from '../../../src/sip/error';
import { EngineEnvironment } from '../support/engine-environment';
import { FakeStatsSink, finishedEntry } from '../support/fake-stats-sink';
import { sleepReal, waitUntil } from '../support/wait';

describe('CallEngine.end() exception safety (M11)', () => {
  it('a throwing end tone does not skip the delegate, the final stats or the waiters', async () => {
    const sink = new FakeStatsSink();
    const env = new EngineEnvironment({ statsSink: sink });
    await env.connect();
    env.tones.play = () => {
      throw new Error('audio exploded');
    };
    const ended = env.engine.waitUntilEnded();
    env.signaling.terminate({ kind: 'remoteHangup', reason: undefined });
    await ended;
    expect(env.delegate.events).toContain('disconnected');
    await sink.waitFor(finishedEntry('remoteHangup'));
    expect(env.engine.state).toBe('disconnected');
  });

  it('a throwing media.close does not skip the delegate, the final stats or the waiters', async () => {
    const sink = new FakeStatsSink();
    const env = new EngineEnvironment({ statsSink: sink });
    await env.connect();
    env.media.close = async () => {
      throw new MediaError('closed', 'boom');
    };
    const ended = env.engine.waitUntilEnded();
    env.signaling.terminate({ kind: 'remoteHangup', reason: undefined });
    await ended;
    expect(env.delegate.count('disconnected')).toBe(1);
    await sink.waitFor(finishedEntry('remoteHangup'));
  });

  it('a throwing network monitor stop and a throwing final stats still release the waiters', async () => {
    const env = new EngineEnvironment({
      statsSink: {
        record: () => {},
        recordMedia: () => {},
        finish: () => {
          throw new Error('stats exploded');
        },
      },
    });
    await env.connect();
    env.network.stop = () => {
      throw new Error('monitor exploded');
    };
    const ended = env.engine.waitUntilEnded();
    env.signaling.terminate({ kind: 'remoteHangup', reason: undefined });
    await ended;
    expect(env.delegate.count('disconnected')).toBe(1);
  });

  it('a failure before the call connected still reports failToConnect', async () => {
    const env = new EngineEnvironment();
    env.tones.play = () => {
      throw new Error('audio exploded');
    };
    env.signaling.terminate({ kind: 'failed', error: SIPError.timeout() });
    await env.engine.waitUntilEnded();
    expect(env.delegate.count('failed')).toBe(1);
  });

  it('a throwing delegate does not stop the end', async () => {
    const sink = new FakeStatsSink();
    const env = new EngineEnvironment({
      statsSink: sink,
      delegate: {
        callDidDisconnect: () => {
          throw new Error('app bug');
        },
      },
    });
    env.signaling.ring();
    env.signaling.answer();
    await env.waitForState('connected');
    env.signaling.terminate({ kind: 'remoteHangup', reason: undefined });
    await env.engine.waitUntilEnded();
    await sink.waitFor(finishedEntry('remoteHangup'));
  });
});

describe('CallEngine operation slot (M11)', () => {
  it('a reconnect that finds the call ended while it waited for the slot releases it', async () => {
    const env = new EngineEnvironment();
    await env.connect();
    env.signaling.reinviteDelay = 80;
    const hold = env.call.setOnHold(true).catch(() => {});
    await waitUntil(() => env.signaling.reinvites.length === 1);
    env.media.emit('iceFailed'); // the reconnect queues behind the hold
    await env.delegate.waitFor('reconnecting');
    env.signaling.terminate({ kind: 'remoteHangup', reason: undefined });
    await env.engine.waitUntilEnded();
    await hold;
    await sleepReal(40);
    expect((env.engine as unknown as { operationInProgress: boolean }).operationInProgress).toBe(false);
  });
});

describe('CallEngine microphone and playback events', () => {
  it('microphoneEnded with a session that cannot switch devices goes straight to callMicrophoneDidEnd; the call continues', async () => {
    const env = new EngineEnvironment();
    (env.media as { setInputDevice?: unknown }).setInputDevice = undefined;
    await env.connect();
    const before = [...env.delegate.events];
    (env.media as { emit(e: string): void }).emit('microphoneEnded');
    await sleepReal(30);
    expect(env.delegate.events).toEqual([...before, 'microphoneEnded']);
    expect(env.engine.state).toBe('connected');
  });

  it('a delegate callAudioPlaybackBlocked receives the Call', async () => {
    let got: unknown;
    const env = new EngineEnvironment({ delegate: { callDidConnect: () => {}, callAudioPlaybackBlocked: (c) => void (got = c) } });
    env.signaling.ring();
    env.signaling.answer();
    await env.waitForState('connected');
    (env.media as { emit(e: string): void }).emit('playbackBlocked');
    await waitUntil(() => got !== undefined);
    expect(got).toBe(env.call);
  });
});
