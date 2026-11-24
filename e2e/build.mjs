// Builds what the e2e suite loads: the media layer for the page and the SIP codec for the Node mock gateway.
// The public bundle (dist/index.js) comes from `pnpm run build`.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'e2e', '.build');
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [join(root, 'e2e/entry.ts')],
  outfile: join(out, 'media.js'),
  bundle: true,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
  sourcemap: 'inline',
  tsconfig: join(root, 'tsconfig.json'),
});
await build({
  entryPoints: [join(root, 'e2e/sip-entry.ts')],
  outfile: join(out, 'sip-codec.mjs'),
  bundle: true,
  format: 'esm',
  target: 'node20',
  platform: 'node',
  tsconfig: join(root, 'tsconfig.json'),
});
// The page under test: its imports of the two bundles stay URLs (the static server serves them).
await build({
  entryPoints: [join(root, 'e2e/app/app.ts')],
  outfile: join(out, 'app.js'),
  bundle: true,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
  sourcemap: 'inline',
  external: ['/dist/index.js', '/media.js'],
  tsconfig: join(root, 'tsconfig.json'),
});
copyFileSync(join(root, 'e2e/app/app.html'), join(out, 'app.html'));
writeFileSync(join(out, 'blank.html'), '<!doctype html><meta charset="utf-8"><title>e2e</title><body></body>\n');
console.log('e2e build ok');
