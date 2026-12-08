# ADR-0013: Packaging hygiene and development workflow

- **Status**: Accepted
- **Date**: 2026-09-29 (Phase 1.1)

## Context

`vsce package` failed with `EISDIR` on the `.claude/skills` symlinks, and the macOS packaging script shipped a stale `dist/extension.js`. The work was done on one Mac and will be continued on a Linux machine, by the same developer.

## Decision

- `.vscodeignore` excludes agent files (`.claude/**`, `.agents/**`, `skills-lock.json`), `pnpm-workspace.yaml`, `.DS_Store` and bench/test bundles left in `dist/`.
- `vscode:prepublish` rebuilds the production bundle before every `vsce package`.
- Agent skills are not versioned (they can be downloaded again); the audit and the docs are.
- Branches start from `develop`; commits stay local until the code has been verified on the platforms it touches. Phases 1.1 and 1.2 were merged into the local `develop` on 2026-10-01 (`c5ebaba`), not pushed, pending a check on Linux.

## Consequences

- The darwin VSIX contains only the extension files (36 KB when measured in Phase 1.1).
- Pushing `develop` waits for the Linux check (docs/ROADMAP.md, Phase 2).

## Update (2026-12-08, 1.3.1): one runner per target platform

Moved here from the Linux implementation plan (now in `docs/archive/`), where it was §4.1. The release builds one package per platform on a runner of that platform, not both on one Linux runner: the macOS addon (`darwin_telemetry.node`) needs Apple Clang, the Mach headers and the macOS SDK frameworks (`IOKit`, `CoreFoundation`), which cannot be installed on a Linux runner with a toolchain that is reliable and licensed for it. The Linux package needs no native code. Each runner compiles, packages (`vsce package --target ...`) and checks its own VSIX; a last step attaches both to one GitHub Release. Since 1.3.1 both workflows (`ci.yml`, `release.yml`) call the same reusable `build.yml`; the runners, the VSIX contents check and the tag rules are in [CONTRIBUTING.md](../../CONTRIBUTING.md#continuous-integration-and-releases).

## Update (2026-12-08, 1.3.1): allowlist, CI, merges

- `.vscodeignore` is an allowlist since #55: everything is excluded and the VSIX contents are listed one by one (`dist/extension.js`, the native addon, the icon, README, CHANGELOG, LICENSE); `.github/scripts/check-vsix.sh` checks the exact list of each package in CI. Local bench bundles in `dist/` can no longer reach a package.
- Pushing `develop` no longer waits for anything: the Linux paths were checked on real machines for 1.3.0, and CI (#54) builds and tests every push and pull request.
- Branches are merged into `develop` with `git merge --no-ff`, so each issue stays one unit in the history. A commit listed in `.git-blame-ignore-revs` (today the Biome formatting commit, #55) must reach `develop` with its own hash: its branch is merged, not squashed or rebased.
