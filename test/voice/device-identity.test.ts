import { describe, expect, it } from 'vitest';
import { DeviceIdentity, type KeyValueStorage, resetDeviceIdentity } from '../../src/voice/device-identity';

const KEY = 'yolla.voice.instance-id';
const ID_1 = '0d8f6c7a-1b2c-4d3e-8f9a-0b1c2d3e4f5a';
const ID_2 = '2b1a7c3e-9f4d-4e0a-8b6c-1d2e3f4a5b6c';

class MemoryStorage implements KeyValueStorage {
  items = new Map<string, string>();
  writes = 0;
  failing = false;
  getItem(key: string): string | null {
    if (this.failing) throw new Error('blocked');
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.failing) throw new Error('quota');
    this.items.set(key, value);
    this.writes += 1;
  }
}

describe('DeviceIdentity', () => {
  it('creates and persists the id on first use', () => {
    const storage = new MemoryStorage();
    const identity = new DeviceIdentity(storage, () => ID_1);
    expect(identity.instanceID).toBe(ID_1);
    expect(identity.isPersisted).toBe(true);
    expect(storage.getItem(KEY)).toBe(ID_1);
    const again = new DeviceIdentity(storage, () => ID_2); // a new instance reads the stored one
    expect(again.instanceID).toBe(ID_1);
    expect(again.isPersisted).toBe(true);
    expect(storage.writes).toBe(1);
  });

  it('regenerates when the stored value is not a UUID', () => {
    const storage = new MemoryStorage();
    storage.items.set(KEY, 'not-a-uuid');
    const identity = new DeviceIdentity(storage, () => ID_2);
    expect(identity.instanceID).toBe(ID_2);
    expect(storage.getItem(KEY)).toBe(ID_2);
    expect(identity.isPersisted).toBe(true);
  });

  it('accepts a stored upper-case UUID and normalises it', () => {
    const storage = new MemoryStorage();
    storage.items.set(KEY, ID_1.toUpperCase());
    expect(new DeviceIdentity(storage, () => ID_2).instanceID).toBe(ID_1);
  });

  it('falls back to an in-memory id when storage throws', () => {
    const storage = new MemoryStorage();
    storage.failing = true;
    const identity = new DeviceIdentity(storage, () => ID_1);
    expect(identity.instanceID).toBe(ID_1);
    expect(identity.instanceID).toBe(identity.instanceID);
    expect(identity.isPersisted).toBe(false);
  });

  it('is not persisted when the write does not stick', () => {
    const lossy: KeyValueStorage = { getItem: () => null, setItem: () => {} };
    expect(new DeviceIdentity(lossy, () => ID_1).isPersisted).toBe(false);
  });

  it('works without any storage', () => {
    const identity = new DeviceIdentity(undefined, () => ID_1);
    expect(identity.instanceID).toBe(ID_1);
    expect(identity.isPersisted).toBe(false);
  });

  it('default id is a UUID and the shared instance is stable', () => {
    const id = new DeviceIdentity(new MemoryStorage()).instanceID;
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(DeviceIdentity.shared).toBe(DeviceIdentity.shared);
    expect(DeviceIdentity.shared.instanceID).not.toBe('');
  });

  it('deviceId is the urn:uuid of the instance id', () => {
    expect(new DeviceIdentity(new MemoryStorage(), () => ID_2.toUpperCase()).deviceId).toBe(`urn:uuid:${ID_2}`);
  });
});

describe('DeviceIdentity without crypto.randomUUID (M5) and reset', () => {
  it('falls back to a v4 UUID from getRandomValues', async () => {
    const { vi } = await import('vitest');
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: <T extends ArrayBufferView>(a: T) => real.getRandomValues(a as never) });
    try {
      const id = new DeviceIdentity(new MemoryStorage());
      expect(id.instanceID).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(new DeviceIdentity(new MemoryStorage()).instanceID).not.toBe(id.instanceID);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resetDeviceIdentity removes the stored id and forgets the shared one', () => {
    class RemovableStorage extends MemoryStorage {
      removeItem(key: string): void {
        this.items.delete(key);
      }
    }
    const storage = new RemovableStorage();
    new DeviceIdentity(storage, () => ID_1);
    expect(storage.getItem(KEY)).toBe(ID_1);
    resetDeviceIdentity(storage);
    expect(storage.getItem(KEY)).toBeNull();
    expect(new DeviceIdentity(storage, () => ID_2).instanceID).toBe(ID_2);
  });

  it('resetDeviceIdentity tolerates blocked storage', () => {
    expect(() =>
      resetDeviceIdentity({
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {
          throw new Error('blocked');
        },
      }),
    ).not.toThrow();
  });
});
