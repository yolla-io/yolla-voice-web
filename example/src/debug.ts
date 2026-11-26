// Debug info for bug reports: state, error codes, numbers and the browser. Never the token, the number or any credential.
import { SDK_VERSION, VoiceClient } from '@yolla-io/yolla-voice-web';
import { els } from './dom';
import { copyText } from './log';
import { state } from './state';

export function initDebugInfo(): void {
  els.copyDebug.onclick = () => {
    const call = state.call;
    const info = {
      sdk: SDK_VERSION,
      userAgent: navigator.userAgent,
      tokenSource: state.tokenMode === 'number' ? 'token url' : 'pasted token',
      state: call?.state ?? 'idle',
      endReason: call?.endReason ?? state.lastEnd,
      lastErrors: state.lastErrors,
      stats: call ? call.stats().media : null,
      audio: {
        input: call?.inputDeviceId ?? (els.mic.value || null),
        output: call?.outputDeviceId ?? (els.speaker.value || null),
        outputSelectionSupported: VoiceClient.supportsOutputDeviceSelection(),
      },
      secureContext: isSecureContext,
    };
    return copyText(JSON.stringify(info, null, 2), els.copyDebug, 'Debug info');
  };
}
