//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

interface SIPParameter {
  name: string;
  /** `null` for a flag parameter (`;lr`). */
  value: string | null;
}

/** Splits at `separator` characters that are not inside a quoted string (a backslash escapes inside quotes). */
function splitOutsideQuotes(text: string, separator: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inQuotes = false;
    } else if (ch === '"') inQuotes = true;
    else if (ch === separator) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** Index of the first `needle` outside a quoted string at or after `from`, or -1. */
export function indexOutsideQuotes(text: string, needle: string, from = 0): number {
  let inQuotes = false;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inQuotes = false;
    } else if (ch === '"') inQuotes = true;
    else if (ch === needle) return i;
  }
  return -1;
}

/** Ordered `;name=value` parameter list; names compare case-insensitively. */
export class SIPParameters {
  items: SIPParameter[];

  constructor(items: SIPParameter[] = []) {
    this.items = items;
  }

  clone(): SIPParameters {
    return new SIPParameters(this.items.map((p) => ({ ...p })));
  }

  private find(name: string): SIPParameter | undefined {
    const n = name.toLowerCase();
    return this.items.find((p) => p.name.toLowerCase() === n);
  }

  /** The value of `name`; `undefined` when absent or when it is a flag. */
  value(name: string): string | undefined {
    return this.find(name)?.value ?? undefined;
  }

  has(name: string): boolean {
    return this.find(name) !== undefined;
  }

  set(name: string, value: string | null): void {
    const existing = this.find(name);
    if (existing) existing.value = value;
    else this.items.push({ name, value });
  }

  remove(name: string): void {
    const n = name.toLowerCase();
    this.items = this.items.filter((p) => p.name.toLowerCase() !== n);
  }

  toString(): string {
    return this.items.map((p) => (p.value === null ? `;${p.name}` : `;${p.name}=${p.value}`)).join('');
  }

  /** Parses `a=b;c;d=e` (a leading semicolon is not required). */
  static parse(text: string): SIPParameters {
    const result = new SIPParameters();
    for (const part of splitOutsideQuotes(text, ';')) {
      const trimmed = part.trim();
      if (trimmed === '') continue;
      const eq = trimmed.indexOf('=');
      if (eq >= 0) result.items.push({ name: trimmed.slice(0, eq), value: trimmed.slice(eq + 1) });
      else result.items.push({ name: trimmed, value: null });
    }
    return result;
  }
}
