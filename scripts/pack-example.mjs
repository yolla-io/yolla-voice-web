// Install the same package layout a registry consumer gets.
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPnpm } from './run-pnpm.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const example = join(root, 'example');
const out = join(example, '.sdk');
mkdirSync(out, { recursive: true });
runPnpm(['pack', '--out', join(out, 'yolla-io-yolla-voice-web.tgz')], { cwd: root });
// Reinstall the freshly packed tarball even when its version and filename stayed the same.
runPnpm(['install', '--no-lockfile', '--force'], { cwd: example });
