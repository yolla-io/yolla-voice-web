// Every change to the SDK ships as a new version: node scripts/check-version.mjs <version of the target branch>
// Fails when the package.json version is already published on npm, is lower than the target branch's, or has no
// CHANGELOG.md section. A version whose release failed (never published) may be released again.
import { readFileSync } from 'node:fs';

const base = process.argv[2];
if (!base) {
  console.error('usage: node scripts/check-version.mjs <version of the target branch>');
  process.exit(2);
}
const { name, version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/** [major, minor, patch, pre-release or null] of an X.Y.Z or X.Y.Z-pre version. */
function parse(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.]+))?$/.exec(v);
  if (!m) throw new Error(`${v} is not a release version (X.Y.Z or X.Y.Z-pre.N)`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? null];
}

/** Semantic-version order; a pre-release is lower than its release. Pre-release identifiers compare as text. */
function compare(a, b) {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  if (x[3] === y[3]) return 0;
  if (x[3] === null) return 1;
  if (y[3] === null) return -1;
  return x[3] < y[3] ? -1 : 1;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (compare(version, base) < 0) fail(`package.json version ${version} is lower than ${base} on the target branch`);

// The registry is the record of what was released: a published version can never be published again.
const response = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2f')}`, { headers: { Accept: 'application/json' } });
if (response.status !== 200 && response.status !== 404) fail(`npm registry answered ${response.status}; cannot check the version`);
const published = response.status === 200 ? Object.keys((await response.json()).versions ?? {}) : [];
if (published.includes(version)) {
  fail(`${name}@${version} is already published: raise the version in package.json and add its CHANGELOG.md section`);
}

const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
if (!changelog.split('\n').some((line) => line.startsWith(`## [${version}]`))) fail(`CHANGELOG.md has no "## [${version}]" section`);
console.log(`version ${version}: not published yet, target branch ${base}: ok`);
