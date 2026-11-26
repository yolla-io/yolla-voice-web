//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { UUID_RE, randomUUID } from '../common/uuid';

/**
 * A `localStorage`-like store. The SDK keeps its device id in `localStorage`; this type only describes it.
 * @deprecated Not needed by apps: `resetDeviceIdentity()` takes no storage. Kept so existing imports compile.
 */
export interface KeyValueStorage {
  /** Returns the stored value, or `null`. */
  getItem(key: string): string | null;
  /** Stores a value. */
  setItem(key: string, value: string): void;
}

const DEVICE_IDENTITY_KEY = 'yolla.voice.instance-id';

/**
 * A stable per-browser id: a UUID kept in `localStorage`. It is the SIP `+sip.instance` and the platform's `deviceId`.
 * `localStorage` can be empty, blocked or cleared (private windows, "clear site data"), so the id is only as stable as
 * the browser lets it be; when storage is unavailable the SDK falls back to an id that lives as long as the page and
 * `isPersisted` is `false`.
 */
export class DeviceIdentity {
  readonly instanceID: string;
  readonly isPersisted: boolean;

  constructor(storage: KeyValueStorage | undefined = defaultStorage(), random: () => string = randomUUID) {
    let existing: string | null = null;
    try {
      existing = storage?.getItem(DEVICE_IDENTITY_KEY) ?? null;
    } catch {
      existing = null;
    }
    if (existing !== null && UUID_RE.test(existing.toLowerCase())) {
      this.instanceID = existing.toLowerCase();
      this.isPersisted = true;
      return;
    }
    const fresh = random().toLowerCase();
    let persisted = false;
    try {
      if (storage) {
        storage.setItem(DEVICE_IDENTITY_KEY, fresh);
        persisted = storage.getItem(DEVICE_IDENTITY_KEY) === fresh;
      }
    } catch {
      persisted = false;
    }
    this.instanceID = fresh;
    this.isPersisted = persisted;
  }

  /** `urn:uuid:<id>`: the platform's `deviceId`. */
  get deviceId(): string {
    return `urn:uuid:${this.instanceID}`;
  }

  private static sharedInstance: DeviceIdentity | undefined;
  static get shared(): DeviceIdentity {
    return (DeviceIdentity.sharedInstance ??= new DeviceIdentity());
  }

  /** Forgets the cached shared identity (the next use reads or creates it again). Used by `resetDeviceIdentity`. */
  static discardShared(): void {
    DeviceIdentity.sharedInstance = undefined;
  }
}

/**
 * Deletes the stored per-browser id (`localStorage` key `yolla.voice.instance-id`) and forgets the cached one, so the
 * next `VoiceClient` gets a new id. Offer this to users who ask to be forgotten (the id identifies the browser to the
 * platform). Call it while no call is active. The argument is optional and only for code that already passes
 * `localStorage`: the id is always kept in `localStorage`.
 */
export function resetDeviceIdentity(storage: { removeItem(key: string): void } | undefined = defaultStorage()): void {
  DeviceIdentity.discardShared();
  try {
    storage?.removeItem?.(DEVICE_IDENTITY_KEY);
  } catch {
    // blocked storage: nothing was stored
  }
}

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined; // access can throw (blocked site data)
  }
}
