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
- **Labels are empty until the microphone permission was granted once** on your origin (after the first call, or after any
  `getUserMedia`). List again after the first call to show names.
- Ids are stable per origin and browser profile, so you can store the user's choice.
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

## Browser differences

Microphone selection needs no special API and works wherever `getUserMedia` accepts a `deviceId`. Speaker selection depends on
`HTMLMediaElement.setSinkId`:

| Browser | Choose microphone | Choose speaker |
| --- | --- | --- |
| Chrome, Edge (Chromium) | yes | yes |
| Firefox | yes | 116 and later |
| Safari (macOS, iOS) | yes | no: `audio_output_unsupported`; `supportsOutputDeviceSelection()` is `false`; the speaker follows the system output |

Safari does not list output devices at all (`outputs` is empty). Hide or disable the speaker picker when
`VoiceClient.supportsOutputDeviceSelection()` is `false`. See also [Browser support](../browser-support.md).
