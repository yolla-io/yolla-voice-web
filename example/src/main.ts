// Yolla Voice Web SDK demo: a small softphone built on the package, the way a customer's app would use it.
//
// Where to look:
//   call.ts          VoiceClient + connect() + the CallDelegate (ringing, connected, reconnecting, mic loss, blocked audio)
//   devices.ts       listAudioDevices(), onAudioDevicesChanged, switching the microphone / speaker live
//   messages.ts      VoiceError codes -> friendly text (always show the raw code too)
//   token.ts         where the call token comes from (your backend issues it; one token per call)
// Everything else is page plumbing: theme, log, rendering, keypad.
import { SDK_VERSION } from '@yolla-io/yolla-voice-web';
import { initCall } from './call';
import { initDebugInfo } from './debug';
import { initDevices } from './devices';
import { els, store } from './dom';
import { initKeypad } from './keypad';
import { initLog, log } from './log';
import { errorMessage } from './messages';
import { showNotice } from './notice';
import { render, setStatus, startTimer } from './render';
import { initSpeakerTest } from './speaker-test';
import { DEFAULT_TOKEN_URL, state, type TokenMode } from './state';
import { resetStats, updateStats } from './stats';
import { initTheme } from './theme';
import { isAllowedTokenURL } from './token';

const MODE_KEY = 'yolla.example.tokenMode';
const URL_KEY = 'yolla.example.tokenUrl';

function setTokenMode(mode: TokenMode): void {
  state.tokenMode = mode;
  els.srcNumber.checked = mode === 'number';
  els.srcPaste.checked = mode === 'paste';
  render();
}

async function init(): Promise<void> {
  initTheme();
  initLog();
  initKeypad();
  initSpeakerTest();
  initDebugInfo();
  initCall();
  startTimer();
  setInterval(updateStats, 1000);

  els.version.textContent = `SDK v${SDK_VERSION}`;
  resetStats();
  state.base = { app: { name: 'YollaWebExample', version: '0.1.0' } };

  const changeTokenMode = (mode: TokenMode): void => {
    store.set(MODE_KEY, mode);
    setTokenMode(mode);
  };
  els.tokenUrl.placeholder = DEFAULT_TOKEN_URL;
  const savedTokenURL = store.get(URL_KEY)?.trim() ?? '';
  const restoredTokenURL = isAllowedTokenURL(savedTokenURL) ? savedTokenURL : '';
  if (restoredTokenURL !== savedTokenURL) store.set(URL_KEY, restoredTokenURL);
  els.tokenUrl.value = restoredTokenURL;
  els.tokenUrl.onchange = () => store.set(URL_KEY, els.tokenUrl.value.trim());
  els.srcNumber.onchange = () => changeTokenMode('number');
  els.srcPaste.onchange = () => changeTokenMode('paste');
  const savedMode = store.get(MODE_KEY);
  setTokenMode(savedMode === 'number' || (savedMode === null && import.meta.env.DEV) ? 'number' : 'paste');

  const devicesReady = initDevices();
  setStatus('idle');
  // Listing devices is fast; wait for it briefly so the page appears complete instead of shifting when the lists arrive.
  await Promise.race([devicesReady, new Promise<void>((resolve) => setTimeout(resolve, 800))]);
  if (!isSecureContext) {
    showNotice('warn', 'This page is not a secure context', 'The microphone and WebRTC need http://localhost or https://. Calls will fail here.', { code: 'insecure_context' });
  }
  document.documentElement.removeAttribute('data-booting');
  await devicesReady;
  log('info', 'Ready');
}

init().catch((e: unknown) => log('error', `Start-up failed: ${errorMessage(e)}`));
