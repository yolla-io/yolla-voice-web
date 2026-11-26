import { VoiceClient, type AudioDevice } from '@yolla-io/yolla-voice-web';
import { els } from './dom';
import { log } from './log';
import { errorMessage } from './messages';
import { reportError } from './notice';
import { isLive, state } from './state';

// A client that only lists devices and watches `devicechange`; calls get their own client with the chosen settings.
let deviceClient: VoiceClient;

function createDeviceClient(): void {
  deviceClient = new VoiceClient({
    ...state.base,
    onAudioDevicesChanged: () => {
      log('info', 'Audio devices changed');
      void refreshDevices();
    },
  });
}

function fillSelect(select: HTMLSelectElement, devices: readonly AudioDevice[], kind: string): void {
  const previous = select.value;
  select.replaceChildren();
  // '' = the system default: no deviceId is sent, the browser decides (and follows the OS default when it changes).
  select.append(new Option('System default', ''));
  devices.forEach((d, i) => select.append(new Option(d.label || `${kind} ${i + 1} (name hidden until permission)`, d.deviceId)));
  if ([...select.options].some((o) => o.value === previous)) select.value = previous; // keep the user's choice across refreshes
}

export async function refreshDevices(): Promise<void> {
  try {
    const { inputs, outputs } = await deviceClient.listAudioDevices();
    fillSelect(els.mic, inputs, 'Microphone');
    fillSelect(els.speaker, outputs, 'Speaker');
    // Labels are empty until the microphone permission was granted once on this origin.
    els.permissionHint.hidden = inputs.length > 0 && inputs.every((d) => d.label !== '');
    if (inputs.length === 0) log('warn', 'No microphone was found');
    if (isLive() && state.call) {
      els.mic.value = state.call.inputDeviceId ?? '';
      els.speaker.value = state.call.outputDeviceId ?? '';
    }
  } catch (e) {
    // enumerateDevices can be blocked or missing: the page keeps working with "System default".
    fillSelect(els.mic, [], 'Microphone');
    fillSelect(els.speaker, [], 'Speaker');
    els.permissionHint.hidden = false;
    log('warn', `Could not list audio devices: ${errorMessage(e)}`);
  }
}

/** Output selection needs HTMLMediaElement.setSinkId: Chromium and Firefox 116+, not Safari. */
function checkSpeakerSupport(): void {
  if (VoiceClient.supportsOutputDeviceSelection()) return;
  els.speaker.disabled = true;
  els.speakerNote.hidden = false;
  els.speakerNote.textContent =
    'This browser cannot choose the speaker from a web page (no setSinkId: Safari, Firefox before 116). ' +
    'Audio plays on the system default output; change it in the system settings.';
}

export function initDevices(): Promise<void> {
  createDeviceClient();
  checkSpeakerSupport();

  els.refreshDevices.onclick = () => void refreshDevices();

  els.allowMic.onclick = async () => {
    try {
      // Any getUserMedia grants the permission for the origin; the stream is not needed, release it at once.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      log('info', 'Microphone allowed');
    } catch (e) {
      log('warn', `Microphone: ${e instanceof DOMException ? e.name : errorMessage(e)}`);
    }
    void refreshDevices();
  };

  // During a call a different device is applied live; before a call the choice is read when the call starts.
  els.mic.onchange = async () => {
    const call = state.call;
    if (!call || !isLive()) return;
    try {
      await call.setInputDevice(els.mic.value || null);
      log('info', `Microphone switched${call.inputDeviceId ? '' : ' to the default'}`);
    } catch (e) {
      reportError('Microphone switch', e);
      els.mic.value = call.inputDeviceId ?? '';
    }
  };
  els.speaker.onchange = async () => {
    const call = state.call;
    if (!call || !isLive()) return;
    try {
      await call.setOutputDevice(els.speaker.value || null);
      log('info', 'Speaker switched');
    } catch (e) {
      reportError('Speaker switch', e);
      els.speaker.value = call.outputDeviceId ?? '';
    }
  };

  return refreshDevices();
}
