//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

/** Compact forms (RFC 3261 §7.3.3) of the headers the SDK reads. */
const COMPACT: Record<string, string> = { v: 'Via', f: 'From', t: 'To', i: 'Call-ID', m: 'Contact', l: 'Content-Length', c: 'Content-Type' };

/** The headers the SDK writes or reads, in their canonical spelling. Any other name passes through as written. */
const CANONICAL_NAMES = [
  'Via', 'From', 'To', 'Call-ID', 'CSeq', 'Contact', 'Max-Forwards', 'Route', 'Record-Route', 'Content-Length',
  'Content-Type', 'Supported', 'Allow', 'Accept', 'Expires', 'Min-Expires', 'User-Agent', 'Authorization', 'Reason',
  'Retry-After', 'Privacy',
];
const CANONICAL = new Map(CANONICAL_NAMES.map((n) => [n.toLowerCase(), n]));

/** Headers whose values may be comma-separated lists (RFC 3261 §7.3.1). */
const LIST_HEADERS = new Set(['via', 'route', 'record-route', 'contact', 'allow', 'supported', 'accept']);

export interface SIPHeader {
  name: string;
  value: string;
}

export function canonicalName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 1) {
    const full = COMPACT[trimmed.toLowerCase()];
    if (full) return full;
  }
  return CANONICAL.get(trimmed.toLowerCase()) ?? trimmed;
}

function key(name: string): string {
  return canonicalName(name).toLowerCase();
}

/** Splits on commas outside double quotes and angle brackets. */
function splitList(value: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;
  let angle = 0;
  let escaped = false;
  for (const ch of value) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inQuotes) {
      escaped = true;
      current += ch;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === '<' && !inQuotes) {
      angle += 1;
      current += ch;
    } else if (ch === '>' && !inQuotes) {
      angle = Math.max(0, angle - 1);
      current += ch;
    } else if (ch === ',' && !inQuotes && angle === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  const last = current.trim();
  if (last !== '') parts.push(last);
  return parts;
}

/** Ordered header list with case-insensitive names, compact forms and list splitting. */
export class SIPHeaders {
  items: SIPHeader[];

  constructor(items: SIPHeader[] = []) {
    this.items = items;
  }

  clone(): SIPHeaders {
    return new SIPHeaders(this.items.map((h) => ({ ...h })));
  }

  /** First value of `name`. */
  get(name: string): string | undefined {
    const k = key(name);
    return this.items.find((h) => h.name.toLowerCase() === k)?.value;
  }

  all(name: string): string[] {
    const k = key(name);
    return this.items.filter((h) => h.name.toLowerCase() === k).map((h) => h.value);
  }

  has(name: string): boolean {
    return this.get(name) !== undefined;
  }

  /** Values of a header, with comma-joined list headers split into elements. */
  values(name: string): string[] {
    const raw = this.all(name);
    return LIST_HEADERS.has(key(name)) ? raw.flatMap(splitList) : raw;
  }

  add(name: string, value: string): void {
    this.items.push({ name: canonicalName(name), value });
  }

  /** Replaces all occurrences with a single value at the position of the first one. */
  set(name: string, value: string): void {
    const k = key(name);
    if (!this.items.some((h) => h.name.toLowerCase() === k)) {
      this.add(name, value);
      return;
    }
    const kept: SIPHeader[] = [];
    let placed = false;
    for (const item of this.items) {
      if (item.name.toLowerCase() === k) {
        if (!placed) {
          kept.push({ name: canonicalName(name), value });
          placed = true;
        }
      } else {
        kept.push(item);
      }
    }
    this.items = kept;
  }

  remove(name: string): void {
    const k = key(name);
    this.items = this.items.filter((h) => h.name.toLowerCase() !== k);
  }
}
