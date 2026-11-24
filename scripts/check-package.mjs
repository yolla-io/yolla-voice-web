import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPnpm } from './run-pnpm.mjs';

const directory = mkdtempSync(join(tmpdir(), 'yolla-voice-package-'));
const archive = join(directory, 'sdk.tgz');
const output = process.argv[2];

try {
  runPnpm(['pack', '--out', archive]);
  runPnpm(['exec', 'publint', archive]);
  runPnpm(['exec', 'attw', archive, '--profile', 'node16']);
  if (output) copyFileSync(archive, output);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
