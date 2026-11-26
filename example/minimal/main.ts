import { VoiceClient, VoiceError, type Call, type CallDelegate } from '@yolla-io/yolla-voice-web';
import { fetchDemoToken } from '../src/demo-token';

const client = new VoiceClient({ app: { name: 'Yolla Web Minimal Example', version: '1.0.0' } });
const token = document.querySelector<HTMLInputElement>('#token')!;
const callButton = document.querySelector<HTMLButtonElement>('#call')!;
const hangUpButton = document.querySelector<HTMLButtonElement>('#hang-up')!;
const resumeButton = document.querySelector<HTMLButtonElement>('#resume')!;
const getTokenButton = document.querySelector<HTMLButtonElement>('#get-token')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;

let starting = false;
let inCall = false;
let busy = false;
let blockedCall: Call | undefined;

function updateControls(): void {
  callButton.disabled = starting || inCall || busy;
  token.disabled = callButton.disabled;
  getTokenButton.disabled = callButton.disabled;
  hangUpButton.disabled = !inCall || busy;
  resumeButton.hidden = blockedCall === undefined;
}

function errorDetail(error: unknown): string {
  if (VoiceError.isVoiceError(error)) return error.code;
  return error instanceof Error ? error.message : String(error);
}

function endCall(message: string): void {
  inCall = false;
  blockedCall = undefined;
  status.textContent = message;
  updateControls();
}

// The delegate reports what happens after the SDK starts the outgoing call.
const delegate: CallDelegate = {
  callDidStartRinging: () => { status.textContent = 'Ringing'; },
  callDidConnect: () => { status.textContent = 'Connected'; },
  callDidFailToConnect: (_call, error) => endCall(`Call failed (${error.code})`),
  callDidDisconnect: (_call, reason) => endCall(`Call ended (${reason})`),
  callAudioPlaybackBlocked: (call) => {
    blockedCall = call;
    updateControls();
  },
};

document.querySelector<HTMLFormElement>('#call-form')!.onsubmit = async (event) => {
  event.preventDefault();
  const callToken = token.value.trim();
  if (callButton.disabled || !callToken) return;
  token.value = ''; // Get a fresh token for the next attempt.
  starting = inCall = true;
  status.textContent = 'Calling…';
  updateControls();

  try {
    // Keep connect() in the submit gesture for microphone and audio playback.
    await client.connect(callToken, { delegate });
  } catch (error) {
    const detail = errorDetail(error);
    endCall(detail === 'cancelled' ? 'Call cancelled' : `Could not start the call (${detail})`);
  } finally {
    starting = false;
    updateControls();
  }
};

hangUpButton.onclick = async () => {
  busy = true;
  updateControls();
  try {
    // disconnect() can also cancel connect() while it is still pending.
    await client.disconnect();
    if (inCall) endCall('Call ended');
  } catch (error) {
    endCall(`Could not hang up (${errorDetail(error)})`);
  } finally {
    busy = false;
    updateControls();
  }
};

resumeButton.onclick = async () => {
  const call = blockedCall;
  if (!call) return;
  try {
    await call.resumeAudio();
    if (blockedCall === call) blockedCall = undefined;
    updateControls();
  } catch (error) {
    if (blockedCall === call) status.textContent = `Could not resume audio (${errorDetail(error)})`;
  }
};

// Local demo only. A deployed page can use a token supplied by your backend.
if (import.meta.env.DEV) {
  const demoForm = document.querySelector<HTMLFormElement>('#demo-form')!;
  const number = document.querySelector<HTMLInputElement>('#number')!;
  const credential = document.querySelector<HTMLInputElement>('#credential')!; // typed in, never stored
  demoForm.hidden = false;
  demoForm.onsubmit = async (event) => {
    event.preventDefault();
    if (getTokenButton.disabled) return;
    busy = true;
    token.value = '';
    status.textContent = 'Requesting a demo token…';
    updateControls();
    try {
      token.value = await fetchDemoToken(number.value, '/demo-token', credential.value.trim());
      status.textContent = 'Token ready. Click Call to start.';
    } catch (error) {
      status.textContent = `Could not get a demo token (${errorDetail(error)})`;
    } finally {
      busy = false;
      updateControls();
    }
    if (token.value) callButton.focus();
  };
}

updateControls();
