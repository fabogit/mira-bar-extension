# Project Roadmap & Implementation Milestones

## 1. Vision & Core Architectural Principles

MiraBar is designed as an ultra-lightweight, zero-overhead hardware telemetry monitor for the Visual Studio Code Status Bar.

* **Strict SLA Budget**: Target total CPU overhead must remain strictly below **0.5% of a single core**, and every read taking at most **250 µs** of extension host thread time at 200 ms polling (the 1 ms of Phase 1.1 was replaced by this figure in Phase 2, #5).
* **Zero Child Process Spawning**: Invocations of external shell utilities (`top`, `htop`, `df`, `vm_stat`, `wmic`, `powershell`) are strictly prohibited to prevent process creation overhead, IPC lag, and CPU spikes.
* **In-Process Telemetry**:
  * **POSIX/Darwin**: Direct Mach kernel system calls, `IOKit` framework bindings, and POSIX `statfs`.
  * **POSIX/Linux**: In-process virtual filesystem parsing (`/proc`, `/sys`) with microsecond-range reads (measured with `bench:linux`: cost per read, latency at 200 ms, V8 heap and GC).
  * **Win32/Windows**: Direct Win32 API bindings (PDH, `GlobalMemoryStatusEx`, `GetSystemPowerStatus`, `GetDiskFreeSpaceExW`).
* **Decoupled Platform Architecture**: Telemetry collection is isolated behind the `TelemetryPlatformProvider` interface (`src/platform/interface.ts`), allowing the UI status bar items, configuration system, and tooltip rendering to remain platform-agnostic while presenting a modular, platform-tailored view.

* **Decisions**: the reasons behind the architecture are recorded as ADRs in [`docs/adr/`](adr/README.md).

### Status at a glance (2026-12-08)

| Phase | Platform | Status | Next step |
| :--- | :--- | :--- | :--- |
| 0 – Foundation & Linux genesis (v1.0.x) | Linux | Done, beta on GitHub Releases | — |
| 1 – Apple Silicon native overhaul (v1.1.0) | macOS | Done, shipped in 1.2.0 | — |
| 1.1 – Darwin memory safety & native refactor (v1.2.0) | macOS (shared code) | Done, released in 1.2.0; verified on an M4 and on a Linux laptop | — |
| 1.2 – Per-section refresh & measured minimums (v1.2.0) | All platforms (measured on macOS) | Done, released in 1.2.0; verified on an M4 and on a Linux laptop | — (per-platform minimums done in 1.3.0) |
| 1.3 – Name and namespace: MiraBar (v1.2.0) | All | Done, released in 1.2.0 | Marketplace and Open VSX ([#67](https://github.com/fabogit/mira-bar-extension/issues/67)) |
| 2 – Linux modernization & parity (v1.3.0) | Linux | Done, released in 1.3.0; verified on a Linux laptop | Checks on battery (real discharge, battery `temp` file) and the VSIX installed on the Linux desktop (section 5, open items) |
| 2.1 – Codebase polish & Linux read latency (v1.3.1) | All (Linux for #40) | In progress on `develop` (not released): #40, #42–#49, #50–#55 and #61–#64 done, the documentation (#56–#59) in review; milestone [v1.3.1](https://github.com/fabogit/mira-bar-extension/milestone/7) | The macOS checks (#60, #65, #66), then the release |
| 3 – Windows (v1.4.0) | Windows | Not started | Blueprint (#7) |
| 4 – Localization (v1.5.0) | All | Backlog | — |
| Cross-platform backlog | All | Planned, unscheduled | Inactive window first (smallest change, also the base for sharing across windows) |

Phase 2 shipped on 2026-10-03 as **1.3.0** ([v1.3.0](https://github.com/fabogit/mira-bar-extension/releases/tag/v1.3.0)). Phases 1.1 to 1.3 shipped on 2026-10-01 as **1.2.0**, the first MiraBar release ([v1.2.0](https://github.com/fabogit/mira-bar-extension/releases/tag/v1.2.0), VSIX for `darwin-arm64` and `linux-x64` on GitHub Releases; release notes in [CHANGELOG.md](../CHANGELOG.md)). The shared code was checked on macOS (Apple M4) and on a Linux laptop with real sensors, cpufreq and battery before the tag. The Marketplace is not published yet ([#67](https://github.com/fabogit/mira-bar-extension/issues/67)): publisher `fabogit`, a token, then `vsce publish --packagePath <vsix>` for each platform.

The name and the `mirabar.*` namespace are set in [ADR-0015](adr/0015-name-and-settings-namespace.md). The first MiraBar release takes 1.2.0, so the later milestones move one minor up: Linux 1.3.0, Windows 1.4.0, localization 1.5.0 (the GitHub milestones were renamed accordingly). Phases 1.1–1.3 are tracked after the fact in the closed milestone [v1.2.0](https://github.com/fabogit/mira-bar-extension/milestone/6) (#37, #38, #39). Beta interval settings removed in 1.2.0 are named without prefix.

---

## 2. Phase 0: Foundation & Linux Genesis (v1.0.0 – v1.0.1) [COMPLETED]

> Milestone: [**`v1.0.1 - Foundation & Linux Genesis`**](https://github.com/fabogit/mira-bar-extension/milestone/1) • **Status: Closed** (Tags: [`v1.0.0`](https://github.com/fabogit/mira-bar-extension/releases/tag/v1.0.0), [`v1.0.1`](https://github.com/fabogit/mira-bar-extension/releases/tag/v1.0.1))

The foundational phase established the core extension functionality, UI widgets, configuration toggles, and initial Linux telemetry engine.

- [x] [#17](https://github.com/fabogit/mira-bar-extension/issues/17) **Initial Linux Telemetry Architecture**:
  - Implemented initial virtual filesystem readers for `/proc/stat` and `/proc/meminfo`.
- [x] [#18](https://github.com/fabogit/mira-bar-extension/issues/18) **Hardware Thermal Detection**:
  - Prototyped hardware thermal detection across `/sys/class/hwmon` and `/sys/class/thermal`.
- [x] [#19](https://github.com/fabogit/mira-bar-extension/issues/19) **Battery Telemetry**:
  - Built battery status detection via `/sys/class/power_supply`.
- [x] [#20](https://github.com/fabogit/mira-bar-extension/issues/20) **Multi-Item Status Bar UI Engine**:
  - Modular status bar items for CPU Usage, CPU Frequency, CPU Temperature, RAM Usage, Battery Level, and Primary Disk Utilization.
  - Priority ordering and alignment within the VS Code Status Bar (`vscode.StatusBarAlignment.Right`).
- [x] [#21](https://github.com/fabogit/mira-bar-extension/issues/21) **Interactive Command & Configuration System**:
  - Granular toggles (`mirabar.show.*`) for each metric.
  - Configurable update intervals and alert thresholds.
  - Interactive commands registered in `package.json`:
    - `mirabar.refresh`: Force immediate telemetry refresh.
    - `mirabar.toggleTooltipMode`: Switch between Live and Static tooltips.
    - `mirabar.toggleCpuLayout`: Toggle CPU per-core layout (Table vs List).
    - `mirabar.toggleLoadFormat`: Toggle system load format (Percent vs Value).
    - `mirabar.toggleDiskMultiDisplay`: Toggle multi-disk display (All vs Most-Full).
- [x] [#22](https://github.com/fabogit/mira-bar-extension/issues/22) **Rich Markdown Tooltip Layout**:
  - ASCII visual gauge bars for RAM, Swap, and Storage capacity.
  - Tabular layout for per-core CPU breakdown.
- [x] **Beta Distribution**: VSIX packages on GitHub Releases (v1.0.0, v1.0.1), not on a marketplace.

---

## 3. Phase 1: Apple Silicon Native Overhaul & Core Refactoring (v1.1.0) [COMPLETED]

> Milestone: [**`v1.1.0 - Apple Silicon Native Overhaul & Core Refactoring`**](https://github.com/fabogit/mira-bar-extension/milestone/2) • **Status: Closed** (Commit: [`f4bd90c`](https://github.com/fabogit/mira-bar-extension/commit/f4bd90c))

Phase 1 restructured the codebase into a strict modular architecture, eliminated technical debt, decoupled storage tracking, and introduced an ultra-fast C++ native addon for Darwin on Apple Silicon.

- [x] [#23](https://github.com/fabogit/mira-bar-extension/issues/23) **Architectural Modernization & Cleanup**:
  - Formulated the unified `PlatformProvider` interface (`src/types.ts`).
  - Implemented dynamic runtime factory resolution (`src/platform/factory.ts`).
  - Purged 5 legacy orphaned providers (`src/providers/` v1.0.1 dead code).
- [x] [#24](https://github.com/fabogit/mira-bar-extension/issues/24) **Decoupled POSIX Disk Provider (`src/disk/disk_provider.ts`)**:
  - Replaced legacy filesystem readers with Node.js `fs.promises.statfs`.
  - Completely decoupled disk telemetry from VS Code runtime APIs for cross-platform POSIX execution.
- [x] [#25](https://github.com/fabogit/mira-bar-extension/issues/25) **Native C++ Mach/IOKit Addon (`darwin_telemetry.node`)**:
  - Direct Mach kernel `host_processor_info` calls for instantaneous CPU core ticks.
  - In-process Apple Silicon SMC/PMU thermal telemetry (monitoring 24 die sensors with peak detection).
  - Apple Smart Battery telemetry via IOKit (cycle count, actual capacity, design capacity, discharge rate, health %).
  - Mach virtual memory statistics (`host_statistics64`) capturing memory pressure, wired RAM, and compressed memory.
- [x] [#26](https://github.com/fabogit/mira-bar-extension/issues/26) **Hardware Topology Detection**:
  - Distinguishing Performance (P-Cores) and Efficiency (E-Cores) via `sysctlbyname`.
- [x] [#27](https://github.com/fabogit/mira-bar-extension/issues/27) **Normalized System Load Average**:
  - Calculated across available physical execution cores, toggleable between percentage and raw queue depth.
- [x] [#28](https://github.com/fabogit/mira-bar-extension/issues/28) **In-Process SoC Thermal Telemetry**:
  - Unprivileged `IOHIDEventSystemClient` event tap sampling 24 die sensors with peak detection.
- [x] [#29](https://github.com/fabogit/mira-bar-extension/issues/29) **Apple Smart Battery Telemetry**:
  - IOKit registry query extracting cycle count, actual capacity, design capacity, discharge rate, and health %.
- [x] [#30](https://github.com/fabogit/mira-bar-extension/issues/30) **Mach Virtual Memory Statistics**:
  - Capturing memory pressure, wired RAM, and compressed memory dynamics.
- [x] [#31](https://github.com/fabogit/mira-bar-extension/issues/31) **Toolchain & Automated Test Suite**:
  - Zero-dependency Clang compilation script (`native/darwin/compile.sh`).
  - Native Apple Silicon smoke test (`test/smoke-darwin.mjs`).
  - Cross-platform end-to-end integration test (`test/integration.ts`, now `test/host/integration.test.ts`).
  - Linux baseline smoke test (`test/smoke-linux.ts`, now `test/host/smoke-linux.test.ts`).
- [x] [#32](https://github.com/fabogit/mira-bar-extension/issues/32) **Ecosystem & Build Modernization**:
  - Modernized engine requirements: `engines.vscode: ^1.105.0`, `engines.node: >=20.0.0`.
  - Aligned development dependencies: `@types/node: ^22.0.0`, `@types/vscode: ~1.105.0`, `@vscode/vsce: ^3.9.0`.
  - Automated targeted packaging for `darwin-arm64`.

---

## 4. Phase 1.1: Darwin Memory Safety & Native Refactor (v1.2.0) [COMPLETED]

> Milestone: [**`v1.2.0 - MiraBar: Architecture & Namespace Modernization`**](https://github.com/fabogit/mira-bar-extension/milestone/6) • **Status: Closed** (Tag: [`v1.2.0`](https://github.com/fabogit/mira-bar-extension/releases/tag/v1.2.0)) • Issue: [#37](https://github.com/fabogit/mira-bar-extension/issues/37)
>
> Branch: `fix/darwin-memory` (from `develop`, local commits) • **Status: Done, verified in VS Code on Apple Silicon (2026-10-01)** • Audit: [`docs/archive/audit-darwin-memory-2026-09.md`](archive/audit-darwin-memory-2026-09.md)

Phase 1.1 fixes the resource leaks and per-tick overhead found in the Darwin native addon and in the extension lifecycle, corrects the memory pressure and battery metrics, and reworks the refresh model and settings UI. Native changes are verified on Apple Silicon with `test/leak-darwin.mjs`, `lsmp` and `leaks`, and on Linux with mocked Apple APIs under ASan/UBSan/TSan.

- [x] **Build & Test Baseline**:
  - `compile.sh` flags: `-mmacosx-version-min=11.0`, `NAPI_VERSION=8`, `-Wextra`, availability warnings, hidden visibility; `DEBUG=1` ASan variant. Same warnings in `binding.gyp`.
  - Native leak & cost probe `test/leak-darwin.mjs` (µs/call, RSS growth, Mach host port refs).
  - `pnpm run typecheck` covers `src/` and `test/` (`test/tsconfig.json`); the stale `test/smoke.mjs` (imported the removed `src/providers/`) is gone.
- [x] **Leak Fixes**:
  - Host port acquired once and released (`mach_host_self()` send-right leak, 3 urefs per tick).
  - Polling timer can no longer be re-armed after `deactivate()`.
  - Recreated status bar items no longer accumulate in `context.subscriptions`.
- [x] **RAII Native Core**:
  - `CFRef<T>`, `IOObject`, `MachSendRight`, `VmRegion` wrappers; per-env `AddonState` with `napi_set_instance_data` finalizer.
  - Type-checked CoreFoundation getters; `napi_status` checked on every call.
- [x] **Per-Tick Overhead Reduction**:
  - Hidden widgets are not sampled.
  - Cached `IOHIDEventSystemClient` and classified thermal sensors.
  - Battery: `IOPowerSources` on each battery sample, `AppleSmartBattery` registry snapshot at most every 30 s (on the M4 the mAh values live in the `BatteryData` sub-dictionary, so single-key reads are not enough).
  - Zero-allocation CPU ticks (`Uint32Array` double buffer, wrap-safe 32-bit deltas).
- [x] **Correctness**:
  - Memory pressure from `kern.memorystatus_level` / `kern.memorystatus_vm_pressure_level` (replaces `vm.memory_pressure`, which is not a percentage).
  - Battery capacities in mAh from `BatteryData`; "Nominal vs Design" instead of "Battery Health" (macOS "Maximum Capacity" uses an internal calculation not exposed to apps: 100% vs 99.4% on the test M4).
  - macOS 11 compatibility (`MACH_PORT_NULL` instead of `kIOMainPortDefault`).
  - Native loader no longer resolves `.node` files from `process.cwd()`.
- [x] **Thermal Sampling Off the Extension Host Thread**:
  - Measured on Apple M4: `getDieTemperature()` cost ~18 ms per call (24 tdie + NAND + battery sensors), above the 1 ms target of that phase (the budget is now 250 µs, see section 1).
  - Profiled with `native/darwin/tools/hid_bench.cc`: cost evenly spread (~0.6 ms per sensor IPC), no single slow sensor.
  - Native background sampler (`ThermalSampler`): `getDieTemperature(maxAgeMs)` returns the latest reading in ~2 µs and asks the worker for a new pass when it is older than requested.
- [x] **Refresh Model** (superseded by the per-section model of Phase 1.2):
  - `updatefrequencyms` (200-15000 ms, removed in 1.2.0) is the clock: status bar values every tick, Live tooltips every tick.
  - `refreshMs` per section (200 ms to 1 h, removed in 1.2.0): Static tooltip auto-refresh and sampling interval for battery, disk and temperature. Minimum 2000 ms for temperature; minimum 2000 ms for battery and disk unless `allowFastBatteryDiskRefresh` is enabled (flagged as a performance cost). Replaced the pre-release `refreshSeconds`.
  - Half-tick tolerance so an interval equal to the tick fires every tick; update time with tenths of a second below 1000 ms; a click refreshes everything.
  - Configuration changes debounced (100 ms) so slider drags do not recreate the widgets on every step.
- [x] **Final Check**:
  - Hidden CPU, load and memory widgets are no longer sampled (only temperature and battery were gated before).
  - Live tooltips of battery, disk and temperature rebuilt only when a new reading arrives (was 5 times a second at 200 ms).
  - `statfs` off the tick: a dead network mount cannot freeze the status bar; at most one pending request per set of paths, and removing the mount from `mirabar.disk.drives` recovers at once.
  - Configuration read once per change instead of twice per tick; activation generation guard for late callbacks.
  - Linux: cores without `cpufreq` skipped (no failing reads per tick), cores rescanned once a minute for hotplug.
- [x] **Settings Widget & Panel**:
  - Gear status bar widget: tooltip with the current values and quick toggles; click opens a webview settings panel (preset sliders plus millisecond fields, visibility, drag-and-drop order, units, disk options). Strict CSP with nonce; rows updated in place so external changes never interrupt typing or dragging.
  - The panel writes validated values to the user settings (single source of truth); stored values are never rewritten by unrelated edits. Data tooltips keep only metrics, update time and Settings / Refresh links.
- [x] **Configurable Widget Order**:
  - `mirabar.order` mapped to status bar priorities, applied live; unknown or duplicate entries are dropped and missing ones keep their default position.
- [x] **Verification in VS Code on Apple Silicon** (2026-10-01): VSIX installed on an M4; settings panel and Static/Live tooltips checked (the battery/disk lock it also covered was later removed by Phase 1.2).
- [x] **Extension Lifecycle Refactor**: done in Phase 1.2 below.

Decisions: ADR-0002 (RAII, addon state), ADR-0003 (thermal background thread), ADR-0004 (battery sources), ADR-0005 (memory pressure), ADR-0006 (build, macOS 11), ADR-0007 (settings panel), ADR-0008 (widget order), ADR-0011 (disk off the event loop), ADR-0013 (packaging, workflow), ADR-0014 (verification).

---

## Phase 1.2: Per-Section Refresh & Measured Minimums (v1.2.0) [COMPLETED]

> Milestone: [**`v1.2.0 - MiraBar: Architecture & Namespace Modernization`**](https://github.com/fabogit/mira-bar-extension/milestone/6) • **Status: Closed** (Tag: [`v1.2.0`](https://github.com/fabogit/mira-bar-extension/releases/tag/v1.2.0)) • Issue: [#38](https://github.com/fabogit/mira-bar-extension/issues/38)
>
> Branch: `feat/per-section-refresh` (from `fix/darwin-memory`, local commits) • **Status: Done, measured and verified in VS Code on Apple Silicon (2026-10-01)**

Each section gets its own status bar and tooltip intervals, and the minimums are derived from measured costs instead of fixed values.

- [x] **Measurement Tools**:
  - `test/bench-darwin.mjs`: cost per read of every source on the calling thread and system-wide (host CPU ticks, macOS services included), temperature pass cost and sensor refresh period, battery driver refresh period (`UpdateTime`).
  - `test/bench-extension.mjs`: extension-host CPU per configuration and per section (one section alone, Live).
  - Native temperature readings carry `sampleSeq`, `ageMs`, `passWallMs`, `passCpuMs`.
- [x] **Per-Section Intervals**:
  - `mirabar.statusBarMs` (reads and status bar text) and `mirabar.tooltipMs` (Static tooltips, never faster than the status bar); `mirabar.allowFastRefresh` lowers the minimums to 200 ms.
  - The development keys were read as fallbacks and migrated by the panel, and the beta `updatefrequencyms` kept working (ADR-0012); ADR-0015 removed all of them before the first MiraBar release.
- [x] **Deadline Scheduler & Lifecycle Refactor**:
  - `StatusBarMonitor` (`src/monitor.ts`, `vscode.Disposable`): one timer at the earliest section deadline, no global tick, no timer when every section is hidden.
  - Renderers per section (`src/sections.ts`, pure functions) and formatting helpers (`src/format.ts`); `src/extension.ts` only wires commands and settings.
  - Temperature pass requested 100 ms before its read on macOS, so the value shown is fresh without waiting.
  - Disk requests capped at two in flight (a hung `statfs` holds a libuv pool thread); panel messages handled one at a time.
- [x] **Settings Panel**: two intervals per section with notes on what applies, measured minimums and the budget rule explained in place.
- [x] **Tests**: `test/extension.test.mjs` (schedule, tooltips, minimums, settings namespace, panel, disk isolation, lifecycle, heap) runnable with `pnpm run test:extension` (since 1.3.1 `test/host/extension.test.mjs`, `pnpm run test:host`).
- [x] **Measured Minimums** (Apple M4, 2026-09-30): rule and figures in docs/ARCHITECTURE.md, "Refresh Floors"; decision in [ADR-0010](adr/0010-refresh-minimums-from-measurements.md).
  - Temperature minimum 8400 ms (default 10 s, was 5 s); every other section 200 ms. The 2000 ms battery/disk lock of Phase 1.1 is removed; `mirabar.allowFastRefresh` now only unlocks temperature.
- [x] **Verification in VS Code on Apple Silicon** (2026-10-01): VSIX installed on an M4; settings panel and Static/Live tooltips checked (the battery/disk lock it also covered was later removed by Phase 1.2).
- [x] **Extension Lifecycle Refactor**: done in Phase 1.2 below.

Decisions: ADR-0002 (RAII, addon state), ADR-0003 (thermal background thread), ADR-0004 (battery sources), ADR-0005 (memory pressure), ADR-0006 (build, macOS 11), ADR-0007 (settings panel), ADR-0008 (widget order), ADR-0011 (disk off the event loop), ADR-0013 (packaging, workflow), ADR-0014 (verification).

---

## Phase 1.2: Per-Section Refresh & Measured Minimums (v1.2.0) [COMPLETED]

> Milestone: [**`v1.2.0 - MiraBar: Architecture & Namespace Modernization`**](https://github.com/fabogit/mira-bar-extension/milestone/6) • **Status: Closed** (Tag: [`v1.2.0`](https://github.com/fabogit/mira-bar-extension/releases/tag/v1.2.0)) • Issue: [#38](https://github.com/fabogit/mira-bar-extension/issues/38)
>
> Branch: `feat/per-section-refresh` (from `fix/darwin-memory`, local commits) • **Status: Done, measured and verified in VS Code on Apple Silicon (2026-10-01)**

Each section gets its own status bar and tooltip intervals, and the minimums are derived from measured costs instead of fixed values.

- [x] **Measurement Tools**:
  - `test/bench-darwin.mjs`: cost per read of every source on the calling thread and system-wide (host CPU ticks, macOS services included), temperature pass cost and sensor refresh period, battery driver refresh period (`UpdateTime`).
  - `test/bench-extension.mjs`: extension-host CPU per configuration and per section (one section alone, Live).
  - Native temperature readings carry `sampleSeq`, `ageMs`, `passWallMs`, `passCpuMs`.
- [x] **Per-Section Intervals**:
  - `mirabar.statusBarMs` (reads and status bar text) and `mirabar.tooltipMs` (Static tooltips, never faster than the status bar); `mirabar.allowFastRefresh` lowers the minimums to 200 ms.
  - The development keys were read as fallbacks and migrated by the panel, and the beta `updatefrequencyms` kept working (ADR-0012); ADR-0015 removed all of them before the first MiraBar release.
- [x] **Deadline Scheduler & Lifecycle Refactor**:
  - `StatusBarMonitor` (`src/monitor.ts`, `vscode.Disposable`): one timer at the earliest section deadline, no global tick, no timer when every section is hidden.
  - Renderers per section (`src/sections.ts`, pure functions) and formatting helpers (`src/format.ts`); `src/extension.ts` only wires commands and settings.
  - Temperature pass requested 100 ms before its read on macOS, so the value shown is fresh without waiting.
  - Disk requests capped at two in flight (a hung `statfs` holds a libuv pool thread); panel messages handled one at a time.
- [x] **Settings Panel**: two intervals per section with notes on what applies, measured minimums and the budget rule explained in place.
- [x] **Tests**: `test/extension.test.mjs` (schedule, tooltips, minimums, settings namespace, panel, disk isolation, lifecycle, heap) runnable with `pnpm run test:extension` (since 1.3.1 `test/host/extension.test.mjs`, `pnpm run test:host`).
- [x] **Measured Minimums** (Apple M4, 2026-09-30; rule and table in docs/ARCHITECTURE.md, "Refresh Floors"):
  - Rule: a section's reads alone may use at most the whole budget (0.5% of one core); the defaults keep the extension within it (~0.49% with all six sections shown).
  - Temperature: 40.4 ms of system CPU per pass (HID server) + 1.1 ms in the extension host: minimum 8400 ms, default 10 s (was 5 s, ~0.8% of one core).
  - CPU, load, memory, battery, disk: 0.34-0.47 ms per read, minimum 200 ms. The 2000 ms battery/disk lock of Phase 1.1 is removed; `mirabar.allowFastRefresh` now only unlocks temperature.
  - Battery driver publishes new data every 60 s; the 10 s default only serves power adapter changes.
- [x] **Verification in VS Code on Apple Silicon** (2026-10-01): per-section intervals, settings panel, gear tooltip tables, minimums.

Decisions: ADR-0009 (per-section intervals, scheduler), ADR-0010 (minimums from measurements), ADR-0012 (legacy settings, superseded by ADR-0015), ADR-0007 (gear tooltip tables).

**Follow-ups (macOS):**

- [x] **Release 1.2.0**: tagged `v1.2.0` and published on GitHub Releases on 2026-10-01.
- [ ] **Fewer temperature sensors per pass**: a pass costs 40.4 ms of system CPU for 26 sensors; measure accuracy and cost with a subset, then revisit the 8400 ms minimum (ADR-0003, ADR-0010).
- [ ] **macOS 11 support**: decide when to raise the deployment target (ADR-0006).
- [ ] **Repeat `bench:darwin`** on an idle Mac to confirm the temperature figure (single run so far).

---

## Phase 1.3: Name and Namespace: MiraBar (v1.2.0) [COMPLETED]

> Milestone: [**`v1.2.0 - MiraBar: Architecture & Namespace Modernization`**](https://github.com/fabogit/mira-bar-extension/milestone/6) • **Status: Closed** (Tag: [`v1.2.0`](https://github.com/fabogit/mira-bar-extension/releases/tag/v1.2.0)) • Issue: [#39](https://github.com/fabogit/mira-bar-extension/issues/39)
>
> Branch: `chore/rename-mirabar` (from `develop`, merged locally in `7b4c977`) • Decision: [ADR-0015](adr/0015-name-and-settings-namespace.md)

- [x] **Identity**: extension `fabogit.mirabar`, display name *MiraBar: System Monitor for the Status Bar*, version 1.2.0, VSIX `mirabar-<target>-<version>.vsix`.
- [x] **Prefix**: settings and commands `mirabar.*`, command category *MiraBar*; output channel, status bar item names, settings panel and log prefix use *MiraBar*.
- [x] **Beta settings removed**: `updatefrequencyms`, `refreshMs`, `refreshSeconds`, `allowFastBatteryDiskRefresh`, their fallbacks and the panel migration (the betas on GitHub Releases are early builds: no compatibility is kept with them).
- [x] **Docs**: README, CHANGELOG, architecture docs and ADRs use the MiraBar name and `mirabar.*` keys throughout.
- [x] **GitHub repository** renamed to `fabogit/mira-bar-extension` (old URLs redirect); remote, `package.json` `repository` and the links in the docs updated.
- [x] **Milestones** renamed on GitHub: Linux v1.2.0 → v1.3.0, Windows v1.3.0 → v1.4.0, localization v1.4.0 → v1.5.0.

---

## 5. Phase 2: Linux Telemetry Modernization & Parity (v1.3.0) [COMPLETED]

> Milestone: [**`v1.3.0 - Linux Telemetry Modernization & Parity`**](https://github.com/fabogit/mira-bar-extension/milestone/3) • **Status: Closed** (Tag: [`v1.3.0`](https://github.com/fabogit/mira-bar-extension/releases/tag/v1.3.0))

Phase 2 brought the Linux implementation to the architecture of Phase 1 (renderers, per-section refresh, measured minimums), established empirical performance baselines and verified the telemetry on native Linux machines. Details and checklist: [`docs/archive/LINUX_IMPLEMENTATION_PLAN.md`](archive/LINUX_IMPLEMENTATION_PLAN.md) (historical). The script names in this phase are those of 1.3.0; since 1.3.1 the tests run with `pnpm test`, `pnpm run test:host` and `pnpm run test:soak`.

**Linux check of Phases 1.1 and 1.2 (done before the 1.2.0 release, except the minimums):**

- [x] On a Linux machine with real sensors (Framework 13 laptop, Ryzen 7 7840U: `k10temp`, `nvme`, cpufreq on 16 threads, battery): `pnpm run typecheck`, `test:linux`, `test:integration`, `test:extension`, `package:linux-x64`; install the VSIX and check the status bar, the settings panel, the gear tooltip, Static/Live tooltips.
- [x] Linux-specific code changed in Phase 1.1/1.2: `cpufreq` skips cores without `scaling_cur_freq` and rescans every 60 s; temperature is cached per interval and reports `sampleSeq` / `ageMs`. Check on hardware with cpufreq and hwmon, and on a laptop (battery).
- [x] **Per-platform refresh minimums** (ADR-0010): `MEASURED_MIN_STATUS_BAR_MS` keyed by platform. Linux measured with `bench:linux` and `bench:extension` on a Ryzen 7 7840U (2026-10-03): temperature 600 ms (component pass counted in full), the rest 200 ms; 0.05-0.11% of one core at the defaults (macOS 0.49%). macOS unchanged; unmeasured platforms take the highest value per section. Measured at the usual load (load average 1.1-2.0); a first series on a busy machine gave costs two to three times higher (recorded in ARCHITECTURE as upper bound).
- [x] **CI**: the release notes come from the CHANGELOG section of the tag. In 1.3.0 `test:extension` ran in both release jobs and a `prerelease` input (or a tag suffix such as `-rc.1`) published a pre-release; both were replaced in 1.3.1 (#54, section 5b): CI on every push and pull request, one reusable build for CI and release, no pre-releases.

**Linux parity items:**

- [x] [#1](https://github.com/fabogit/mira-bar-extension/issues/1) **CPU Cold-Start Synchronization (Tick 0)**:
  - `CpuProvider` primes `/proc/stat` in its constructor (every core listed from the first tooltip); reads closer than ~50 ms keep the previous result, as on macOS; the monitor takes the second CPU read 500 ms after activation.
- [x] [#2](https://github.com/fabogit/mira-bar-extension/issues/2) **CPU Frequency Monospace Table Layout**:
  - Done in 1.2.0: Average/Peak table and a two-column-pair per-core table in the frequency tooltip (`src/sections.ts`).
- [x] [#3](https://github.com/fabogit/mira-bar-extension/issues/3) **Battery Autonomy & Time Remaining**:
  - `timeRemainingMinutes` from `time_to_empty_now` / `time_to_full_now` (single battery), else energy over `power_now` or charge over `current_now` (absolute value), capped at 48 h; none when Full / Not charging / Unknown. The battery state is now the kernel's (was *Discharging* by default).
  - Verified with mocked sysfs trees (`test/unit/linux-battery.test.ts`); on the test laptop only the *Not charging* state (held at its charge limit on AC): check a real discharge on battery.
- [x] [#4](https://github.com/fabogit/mira-bar-extension/issues/4) **Dynamic Hardware Thermal Trip Points**:
  - CPU limit from `temp*_crit`, else `temp*_max`, or the thermal zone `critical` trip point (`critCelsius`); 100 °C when the kernel exposes none (`k10temp` on the test laptop).
- [x] [#5](https://github.com/fabogit/mira-bar-extension/issues/5) **Empirical Benchmarking & Scientific Evaluation**:
  - Measure execution latency of TypeScript VFS reader at 200 ms polling intervals (`performance.now()`) against the < 250 µs SLA budget.
  - Profile V8 garbage collection overhead and heap allocation stability.
  - Done with `pnpm run bench:linux` (new) and `bench:extension`. Results: docs/ARCHITECTURE.md, "Linux" (cost per read, thread latency against the 250 µs target, V8 heap and GC); decision: ADR-0010. The thread-latency follow-up, #40, is in ADR-0017.
- [x] **More temperature sensors**: NVMe [#33](https://github.com/fabogit/mira-bar-extension/issues/33), RAM [#34](https://github.com/fabogit/mira-bar-extension/issues/34), Wi-Fi [#35](https://github.com/fabogit/mira-bar-extension/issues/35), battery [#36](https://github.com/fabogit/mira-bar-extension/issues/36), with limits from hwmon `temp1_max` / `temp1_crit` and a note above the operating maximum (ADR-0016).
  - The reads take milliseconds (NVMe SMART command, I2C, Wi-Fi firmware), so they run asynchronously, one at a time, started 100 ms before the read by `requestTempRefresh`; measurements in ADR-0016.
  - Verified on the test laptop (NVMe, two `spd5118` modules, `mt7921`) and with a mocked sysfs tree (`test/unit/linux-temp.test.ts`); the battery `temp` file only with the mock (BAT1 does not expose it).
  - [x] `mirabar.temperature.componentSensors`: `awake` (default, runtime-suspended devices are not read and shown as *asleep*), `always`, `off` (ADR-0016). On the test laptop no device is ever runtime-suspended (`control` = `on`), so `awake` reads like `always`; an awake NVMe still leaves its deepest APST state briefly on each read.
- [x] [#6](https://github.com/fabogit/mira-bar-extension/issues/6) **Cross-Platform Dual-Runner CI/CD**:
  - Configured `.github/workflows/release.yml` with decoupled dual-runner matrix (`macos-14` + `ubuntu-latest` in 1.3.0; `macos-26` + `ubuntu-26.04` through `build.yml` since 1.3.1, #54), hardened least-privilege permissions, concurrency controls, and `workflow_dispatch` manual build testing.

**Follow-ups (Linux):**

- [x] [#40](https://github.com/fabogit/mira-bar-extension/issues/40) **Thread latency of cpufreq and battery** (v1.3.1, ADR-0017): p95 238–256 µs and 304–311 µs at 200 ms in v1.3.0, above the 250 µs target of #5. Files kept open and read with `pread` at offset 0, cpufreq per policy: CPU frequency p95 160 µs at 200 ms. The battery's remaining cost is the ACPI embedded controller query (~250 µs once the driver's 1 s cache expires): from a 1 s interval it is paid on the libuv pool 100 ms before the read (p95 ~225-240 µs at the 10 s default); below 1 s it stays on the thread once per second.
- [x] **Desktop without battery** (2026-10-03, v1.3.0): the whole suite (`typecheck`, `build`, `test:linux`, `test:linux-temp`, `test:linux-battery`, `test:integration`, `test:extension`) passes on a Ryzen 7 3700X desktop (Garuda Linux, kernel 7.2 zen, Node 24 and 26): no battery (widget hidden), `k10temp` Tctl without a critical limit (100 °C shown), one NVMe component sensor. Multiple disks (`mirabar.disk.drives` with the NVMe btrfs root, two SATA SSDs on ntfs3, an 8 TB SATA HDD on exfat, plus a missing path): every mount read, values as `df`, the missing path skipped, *All* and *MostFull* rendered; `statfs` ~12 µs per mount, no device access.
- [ ] **VSIX on the desktop**: install the `linux-x64` package in VS Code on the Ryzen 7 3700X desktop (no battery) and check the widgets, the tooltips and the settings panel there.
- [x] **SATA drives in standby** (2026-10-03, Garuda): `statfs` and `drivetemp` (SCT Status) leave SSDs and the hard disk in standby; the SMART attributes, `drivetemp`'s fallback without SCT, wake them (hard disk spin-up 9.5 s). SATA temperatures are therefore not read (ADR-0016).
- [ ] **Battery time on a real discharge**: compare with `upower -i` on battery (the test laptop was held at its charge limit, *Not charging*).
- [ ] **Battery `temp` file** (#36) on a laptop that exposes it (verified with the mock only).

---

## 5b. Phase 2.1: Codebase Polish & Linux Read Latency (v1.3.1) [IN PROGRESS]

> Milestone: [**`v1.3.1 - Codebase Polish & Linux Read Latency`**](https://github.com/fabogit/mira-bar-extension/milestone/7) • **Status: Open** (Active Target; the work in `develop` is not released yet)

The final polish of the 1.x codebase, built from three read-only audits of `develop` @ 87bc81f (source, tests and tooling, documentation; 2026-10-03). Issues carry file:line references to that commit. Work order: fixes and refactors, then #40 on top of the Linux refactor, then tests, CI and build, then the rename, documentation last.

**1. Fixes and refactors**

- [x] [#42](https://github.com/fabogit/mira-bar-extension/issues/42) **Settings scope**: toggles, panel edits and reset write to the scope that sets the value (today always Global; a workspace value makes the panel snap back).
- [x] [#43](https://github.com/fabogit/mira-bar-extension/issues/43) **Settings validation**: every setting validated on read (invalid enums gave `undefined` / wrong units in the status bar); option lists and section labels defined once.
- [x] [#44](https://github.com/fabogit/mira-bar-extension/issues/44) **Small bugs**: battery "Condition: Normal" always shown, darwin first-read wait on every call, native loader paths outside the extension folder, panel message queue.
- [x] [#45](https://github.com/fabogit/mira-bar-extension/issues/45) **Linux refactor**: shared sysfs helpers, injectable roots in every provider, 60 s rescan when hwmon or the battery was missing at activation.
- [x] [#46](https://github.com/fabogit/mira-bar-extension/issues/46) **Provider contract**: unused fields, `platformName`, required `sampleTemp(maxAgeMs)`, log through the MiraBar channel, darwin constructor that cannot fail activation, injectable addon.
- [x] [#47](https://github.com/fabogit/mira-bar-extension/issues/47) **Renderers**: duplicated code, named limits, formatting edge cases.
- [x] [#48](https://github.com/fabogit/mira-bar-extension/issues/48) **Native addon**: unused `binding.gyp`, header shared with `hid_bench`.
- [ ] [#60](https://github.com/fabogit/mira-bar-extension/issues/60) **macOS battery time**: 1200 min reported in both verification runs; compare with `pmset -g batt` on battery, then fix or document.

**2. Linux read latency**

- [x] [#40](https://github.com/fabogit/mira-bar-extension/issues/40) cpufreq and battery reads under 250 µs of thread time: descriptors kept open and read from offset 0, cpufreq per policy; the ACPI battery refreshed on the libuv pool ahead of the read from a 1 s interval. `bench:linux` before and after, machine idle ([ADR-0017](adr/0017-linux-sysfs-reads-kept-open-battery-refresh.md)).

**3. Tests, CI and build**

- [x] [#50](https://github.com/fabogit/mira-bar-extension/issues/50) `node:test`, one runner for the TypeScript tests, `pnpm test`, stricter `vscode` mock.
- [x] [#51](https://github.com/fabogit/mira-bar-extension/issues/51) Unit tests for `format`, `sections`, `config`, settings schema and panel.
- [x] [#52](https://github.com/fabogit/mira-bar-extension/issues/52) Linux providers against mocked sysfs (k10temp, cpufreq, memory, disk) and the darwin provider with a fake addon.
- [x] [#53](https://github.com/fabogit/mira-bar-extension/issues/53) Monitor tests with a fake clock instead of wall-clock sleeps.
- [x] [#54](https://github.com/fabogit/mira-bar-extension/issues/54) CI on push and pull requests and on `develop`; one reusable build (`build.yml`) for CI and release on `ubuntu-26.04` and `macos-26`; tag/version guard (`release-guard.sh`): only a `vX.Y.Z` tag on `main`, no pre-releases, no release replaced; VSIX contents check (`check-vsix.sh`); Dependabot; actions pinned by SHA.
- [x] [#55](https://github.com/fabogit/mira-bar-extension/issues/55) Node 24 (`.node-version`) and VS Code 1.123+ (`engines.vscode ^1.123.0`; first planned as Node >= 22), pnpm pinned by `packageManager`, VSIX file allowlist, stricter tsconfig, Biome (lint and format), F5 watch task.
- [x] [#49](https://github.com/fabogit/mira-bar-extension/issues/49) Rename leftovers: `ResourceMonitor` → `StatusBarMonitor`, `TooltipSection` → `SectionId`, `CpuTempInfo` → `TemperatureInfo`, neutral names for the Linux battery files; exports nothing outside its file used are gone.

**4. Documentation**

- [ ] [#56](https://github.com/fabogit/mira-bar-extension/issues/56) README for new users (support matrix, troubleshooting), development guide in `CONTRIBUTING.md`.
- [ ] [#57](https://github.com/fabogit/mira-bar-extension/issues/57) ARCHITECTURE, ROADMAP and ADRs corrected (benchmarks table, stale facts, one budget definition).
- [ ] [#58](https://github.com/fabogit/mira-bar-extension/issues/58) Linux plan and darwin audit archived in `docs/archive/`; measurements in one place.
- [ ] [#59](https://github.com/fabogit/mira-bar-extension/issues/59) JSDoc pass, stale comments, setting descriptions, CHANGELOG.

**5. Audit of 2026-11-11** (`develop` @ b0975b7: source read in full; unit and host tests, heap soak and `bench:linux` run on Linux; the native addon read, not run)

Reproduced with a test:

- [x] [#61](https://github.com/fabogit/mira-bar-extension/issues/61) **Tooltip command links** (security): tooltips trust only the MiraBar commands, and external text (a disk path with a line break and a code fence could add its own `command:` link) is sanitised.
- [x] [#62](https://github.com/fabogit/mira-bar-extension/issues/62) **Schedule on a monotonic clock** (`src/clock.ts`): deadlines used `Date.now()`, so a wall clock set back one hour stopped every section for one hour.
- [x] [#63](https://github.com/fabogit/mira-bar-extension/issues/63) **`SysfsAttribute` descriptor**: a refresh closes exactly the descriptor it reads; close, reopen and close while a refresh was in flight leaked one.
- [x] [#64](https://github.com/fabogit/mira-bar-extension/issues/64) **Linux rediscovery**: a CPU sensor whose reads fail is searched again (opened by canonical path with an identity check, new scan after 3 failed reads), and batteries are scanned again every minute, in full only when the links of `power_supply` change (ADR-0017).

Found by reading the code, to confirm on the Mac:

- [ ] [#65](https://github.com/fabogit/mira-bar-extension/issues/65) **Native addon hardening**: the 60 s thermal rescan limit is bypassed when die sensors are listed but return no valid reading; no exception boundary at the entry points and in the sampler thread.
- [ ] [#66](https://github.com/fabogit/mira-bar-extension/issues/66) **macOS checks on the M4**: age of the temperature reading across sleep; *memory used* against Activity Monitor.

Added to [#54](https://github.com/fabogit/mira-bar-extension/issues/54): actions pinned by commit SHA, Dependabot, and no published tag moved again (v1.2.0 and v1.3.0 were each built twice).

Decisions (2026-10-03): Biome as linter and formatter; Node >= 22 (raised to Node 24 and VS Code 1.123+ before the release); rename in 1.3.1; the Linux plan and the darwin audit archived; automatic disk discovery dropped in favour of the disk picker [#41](https://github.com/fabogit/mira-bar-extension/issues/41) (v1.4.0).

---

## 6. Phase 3: Windows NT Architecture & Win32 Telemetry (v1.4.0) [PLANNED]

> Milestone: [**`v1.4.0 - Windows NT Architecture & Win32 Telemetry`**](https://github.com/fabogit/mira-bar-extension/milestone/4) • **Status: Open** (Future Roadmap)

Phase 3 introduces native Windows support through direct Win32 API bindings, adhering to the modular UI strategy and pragmatic hardware constraints.

What Phases 1.1–1.2 already provide: the platform-independent monitor, renderers, settings panel and scheduler (ADR-0009) only need a `TelemetryPlatformProvider` (`src/platform/interface.ts`; `requestTempRefresh` is optional, for sources that read asynchronously). Native code should follow ADR-0002 (RAII, per-environment state) and ADR-0003 if a source is slow; minimums are measured on Windows with the ADR-0010 rule (a WMI thermal query is likely the expensive source).

- [ ] [#7](https://github.com/fabogit/mira-bar-extension/issues/7) **Architectural Blueprint & Toolchain**:
  - Design `WindowsTelemetryProvider` conforming to `TelemetryPlatformProvider`.
  - Design native C++ Win32 addon (`windows_telemetry.node`) compiled via MSVC without subprocess spawning.
- [ ] [#8](https://github.com/fabogit/mira-bar-extension/issues/8) **CPU Utilization**:
  - Query per-core and aggregate CPU utilization using Performance Data Helper (PDH) or `GetSystemProcessorPerformanceInformation` via `ntdll.dll`.
- [ ] [#9](https://github.com/fabogit/mira-bar-extension/issues/9) **Memory Statistics**:
  - Instantaneous RAM, pagefile, and commit charge querying via `GlobalMemoryStatusEx`.
- [ ] [#10](https://github.com/fabogit/mira-bar-extension/issues/10) **Battery Telemetry**:
  - AC line status, discharge state, and percentage via `GetSystemPowerStatus`.
- [ ] [#11](https://github.com/fabogit/mira-bar-extension/issues/11) **Drive Storage**:
  - Enumerate active logical drives and query storage via `GetDiskFreeSpaceExW`.
- [ ] [#41](https://github.com/fabogit/mira-bar-extension/issues/41) **Disk picker in the settings panel** (cross-platform; uses the drive enumeration of #11 on Windows and `/proc/self/mountinfo` on Linux):
  - List the detected mounts in the panel (read when it opens, no cost while running); the checked ones go to `mirabar.disk.drives`. Network and removable file systems marked, btrfs subvolumes grouped.
  - Automatic discovery in the status bar was evaluated and dropped (2026-10-03): on a four-disk desktop it would show 6-7 mounts (`/boot/efi`, btrfs subvolumes) or need guessing filters, and it would pull in network mounts that can hang `statfs`. Duplicates (two paths on one file system) stay the user's choice.
- [ ] [#12](https://github.com/fabogit/mira-bar-extension/issues/12) **Thermal Telemetry Pragmatic Strategy**:
  - Evaluate non-blocking fallback to `MSAcpi_ThermalZoneTemperature` (WMI) where supported by OEM BIOS.
- [ ] [#13](https://github.com/fabogit/mira-bar-extension/issues/13) **Windows Packaging & Distribution**:
  - Build pipeline for `win32-x64` and `win32-arm64` with dedicated Windows integration tests.

---

## 7. Phase 4: Internationalization & Localization (v1.5.0) [NICE TO HAVE]

> Milestone: [**`v1.5.0 - Internationalization & Localization`**](https://github.com/fabogit/mira-bar-extension/milestone/5) • **Status: Open** (Backlog)

Phase 4 externalizes and translates user-facing strings once the underlying telemetry data models across Darwin, Linux, and Windows are fully consolidated.

- [ ] [#14](https://github.com/fabogit/mira-bar-extension/issues/14) **Localization Infrastructure**:
  - Integrate VS Code official `vscode.l10n` API.
  - Extract all hardcoded strings (now in `src/sections.ts`, `src/monitor.ts` and `src/settings/panel_html.ts`) into source bundle `l10n/bundle.core.json`.
  - Localize command titles, categories, and configuration settings in `package.nls.json`.
- [ ] [#15](https://github.com/fabogit/mira-bar-extension/issues/15) **Translation Bundles**:
  - Italian (`bundle.core.it.json`), German (`bundle.core.de.json`), French (`bundle.core.fr.json`), Spanish (`bundle.core.es.json`), Japanese (`bundle.core.ja.json`), Simplified Chinese (`bundle.core.zh-cn.json`).
- [ ] [#16](https://github.com/fabogit/mira-bar-extension/issues/16) **Layout Resilience**:
  - Audit Markdown tooltip tables and ASCII progress bars to prevent visual wrapping or layout misalignment caused by variable-length translated strings.

---

## 8. Cross-Platform Backlog (unscheduled) [PLANNED]

Improvements independent of the platform phases; each one gets a milestone when scheduled.

- [ ] [#67](https://github.com/fabogit/mira-bar-extension/issues/67) **Distribution** (the releases are VSIX files on GitHub only):
  - Visual Studio Marketplace: publisher `fabogit`, token as a repository secret, `vsce publish --packagePath` per target from the release workflow.
  - Open VSX (`ovsx publish`), the registry of VSCodium, Cursor, Antigravity and other forks.
  - `SECURITY.md` and a note in the README on what the extension reads and that nothing leaves the machine.
- [ ] [#68](https://github.com/fabogit/mira-bar-extension/issues/68) **More Linux targets and remote windows**:
  - The Linux provider is plain TypeScript: package `linux-arm64` (Dev Containers on Apple Silicon, ARM laptops, Raspberry Pi), `linux-armhf` and `alpine-x64` / `alpine-arm64` from the same bundle; smoke test on an arm64 runner.
  - Decide and document where the extension runs in Remote SSH, WSL and Dev Containers (`extensionKind`): today it follows the default and shows the remote machine, for which only `linux-x64` exists.
  - Workspace Trust: declare `capabilities.untrustedWorkspaces` (the extension reads no workspace content; `mirabar.disk.drives` restricted in untrusted workspaces).
- [ ] **CPU budget headroom on macOS**: the defaults use ~0.49% of the 0.5% budget and every window pays it again. Do the *fewer temperature sensors per pass* follow-up of Phase 1.2 and the *Inactive window* item below before the Windows phase.
- [ ] **GPU utilisation** (from the comparison with sysmon-statusbar, 2026-09-30): Apple Silicon `AGXAccelerator` `PerformanceStatistics` read natively; Linux sysfs (`gpu_busy_percent`). To evaluate against the budget.
- [ ] **Lower `engines.vscode`** if the APIs in use allow it, for forks that trail VS Code.
- [ ] **P/E core mapping from the device tree** (`IODeviceTree:/cpus`, `cluster-type`) instead of assuming E-cores come first (audit 2026-09, §3).
- [ ] **Open follow-ups without an issue**: macOS 11 deployment target, `bench:darwin` on an idle Mac.

- [ ] **Accessibility**:
  - Every status bar item already has a `name` (*MiraBar: CPU usage*, *MiraBar Settings*: the label of the status bar context menu).
  - Add `accessibilityInformation` to every item: a spoken label with the current value instead of the visible text with icons (e.g. "CPU usage 23 percent", "Memory pressure Warning"), updated together with the text; role `button` for items that run a command on click.
  - Check with VoiceOver (macOS), Orca (Linux) and NVDA (Windows).
- [ ] **Inactive window**:
  - Slow down or pause sampling while the window has no focus (`vscode.window.state.focused`, `onDidChangeWindowState`). The status bar of an unfocused window can still be on screen, so it is a setting: keep the intervals, multiply them, or pause.
  - On focus, refresh at once every section whose reading is older than its interval.
  - In the deadline scheduler it is a factor on the section deadlines; no change to the sources.
- [ ] **Multiple windows**:
  - Every VS Code window runs its own extension host and reads every source on its own: with N windows the cost is N times (on the M4 a temperature pass costs 40.4 ms of system CPU per window).
  - Optional (setting, off by default): share the readings of machine-wide sources (CPU, load, memory, temperature, battery) between windows. One window samples and publishes timestamped snapshots (e.g. a file in `globalStorageUri` or a local socket), the others render them; the sampler is chosen with a lock and a heartbeat, and another window takes over when it closes or stops. Disk stays per window (its paths can come from workspace settings).
  - Builds on the inactive-window item: the focused window is the natural sampler. Measure the gain with `bench:extension` and `bench:darwin` before making it the default.
