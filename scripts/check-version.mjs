// Every change to the SDK ships as a new version: node scripts/check-version.mjs <version of the target branch>
// Fails unless package.json has a higher semantic version than the target branch and CHANGELOG.md has its section.
import { readFileSync } from 'node:fs';

const base = process.argv[2];
if (!base) {
  console.error('usage: node scripts/check-version.mjs <version of the target branch>');
  process.exit(2);
}
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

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

if (compare(version, base) <= 0) {
  console.error(`package.json version ${version} must be higher than ${base} on the target branch: every change is released`);
  process.exit(1);
}
const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
if (!changelog.split('\n').some((line) => line.startsWith(`## [${version}]`))) {
  console.error(`CHANGELOG.md has no "## [${version}]" section`);
  process.exit(1);
}
console.log(`version ${version} (target branch ${base}): ok`);
