//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { SIPError } from './error';
import { SIPHeaders } from './message/headers';
import { type SIPMessage, SIPRequest, SIPResponse, isRequest } from './message/message';
import { SIPURI } from './message/uri';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Parses one SIP message (one WebSocket frame). */
export function parseSIP(text: string): SIPMessage {
  let headEnd: number;
  let bodyStart: number;
  const crlf = text.indexOf('\r\n\r\n');
  const lf = text.indexOf('\n\n');
  if (crlf >= 0 && (lf < 0 || crlf <= lf)) {
    headEnd = crlf;
    bodyStart = crlf + 4;
  } else if (lf >= 0) {
    headEnd = lf;
    bodyStart = lf + 2;
  } else {
    headEnd = text.length;
    bodyStart = text.length;
  }
  const head = text.slice(0, headEnd);

  const lines: string[] = [];
  for (const raw of head.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.includes('\r')) throw SIPError.parse('bare CR in a header or start line');
    const first = line[0];
    if ((first === ' ' || first === '\t') && lines.length > 0) {
      lines[lines.length - 1] += ' ' + line.trim();
    } else {
      lines.push(line);
    }
  }
  while (lines.length > 0 && lines[0] === '') lines.shift();
  const startLine = lines[0];
  if (startLine === undefined || startLine === '') throw SIPError.parse('empty message');

  const headers = new SIPHeaders();
  for (const line of lines.slice(1)) {
    if (line === '') continue;
    const colon = line.indexOf(':');
    if (colon < 0) throw SIPError.parse(`bad header line: ${line}`);
    headers.add(line.slice(0, colon), line.slice(colon + 1).trim());
  }

  let body: string | undefined;
  if (bodyStart < text.length) {
    let bytes = encoder.encode(text.slice(bodyStart));
    const lenHeader = headers.get('Content-Length');
    if (lenHeader !== undefined && /^\d+$/.test(lenHeader.trim())) {
      const len = Number(lenHeader);
      if (len < bytes.length) bytes = bytes.slice(0, len);
    }
    body = bytes.length === 0 ? undefined : decoder.decode(bytes);
  }

  if (startLine.startsWith('SIP/2.0 ')) {
    const parts = startLine.split(' ').filter((p) => p !== '');
    const codeText = parts[1];
    const code = codeText !== undefined && /^\d+$/.test(codeText) ? Number(codeText) : NaN;
    if (parts.length < 2 || !(code >= 100 && code <= 699)) throw SIPError.parse(`bad status line: ${startLine}`);
    // The reason phrase is everything after the code, spaces included.
    const afterCode = startLine.slice('SIP/2.0 '.length).trimStart().slice(codeText!.length).trim();
    return new SIPResponse(code, afterCode, headers, body);
  }
  const parts = startLine.split(' ').filter((p) => p !== '');
  const method = parts[0];
  const target = parts[1];
  if (parts.length !== 3 || method === undefined || target === undefined || parts[2]!.toUpperCase() !== 'SIP/2.0') {
    throw SIPError.parse(`bad request line: ${startLine}`);
  }
  return new SIPRequest(method.toUpperCase(), SIPURI.parse(target), headers, body);
}

/** CR or LF in a start line or a header would split the message on the wire (header injection). */
function assertNoLineBreak(text: string, what: string): void {
  if (/[\r\n]/.test(text)) throw SIPError.parse(`${what} contains a line break`);
}

const ORDER = ['Via', 'Max-Forwards', 'Route', 'Record-Route', 'To', 'From', 'Call-ID', 'CSeq', 'Contact'];

export function serializeSIP(message: SIPMessage): string {
  if (isRequest(message)) {
    assertNoLineBreak(message.method, 'request method');
    assertNoLineBreak(message.uri.toString(), 'request URI');
  } else {
    assertNoLineBreak(message.reasonPhrase, 'reason phrase');
  }
  for (const h of message.headers.items) {
    assertNoLineBreak(h.name, `header name ${JSON.stringify(h.name)}`);
    assertNoLineBreak(h.value, `value of header ${h.name}`);
  }
  const startLine = isRequest(message)
    ? `${message.method} ${message.uri.toString()} SIP/2.0\r\n`
    : `SIP/2.0 ${message.statusCode} ${message.reasonPhrase}\r\n`;
  const items = message.headers.items;
  const ordered = [
    ...ORDER.flatMap((name) => items.filter((h) => h.name === name)),
    ...items.filter((h) => !ORDER.includes(h.name) && h.name !== 'Content-Length'),
  ];
  const bodyLength = message.body === undefined ? 0 : encoder.encode(message.body).length;
  return (
    startLine +
    ordered.map((h) => `${h.name}: ${h.value}\r\n`).join('') +
    `Content-Length: ${bodyLength}\r\n\r\n` +
    (message.body ?? '')
  );
}
