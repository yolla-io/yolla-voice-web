import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { crc32, zipSingleFile } from '../../src/voice/log-archive';

const modified = new Date(2026, 10, 24, 9, 30, 42);

describe('crc32', () => {
  it('matches the standard check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });
});

describe('zipSingleFile', () => {
  it('writes a local header, the stored data, a central directory entry and the end record', () => {
    const zip = zipSingleFile('a.log', 'héllo', modified);
    const view = new DataView(zip.buffer);
    const data = new TextEncoder().encode('héllo');
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint16(6, true)).toBe(0x0800); // UTF-8 names
    expect(view.getUint16(8, true)).toBe(0); // stored
    expect(view.getUint32(14, true)).toBe(crc32(data));
    expect(view.getUint32(18, true)).toBe(data.length);
    expect(view.getUint16(26, true)).toBe(5);
    const central = 30 + 5 + data.length;
    expect(view.getUint32(central, true)).toBe(0x02014b50);
    const end = central + 46 + 5;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(1);
    expect(view.getUint32(end + 16, true)).toBe(central);
    expect(zip.length).toBe(end + 22);
  });

  it('encodes the modification time as MS-DOS date and time', () => {
    const view = new DataView(zipSingleFile('a', '', modified).buffer);
    expect(view.getUint16(10, true)).toBe((9 << 11) | (30 << 5) | 21);
    expect(view.getUint16(12, true)).toBe(((2026 - 1980) << 9) | (11 << 5) | 24);
  });

  it('is accepted by an independent unzip tool', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zip-'));
    try {
      const file = join(dir, 'logs.zip');
      writeFileSync(file, zipSingleFile('yolla-voice-web.log', 'line one\nline two ✓\n', modified));
      const out = execFileSync('python3', ['-I', '-c', 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;sys.stdout.buffer.write(z.read(z.namelist()[0]))', file]);
      expect(out.toString('utf8')).toBe('line one\nline two ✓\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
