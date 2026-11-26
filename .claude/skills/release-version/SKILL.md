---
name: release-version
description: Raise the SDK version and write its CHANGELOG section. Use for EVERY change to this repository (code, docs, examples, CI, release tooling) before committing or opening a merge request — each merge into main is released as a new npm version, and CI refuses a merge request that does not raise the version.
---

# Every change is a new version

Each merge into `main` is published: GitLab CI copies `main` to GitHub, and the release workflow publishes the
`package.json` version to npm (`@yolla-io/yolla-voice-web`) and creates the tag `vX.Y.Z` and a GitHub release. The GitLab job
`version` fails a merge request whose version is not higher than `main`'s or has no CHANGELOG section.

## Steps

1. Read the version on `main`: `git fetch origin && git show origin/main:package.json | grep '"version"'`.
2. Choose the next number ([semantic versioning](https://semver.org/)):
   - patch (`1.0.1` → `1.0.2`): fixes, internal changes, docs, examples, CI;
   - minor (`1.0.2` → `1.1.0`): new features, new public API that keeps the old one working;
   - major (`1.1.0` → `2.0.0`): a breaking change to the public API (`etc/yolla-voice-web.api.md` lost or changed a member);
   - pre-release (`1.1.0-beta.1`): published to the npm `next` dist-tag.

   Several commits in one merge request share one version.
3. Set it: `npm pkg set version=X.Y.Z` (this also changes `SDK_VERSION`).
4. In `CHANGELOG.md`, under `## [Unreleased]`, add `## [X.Y.Z] - YYYY-MM-DD` (today) with `### Added` / `### Changed` /
   `### Fixed` / `### Security` entries written for app developers. At the bottom, point `[Unreleased]` at
   `compare/vX.Y.Z...HEAD` and add `[X.Y.Z]: https://github.com/yolla-io/yolla-voice-web/compare/v<previous>...vX.Y.Z`.
5. Check: `node scripts/check-version.mjs <version on main>` and `node scripts/release-notes.mjs X.Y.Z`.
6. If the public API changed: `pnpm run api:update` and commit `etc/yolla-voice-web.api.md`.

## Rules

- Never reuse or lower a version; a published npm version cannot be published again.
- Commits are authored by `Yuriy Korolik` with an empty email; no other names, no AI attribution.
- Never push to `main` directly: work on a branch, the user opens and merges the merge request.
