# Contributing to MiraBar

How to build, test and package MiraBar, and how the CI and the releases work. What the extension does and how to use it: [README.md](README.md). How it works inside: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Why it is built this way: [docs/adr/](docs/adr/README.md). What is planned: [docs/ROADMAP.md](docs/ROADMAP.md).

## Prerequisites

- **Node.js 24.23.0**, the version in [`.node-version`](.node-version) (`engines.node` is `>=24`). The extension itself runs on the Node of the VS Code extension host (VS Code 1.123 or later, Node 24).
- **pnpm 11.29.0**, pinned by `packageManager` in `package.json`. With Node's corepack: `corepack enable`, then `pnpm` picks the pinned version.
- **macOS with the Xcode command line tools** only to compile and test the native addon (`darwin-arm64`). Everything else works on Linux and macOS.

```bash
pnpm install
```

## Run the extension

Open the folder in VS Code and press **F5** (*Run Extension*). The `watch` task rebuilds `dist/extension.js` on every change, reports each build in the terminal and shows compile errors in the Problems panel. Reload the Extension Development Host window (`Developer: Reload Window`) to load a new build.

```bash
pnpm run build           # production bundle, dist/extension.js
pnpm run typecheck       # src/ and test/, plus the build and test scripts (checkJs)
```

On macOS, compile the native addon first (it goes to `dist/native/`):

```bash
pnpm run compile:native
DEBUG=1 pnpm run compile:native   # AddressSanitizer build, for leak and memory checks
```

## Code style

[Biome](https://biomejs.dev) is the linter and the formatter (`biome.jsonc`):

```bash
pnpm run lint            # warnings fail too
pnpm run format          # rewrite files
pnpm run format:check    # what CI runs
```

The formatting commit is listed in `.git-blame-ignore-revs`, so `git blame` can skip it:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

Comments and documentation are in English. The TypeScript options are strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, ...): fix the type instead of casting it.

## Tests

```bash
# Unit tests, any OS (test/unit: mocked sysfs trees, a fake native addon, renderers, settings):
pnpm test

# On this machine (test/host): the platform's providers or the native addon, and the extension's
# behaviour outside VS Code (schedule, tooltips, minimums, settings panel, lifecycle):
pnpm run test:host

# Heap growth of the running extension over 15 s at 200 ms Live (opt-in, about 20 s):
pnpm run test:soak

# One file or one test, any node:test option (TypeScript files are bundled first):
node test/harness/run-ts.mjs --test-name-pattern="rescan" test/unit/linux-temp.test.ts

# Native leak and cost probe (macOS): microseconds per call, RSS growth, Mach host port references
node --expose-gc test/leak-darwin.mjs
```

`bash test/verify-macos.sh` runs every check in order on a Mac and writes a Markdown report to `docs/verification/` (the reports there are history). The strategy is in [ADR-0014](docs/adr/0014-verification-strategy.md).

## Measurements

The refresh minimums come from measurements ([ADR-0010](docs/adr/0010-refresh-minimums-from-measurements.md), derivation in [ARCHITECTURE](docs/ARCHITECTURE.md#refresh-floors)). Measure on a machine at its usual load, with no other work running, and compare before and after in one session:

```bash
pnpm run bench:extension   # extension CPU per read, per section and per configuration (run first)
pnpm run bench:darwin      # macOS: cost per read of each source, sensor and battery refresh periods
pnpm run bench:linux       # Linux: cost per read (thread, process, system), latency at 200 ms, V8 heap and GC
```

## Package

```bash
pnpm run package:linux-x64       # mirabar-linux-x64-<version>.vsix
pnpm run package:darwin-arm64    # compiles the addon first (macOS only)
```

The VSIX holds an explicit list of files ([`.vscodeignore`](.vscodeignore): everything is excluded, then each file is listed). `.github/scripts/check-vsix.sh` checks a package against the exact list of entries it must contain; the list repeats `.vscodeignore` on purpose, so a change to the contents means changing both:

```bash
bash .github/scripts/check-vsix.sh linux-x64 mirabar-linux-x64-<version>.vsix
```

This file, the tests and the documentation are not part of the VSIX.

## Continuous integration and releases

- **CI** ([`ci.yml`](.github/workflows/ci.yml)) runs on every push to `develop` and `main` and on every pull request. [`build.yml`](.github/workflows/build.yml), shared with the release workflow, runs one job per target: `linux-x64` on `ubuntu-26.04` and `darwin-arm64` on `macos-26`. Each job installs with `pnpm install --frozen-lockfile --ignore-scripts` (no cache), packages the VSIX, runs `pnpm test` and `pnpm run test:host` and checks the VSIX contents. The Linux job also runs `typecheck`, `lint` and `format:check`.
- **Dependabot** opens grouped pull requests against `develop` on Mondays for the GitHub Actions and the npm dependencies, only for versions at least 7 days old; nothing is merged automatically. The actions are pinned by commit SHA. `.node-version` and `packageManager` are bumped by hand.
- **Release** ([`release.yml`](.github/workflows/release.yml)): push a tag `vX.Y.Z` that equals the `version` in `package.json` and points at a commit on `main`. The workflow builds both packages, then creates the GitHub Release "MiraBar vX.Y.Z" with both VSIX files and the notes of the `## [X.Y.Z]` section of [CHANGELOG.md](CHANGELOG.md). The guard (`.github/scripts/release-guard.sh`) refuses any other tag, a tag with a suffix such as `-rc.1` (there are no pre-releases), a tag that is not on `main`, and a version that already has a release.
- A published release and its tag are never replaced: a fix is a new patch version.
- To test the pipeline without releasing, run it on a branch. It builds both VSIX and publishes nothing:

```bash
gh workflow run release.yml --ref develop
gh run watch
gh run download <run-id>        # artifacts: mirabar-linux-x64 and mirabar-darwin-arm64
```

## Workflow

- Branches start from `develop` and are merged into it with `git merge --no-ff`, so each issue stays one unit in the history. A commit listed in `.git-blame-ignore-revs` (a formatting-only commit) must reach `develop` with its own hash: merge its branch, do not squash or rebase it. `develop` goes to `main` for a release.
- One theme per commit, with a message such as `fix(linux): ...`, `docs: ...`, `refactor: ...`, `test: ...`, `build: ...`, `ci: ...`, referring to the issue number.
- Before a pull request: `pnpm run typecheck`, `pnpm run lint`, `pnpm run format:check`, `pnpm test` and `pnpm run test:host` pass. A change to the native addon needs the macOS checks above.
- A decision that is hard to reverse gets an ADR ([ADR-0001](docs/adr/0001-record-architecture-decisions.md)).
