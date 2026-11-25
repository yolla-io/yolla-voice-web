# Audio devices

The SDK owns `getUserMedia` and the remote `<audio>` element, so it also owns device selection. You choose devices through the
client configuration and `Call` methods; you never touch the media element yourself.

## List devices

```ts
import { VoiceClient } from '@yolla-io/voice-web-sdk';

const client = new VoiceClient({ onAudioDevicesChanged: () => void refreshPickers() });

async function refreshPickers(): Promise<void> {
  const { inputs, outputs } = await client.listAudioDevices(); // AudioDevice[] each
  fillSelect(micSelect, inputs);
  fillSelect(speakerSelect, outputs);
  speakerSelect.disabled = !VoiceClient.supportsOutputDeviceSelection();
}
```

`AudioDevice` is `{ deviceId, label, kind: 'input' | 'output', isDefault }`.

- `listAudioDevices()` never throws. Where `enumerateDevices` is missing, both lists are empty.
- Labels may be empty before the browser grants microphone access. Refresh the list after the first call to show device names.
- You can store the browser device ID for this origin. If the saved device disappears or its ID changes, clear the choice and offer the picker again.
- `isDefault` marks the `default` pseudo-device where the browser lists one (Chromium); otherwise the first device of its kind.
- `onAudioDevicesChanged` fires on plug and unplug (`devicechange`). `client.dispose()` removes the listener.

## Choose devices for the next calls

```ts
const client = new VoiceClient({
  audio: { inputDeviceId: savedMicId, outputDeviceId: savedSpeakerId },
});
```

An explicit microphone is opened with `deviceId: { exact }`. If it is gone, `connect` rejects with `microphone_unavailable` rather
than silently using another one: catch it, clear the stored id and offer the picker. An output device the browser cannot select is
logged and ignored.

## Switch during a call

```ts
await call.setInputDevice(micSelect.value);       // new capture track, no renegotiation
await call.setOutputDevice(speakerSelect.value);
await call.setInputDevice(null);                  // null = system default
console.log(call.inputDeviceId, call.outputDeviceId); // current choice, null = default
```

- `setInputDevice` is all-or-nothing. If the new device cannot be opened, the old microphone stays live and the promise rejects.
  Switches are serialized. Mute, hold and DTMF carry over: a muted or held call stays silent across a switch.
- `setOutputDevice` applies to the remote audio and, best effort, to the call tones (where `AudioContext.setSinkId` exists). The choice
  holds for the rest of the call, including re-negotiations.

### When the microphone disappears

If the capture track ends (unplugged, permission revoked), the call is **not** ended; the other side just hears nothing. The delegate
is told:

```ts
callMicrophoneDidEnd: (call) => {
  void call.setInputDevice(null).catch(() => showMicrophonePicker());
},
```

## Errors

| Code | Raised by | Meaning |
| --- | --- | --- |
| `microphone_denied` | `connect`, `setInputDevice` | The user refused the microphone permission |
| `microphone_unavailable` | `connect`, `setInputDevice` | No usable microphone: none present, the chosen one is gone, or it is in use elsewhere |
| `media_failed` | `setInputDevice` | The new capture track could not be put in place; the old one stays |
| `invalid_call_state` | `setInputDevice` | The call already ended |
| `audio_output_unsupported` | `setOutputDevice` | The browser has no `setSinkId` |
| `audio_output_unavailable` | `setOutputDevice` | The speaker is gone or the browser refused it |

More detail on each code: [Errors](errors.md).

## Speaker availability

Hide the picker when `VoiceClient.supportsOutputDeviceSelection()` is `false`. If speaker selection is available but `outputs` is empty, refresh after microphone access is granted. Keep a system-default option for devices that the browser cannot select. See [Browser support](../browser-support.md#optional-features).
