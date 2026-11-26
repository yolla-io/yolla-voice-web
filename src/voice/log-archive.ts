//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

/** CRC-32 (IEEE 802.3), as the zip format wants it. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = (CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * A zip archive with one stored (uncompressed) file: the form the platform's log endpoint takes. A browser has no
 * built-in zip, and the log is a few hundred kilobytes of text, so a store-only writer replaces a compression library.
 * `modified` is written in MS-DOS time (local time, two-second resolution).
 */
export function zipSingleFile(name: string, content: string, modified: Date): Uint8Array {
  const encoder = new TextEncoder();
  const fileName = encoder.encode(name);
  const data = encoder.encode(content);
  const crc = crc32(data);
  const time = (modified.getHours() << 11) | (modified.getMinutes() << 5) | (modified.getSeconds() >> 1);
  const date = ((Math.max(modified.getFullYear(), 1980) - 1980) << 9) | ((modified.getMonth() + 1) << 5) | modified.getDate();

  const localSize = 30 + fileName.length;
  const centralSize = 46 + fileName.length;
  const out = new Uint8Array(localSize + data.length + centralSize + 22);
  const view = new DataView(out.buffer);

  // Fields shared by the local header and the central directory entry.
  const writeCommon = (at: number): void => {
    view.setUint16(at, 20, true); // version needed: 2.0
    view.setUint16(at + 2, 0x0800, true); // flags: UTF-8 file name
    view.setUint16(at + 4, 0, true); // method: stored
    view.setUint16(at + 6, time, true);
    view.setUint16(at + 8, date, true);
    view.setUint32(at + 10, crc, true);
    view.setUint32(at + 14, data.length, true); // compressed size
    view.setUint32(at + 18, data.length, true); // uncompressed size
    view.setUint16(at + 22, fileName.length, true);
  };

  view.setUint32(0, 0x04034b50, true);
  writeCommon(4);
  out.set(fileName, 30);
  out.set(data, localSize);

  const central = localSize + data.length;
  view.setUint32(central, 0x02014b50, true);
  view.setUint16(central + 4, 20, true); // version made by
  writeCommon(central + 6);
  // extra, comment, disk, internal and external attributes stay 0; the local header is at offset 0
  out.set(fileName, central + 46);

  const end = central + centralSize;
  view.setUint32(end, 0x06054b50, true);
  view.setUint16(end + 8, 1, true); // entries on this disk
  view.setUint16(end + 10, 1, true); // entries in total
  view.setUint32(end + 12, centralSize, true);
  view.setUint32(end + 16, central, true);
  return out;
}
