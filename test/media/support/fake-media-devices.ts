import { FakeMediaStream } from './fake-webrtc';

export interface FakeDeviceInfo {
  deviceId: string;
  label: string;
  kind: 'audioinput' | 'audiooutput' | 'videoinput';
}

/** `navigator.mediaDevices`: a device list, `getUserMedia` that honours `deviceId: { exact }`, and `devicechange`. */
export class FakeMediaDevices extends EventTarget {
  devices: FakeDeviceInfo[] = [
    { deviceId: 'default', label: 'Default - Built-in mic', kind: 'audioinput' },
    { deviceId: 'mic-builtin', label: 'Built-in mic', kind: 'audioinput' },
    { deviceId: 'mic-headset', label: 'USB headset', kind: 'audioinput' },
    { deviceId: 'default', label: 'Default - Speakers', kind: 'audiooutput' },
    { deviceId: 'spk-builtin', label: 'Speakers', kind: 'audiooutput' },
    { deviceId: 'cam', label: 'Camera', kind: 'videoinput' },
  ];
  requests: MediaStreamConstraints[] = [];
  streams: FakeMediaStream[] = [];
  /** `getUserMedia` rejects with this error name (`NotAllowedError`, ...). */
  failWith: string | undefined;
  enumerateError: Error | undefined;

  async enumerateDevices(): Promise<FakeDeviceInfo[]> {
    if (this.enumerateError) throw this.enumerateError;
    return this.devices.map((d) => ({ ...d }));
  }

  async getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream> {
    this.requests.push(constraints);
    if (this.failWith) throw Object.assign(new Error(this.failWith), { name: this.failWith });
    const audio = constraints.audio;
    const wanted = typeof audio === 'object' ? (audio.deviceId as { exact?: string } | undefined)?.exact : undefined;
    const inputs = this.devices.filter((d) => d.kind === 'audioinput');
    if (wanted !== undefined ? !inputs.some((d) => d.deviceId === wanted) : inputs.length === 0) {
      throw Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' });
    }
    const stream = FakeMediaStream.forDevice(wanted ?? 'default');
    this.streams.push(stream);
    return stream.asStream;
  }

  /** The OS plugged or removed a device. */
  changed(): void {
    this.dispatchEvent(new Event('devicechange'));
  }
}
