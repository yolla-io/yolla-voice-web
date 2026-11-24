// Fails when the public declaration files name internal layers (SIP, media, engine, gateway, stats transport).
// Comments are ignored: the check looks at declarations and type references only.
import { readFileSync } from 'node:fs';

const FORBIDDEN = /\b(SIP\w*|Media(?!Device|Stream|Track)\w*|NameAddr|AuthChallenge|\w*Engine|\w*Gateway|StatsNetwork\w*|Transport\w*|EventStream|APIClient|ByteRange)\b/;
let failed = false;

for (const file of ['dist/index.d.ts', 'dist/index.d.cts']) {
  const code = readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  code.split('\n').forEach((line, i) => {
    const m = FORBIDDEN.exec(line);
    if (m) {
      failed = true;
      console.error(`${file}:${i + 1}: internal name "${m[0]}" in public declarations: ${line.trim()}`);
    }
  });
}

if (failed) process.exit(1);
console.log('check:types ok: public declarations contain no internal names');
