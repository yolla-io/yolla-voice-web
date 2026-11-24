// What a consumer pays: the ESM build minified the way an app bundler does it, then gzipped. Fails above the budget so
// that the bundle cannot grow unnoticed. Raise BUDGET_GZIP only on purpose (and say why in the changelog).
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';

const BUDGET_GZIP = 42 * 1024;

const { outputFiles } = await build({
  entryPoints: ['dist/index.js'],
  bundle: true,
  minify: true,
  format: 'esm',
  write: false,
  logLevel: 'error',
});
const code = outputFiles[0].contents;
const gzip = gzipSync(code, { level: 9 }).length;
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log(`minified ${kb(code.length)}, gzip ${kb(gzip)} (budget ${kb(BUDGET_GZIP)})`);
if (gzip > BUDGET_GZIP) {
  console.error('Bundle size is over the budget.');
  process.exit(1);
}
