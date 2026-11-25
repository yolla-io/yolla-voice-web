// The SDK integration: build a VoiceClient from the page's settings, connect() from the click, react to the CallDelegate.
import { VoiceClient, VoiceError, type CallDelegate, type CallEndReason } from '@yolla-io/voice-web-sdk';
import { els } from './dom';
import { refreshDevices } from './devices';
import { log } from './log';
import { END_REASON, TOKEN_HINT, errorMessage, humanError } from './messages';
import { hideNotice, noteError, reportError, showNotice } from './notice';
import { setStatus, render } from './render';
import { isLive, state } from './state';
import { updateStats } from './stats';
import { obtainToken } from './token';

/**
 * How long the SDK's end tone lasts, by how the call ended (docs/guides/call-lifecycle.md): the tone after a connected call, busy,
 * no answer and the failure tone. Tearing the client down earlier would cut it.
 */
function endToneMs(reason: CallEndReason | undefined, wasConnected: boolean): number {
  switch (reason) {
    case 'busy': return 3000;
    case 'noAnswer': return 800;
    case 'failed':
    case 'rejected': return 2000;
    case 'localHangup':
    case 'remoteHangup': return wasConnected ? 500 : 0;
    default: return 0;
  }
}

/** The call has ended: let go of it and of its client, but only after the SDK's end tone has played. */
function releaseAfterTone(call: CallLike, wasConnected: boolean): void {
  const client = state.callClient;
  state.lastEnd = call.endReason ?? null;
  if (state.call === call) state.call = undefined; // an ended `Call` keeps its delegate; holding it would keep both alive
  if (!client) return;
  setTimeout(() => {
    if (state.callClient === client) state.callClient = undefined;
    void client.dispose().catch(() => undefined);
  }, endToneMs(call.endReason, wasConnected) + 200);
}

type CallLike = { endReason: CallEndReason | undefined };

const endLabel = (reason: CallEndReason | undefined, fallback: string): string => (reason ? END_REASON[reason] : fallback);

/** What the SDK tells the page about the call; every callback is optional. */
const delegate: CallDelegate = {
  callDidStartRinging: (_call, earlyMedia) => {
    setStatus('ringing');
    log('info', `Ringing${earlyMedia ? ' (early media)' : ''}`);
  },

  callDidConnect: () => {
    state.connectedAt = Date.now();
    setStatus('connected');
    log('info', 'Connected');
    void refreshDevices(); // labels appear once the microphone was granted
  },

  callIsReconnecting: (_call, error) => {
    setStatus('reconnecting', 'Network trouble, restoring audio');
    noteError('reconnecting', error);
    log('warn', `Reconnecting: ${error.code}`);
  },

  callDidReconnect: () => {
    setStatus('connected');
    log('info', 'Reconnected');
  },

  // Autoplay policy: the browser refused to start the remote audio. Show a control; any click resumes it as well.
  callAudioPlaybackBlocked: (call) => {
    const resume = (): Promise<void> =>
      call.resumeAudio().then(hideNotice, (e: unknown) => log('warn', `Resume failed: ${errorMessage(e)}`));
    log('warn', 'The browser blocked audio playback');
    showNotice('warn', 'Audio is blocked by the browser', 'Click the button (or anywhere on the page) to start hearing the other side.', {
      action: { label: 'Resume audio', run: () => void resume() },
    });
    document.addEventListener('click', () => void resume(), { once: true });
  },

  // The capture device went away (unplugged, permission revoked): the call is still up but nobody hears us. Tell the user and
  // fall back to the system default microphone, which is what most apps want.
  callMicrophoneDidEnd: async (call) => {
    log('warn', 'Microphone ended');
    showNotice('warn', 'The microphone stopped', 'It was unplugged or its permission was revoked. Switching to the default microphone...');
    try {
      await call.setInputDevice(null);
      els.mic.value = '';
      showNotice('warn', 'The microphone stopped', 'Now using the system default microphone.');
      log('info', 'Switched to the default microphone');
    } catch (e) {
      noteError('callMicrophoneDidEnd', e);
      const code = VoiceError.isVoiceError(e) ? e.code : 'error';
      showNotice('error', 'The microphone stopped', `The default microphone could not be opened (${code}). Pick another microphone under Audio.`, { code });
    }
  },

  callDidFailToConnect: (call, error) => {
    setStatus('ended', endLabel(call.endReason, 'Call failed'));
    reportError('Call failed', error);
    releaseAfterTone(call, false);
  },

  callDidDisconnect: (call, reason, error) => {
    const wasConnected = state.connectedAt > 0;
    setStatus('ended', END_REASON[reason]);
    log('info', `Call ended: ${reason}${error ? ` (${error.code})` : ''}`);
    if (error) {
      noteError('disconnected', error);
      const friendly = humanError(error);
      showNotice('warn', friendly.title, friendly.text, { code: friendly.code });
    }
    releaseAfterTone(call, wasConnected);
  },

  callDidReceiveQualityWarnings: (_call, current) => {
    if (current.size) log('warn', `Quality warning: ${[...current].join(', ')}`);
    else log('info', 'Quality is good again');
    updateStats();
  },
};

/** Builds a client from the current settings and devices (cheap; one per call) and connects. Runs from the Call click. */
async function createCall(token: string) {
  await state.callClient?.dispose().catch(() => undefined);
  state.callClient = new VoiceClient({
    ...state.base,
    audio: {
      ...(els.mic.value ? { inputDeviceId: els.mic.value } : {}),
      ...(els.speaker.value && !els.speaker.disabled ? { outputDeviceId: els.speaker.value } : {}),
    },
  });
  // connect() must run from a user gesture (the click): browsers gate the microphone and audio playback on it.
  return state.callClient.connect(token, { delegate });
}

async function onCallClick(): Promise<void> {
  if (isLive()) return state.call?.hangup();
  if (state.busy) return;
  hideNotice();
  state.call = undefined;
  state.busy = true;
  render();
  try {
    const token = await obtainToken();
    if (!token) return;
    setStatus('connecting', 'Opening the microphone...');
    state.connectedAt = 0;
    const call = await createCall(token);
    // A call can fail before `connect` returns it: keeping it now would keep it (and its client) for good.
    if (state.status !== 'ended') state.call = call;
    log('info', `Call ${call.callID} to ${call.to}`);
    void refreshDevices();
  } catch (e) {
    setStatus('idle');
    reportError('Connect', e);
    if (VoiceError.isVoiceError(e) && e.code === 'invalid_token') log('warn', TOKEN_HINT);
  } finally {
    state.busy = false;
    render();
  }
}

export function initCall(): void {
  els.call.onclick = () => void onCallClick();
  els.number.addEventListener('keydown', (e) => { if (e.key === 'Enter') void onCallClick(); });
  els.number.addEventListener('input', () => els.number.setAttribute('aria-invalid', 'false'));

  els.mute.onclick = async () => {
    const call = state.call;
    if (!call) return;
    try {
      await call.setMuted(!call.isMuted);
      log('info', call.isMuted ? 'Muted' : 'Unmuted');
    } catch (e) { reportError('Mute', e); }
    render();
  };

  els.hold.onclick = async () => {
    const call = state.call;
    if (!call) return;
    try {
      await call.setOnHold(!call.isOnHold);
      log('info', call.isOnHold ? 'On hold' : 'Resumed');
    } catch (e) { reportError('Hold', e); }
    render();
  };
}
