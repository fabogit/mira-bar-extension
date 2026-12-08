# MiraBar

**System monitor for the status bar** of VS Code, Antigravity-IDE and other VS Code-based editors: CPU, memory, temperature, battery and disk, with a tooltip of details on each widget. It reads the system directly, without starting any process. Pronounced "Mira Bar".

![MiraBar](images/icon.png)

## Supported platforms

| Platform | Package | Status |
| :--- | :--- | :--- |
| macOS, Apple Silicon (M1 to M4), macOS 11 or later | `mirabar-darwin-arm64-<version>.vsix` | Supported |
| Linux x64 | `mirabar-linux-x64-<version>.vsix` | Supported |
| macOS on Intel, Linux arm64 | | Not supported |
| Windows | | Not supported yet (planned for 1.4.0) |

- Requires **VS Code 1.123 or later** (or an editor based on it).
- MiraBar is not on the Visual Studio Marketplace yet: install the package from [GitHub Releases](https://github.com/fabogit/mira-bar-extension/releases).

## What it shows

Each item is an independent status bar widget with its own tooltip. Sections you hide are never read.

- **CPU usage** (`$(pulse)`): overall and per-core load. On Apple Silicon the cores are grouped by performance and efficiency cluster.
- **CPU frequency** (`$(dashboard)`): the clock speed of each core on Linux. On macOS the clock is not available without root, so this widget shows the *system load* instead (see [System load on macOS](#system-load-on-macos)).
- **Temperature** (`$(flame)`): on Linux the CPU (AMD `k10temp` and `zenpower`, Intel `coretemp`, with the kernel's critical limit) plus NVMe drives, RAM modules, the Wi-Fi adapter and the battery where the system reports them; on macOS the SoC die average and peak, the SSD and the battery cell.
- **Memory** (`$(ellipsis)`): RAM and swap; on macOS also the kernel's memory pressure (Normal, Warning, Critical).
- **Battery** (`$(zap)` charging, `🔋` discharging, `$(plug)` on AC): charge, state, time remaining, cycle count and capacity: design capacity, full-charge capacity and, on macOS, the nominal capacity. Linux shows capacities in mAh or mWh, whichever the battery reports. Not shown on a computer without a battery.
- **Disk** (`$(database)`): free or used space of the workspace's disk or of the mount points you choose. Hidden by default.
- **Settings** (gear): quick toggles in its tooltip, the settings panel on click.

The tooltips are monospace tables that keep their alignment in any theme, and a tooltip you are reading does not flicker while the data refreshes. Each one ends with the time of its reading and links to *Settings* and *Refresh*.

## Installation

> If you installed a 1.0.x beta (*Resource Monitor NG*, extension ID `fabo.resource-monitor-ng`), uninstall it first: MiraBar has a different ID, so both would run side by side, and the beta's settings are not carried over.

1. Download the package for your platform from [GitHub Releases](https://github.com/fabogit/mira-bar-extension/releases).
2. Install it:
   - In the editor: open the Extensions sidebar (`Ctrl+Shift+X` / `Cmd+Shift+X`), click the **`...`** menu at the top right, choose **Install from VSIX...** and select the file.
   - Or from a terminal:

     ```bash
     code --install-extension mirabar-linux-x64-<version>.vsix          # Linux
     code --install-extension mirabar-darwin-arm64-<version>.vsix       # macOS, Apple Silicon
     antigravity --install-extension mirabar-linux-x64-<version>.vsix   # Antigravity-IDE, Linux
     ```
3. Reload the window (`Developer: Reload Window`) if the editor asks.

To build the package yourself, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Settings panel

The gear widget at the end of the status bar group collects the options:

- **Hover** it for two tables: the sections in status bar order (shown or not, the status bar and tooltip intervals in effect, `*` where a value was raised to its minimum) and the display options with one-click toggles (tooltip mode, Static auto-refresh, CPU core layout, load format, multi-disk display).
- **Click** it (or run *MiraBar: Open Settings Panel*) to open the settings panel: per section a status bar interval (preset slider plus millisecond field) and a tooltip interval, visibility, drag-and-drop widget order, units and disk options. A note under a value shows what applies when it differs from what you set, for example a value below the minimum.

The panel is only a front-end for the settings below: every change is validated and written to your user `settings.json`, and edits made there show up in the panel.

## Commands

| Command | Title | Description |
| :--- | :--- | :--- |
| `mirabar.refresh` | MiraBar: Refresh Stats | Reads every visible section now and rebuilds every tooltip. Clicking any metric widget does the same. |
| `mirabar.openSettings` | MiraBar: Open Settings Panel | Opens the settings panel (also the gear widget's click action). |
| `mirabar.toggleTooltipMode` | MiraBar: Toggle Tooltip Mode (Static / Live) | Switches tooltips between `Static` (updated on click and, with auto-refresh, every `mirabar.tooltipMs`) and `Live` (updated with every read, `mirabar.statusBarMs`). Also in the gear widget's tooltip. |
| `mirabar.toggleTooltipAutoRefresh` | MiraBar: Toggle Static Tooltip Auto-Refresh | Static mode: turns the automatic tooltip refresh on or off (off = click only). Also in the gear widget's tooltip. |
| `mirabar.toggleCpuLayout` | MiraBar: Toggle CPU Tooltip Layout (Table / List) | Switches the per-core breakdown between `Table` (side-by-side grid) and `List` (vertical clusters). |
| `mirabar.toggleLoadFormat` | MiraBar: Toggle System Load Format (Percent / Value) | macOS: switches the system load between a percentage of the CPU's capacity (`34.4% L`) and the raw load average (`3.44 L`). |
| `mirabar.toggleDiskMultiDisplay` | MiraBar: Toggle Multi-Disk Display Mode (All / MostFull) | Switches the status bar between all monitored mount points (`All`) and the fullest one only (`MostFull`). |

## Configuration settings

Set them from the settings panel or in your `settings.json`:

| Setting | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `mirabar.show.cpuusage` | `boolean` | `true` | Show CPU usage |
| `mirabar.show.cpufreq` | `boolean` | `true` | Show CPU frequency (Linux) or system load (macOS) |
| `mirabar.show.cputemp` | `boolean` | `true` | Show temperature |
| `mirabar.temperature.componentSensors` | `string` | `"awake"` | Linux only: NVMe, RAM, Wi-Fi and battery temperatures in the tooltip. `"awake"`: a device that is asleep is not read (the read would wake it) and its row shows *asleep*; `"always"`: every sensor at each reading; `"off"`: CPU temperature only. An awake NVMe drive is still briefly brought out of its deepest idle state by each reading: use `"off"` if that matters on battery |
| `mirabar.show.mem` | `boolean` | `true` | Show memory |
| `mirabar.show.battery` | `boolean` | `true` | Show the battery (never shown on a computer without one) |
| `mirabar.show.disk` | `boolean` | `false` | Show disk space |
| `mirabar.show.settings` | `boolean` | `true` | Show the settings (gear) widget after the metrics |
| `mirabar.order` | `string[]` | `["cpu","freq","temp","mem","battery","disk"]` | Left-to-right widget order; missing entries keep their default position |
| `mirabar.statusBarMs` | `object` | `{cpu:2000, freq:2000, temp:10000, mem:2000, battery:10000, disk:10000}` | Status bar interval per section (ms, 200 ms to 1 h): how often the section reads its data and updates its text. Never below the section's minimum unless `mirabar.allowFastRefresh` is on (see [Refresh intervals](#refresh-intervals)) |
| `mirabar.tooltipMs` | `object` | `{cpu:5000, freq:5000, temp:10000, mem:5000, battery:10000, disk:10000}` | Tooltip interval per section (ms, 200 ms to 1 h), Static mode with auto-refresh: how often the tooltip is rebuilt from the latest reading. Never faster than the section's status bar interval |
| `mirabar.allowFastRefresh` | `boolean` | `false` | **Performance impact:** allows status bar intervals below the minimums, down to 200 ms |
| `mirabar.freq.unit` | `string` | `"GHz"` | Unit of the CPU frequency: `GHz`, `MHz`, `KHz` or `Hz` |
| `mirabar.mem.unit` | `string` | `"GB"` | Unit of memory: `GB`, `MB`, `KB` or `B` |
| `mirabar.disk.format` | `string` | `"PercentRemaining"` | Disk text: `"PercentRemaining"` (percent free), `"PercentUsed"` (percent used), `"Remaining"` (free space) or `"UsedOutOfTotal"` (used / total) |
| `mirabar.disk.drives` | `string[]`| `[]` | Mount paths to monitor. Empty: the workspace's disk, or `/` |
| `mirabar.disk.multiDisplay` | `string` | `"All"` | With several disks: `"All"` shows every disk in the status bar, `"MostFull"` only the fullest |
| `mirabar.priority` | `number` | `100` | Base priority of the widgets in the status bar, from -10000 to 10000: higher places them further left, lower further right |
| `mirabar.alignment` | `string` | `"Left"` | Side of the status bar: `"Left"` or `"Right"` |
| `mirabar.tooltip.mode` | `string` | `"Static"` | `"Static"`: tooltips rebuilt on click and, with auto-refresh, every `mirabar.tooltipMs`. `"Live"`: rebuilt with every read (`mirabar.statusBarMs`; temperature only when the sensors produced a new reading) |
| `mirabar.tooltip.autoRefresh` | `boolean` | `true` | Static mode: rebuild tooltips automatically every `mirabar.tooltipMs` (otherwise only on click) |
| `mirabar.tooltip.cpuLayout` | `string` | `"Table"` | CPU cores in the tooltip: `"Table"` (compact grid) or `"List"` (vertical list of clusters) |
| `mirabar.loadFormat` | `string` | `"Percent"` | macOS system load: `"Percent"` (`34.4% L`) or `"Value"` (`3.44 L`) |

## Refresh intervals

Each section has two intervals:

- The **status bar interval** (`mirabar.statusBarMs`) is how often the section reads its data and updates its text. Every read costs some CPU.
- The **tooltip interval** (`mirabar.tooltipMs`) is how often its tooltip is rebuilt from the latest reading (Static mode with auto-refresh). It costs no extra read, and a tooltip never refreshes faster than the status bar. Live tooltips follow the status bar.

Both go from 200 ms to 1 h. A click on any widget reads every visible section and rebuilds every tooltip.

**Minimums.** The extension aims to use less than 0.5% of one CPU core. The minimum status bar interval of a section is the interval at which its reads alone would use that whole budget, so a faster value would cost more than the extension should. They were measured per platform:

| Section | macOS (Apple M4) | Linux (Ryzen 7 7840U) | Default |
| :--- | ---: | ---: | ---: |
| CPU usage, CPU frequency or load, memory, battery, disk | 200 ms | 200 ms | 2 s (battery and disk 10 s) |
| Temperature | 8400 ms | 600 ms | 10 s |

Temperature is the expensive one on macOS: reading the 26 sensors costs about 42 ms of CPU. At the defaults the whole extension uses about 0.49% of one core on macOS and 0.05-0.1% on Linux. A platform that has not been measured uses the higher of the two values for each section.

`mirabar.allowFastRefresh` lowers every minimum to 200 ms, at the cost of more CPU and energy. The measurements and the derivation are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#refresh-floors).

## System load on macOS

The clock frequency of Apple Silicon cores is managed by the hardware and is not available without root (`sudo powermetrics`), which MiraBar never uses. The frequency widget therefore shows the **system load average** (`load1`, `load5`, `load15`) as a percentage of the CPU's capacity: the load divided by the number of cores. A load of `3.44` on a 10-core M4 is `34.4%`. Unlike CPU usage, it can exceed 100%: the load counts the processes waiting to run, so a value above 100% means the CPU is saturated and work is queued. `mirabar.loadFormat` or the command *Toggle System Load Format* switch between the percentage (`34.4% L`) and the load itself (`3.44 L`).

## Troubleshooting

MiraBar writes its problems to the **MiraBar** output channel (*View > Output*, then choose MiraBar).

- **No temperature.** Linux needs a sensor driver that exposes the CPU temperature (`k10temp` or `zenpower` on AMD, `coretemp` on Intel) or an ACPI thermal zone. A virtual machine or a container usually has none: the temperature widget is then not shown. `ls /sys/class/hwmon` shows what the system offers.
- **A component row is missing.** Only NVMe drives, RAM modules (`spd5118` or `jc42` driver), the Wi-Fi adapter and the battery are read, and only if their driver reports a temperature. SATA drives are not read: that needs the `drivetemp` driver, which is not loaded by default, and reading it can wake a hard disk from standby ([ADR-0016](docs/adr/0016-linux-component-temperatures-async.md)). Set `mirabar.temperature.componentSensors` to `"always"` if a device you expect shows *asleep*.
- **A row says *asleep*.** The device is in a power-saving state, and reading its sensor would wake it. MiraBar skips it until the system wakes it by itself. `"always"` reads it regardless; `"off"` removes the component rows.
- **No battery widget.** A computer without a battery (a desktop) has none to show. A laptop whose battery is not listed under `/sys/class/power_supply` (Linux) has none either.
- **The macOS addon does not load.** The extension then falls back to basic readings from Node.js: CPU, memory and system load without the performance and efficiency cluster split, and no temperature and no battery. The MiraBar output channel gives the reason. Check that you installed the `darwin-arm64` package, that the Mac has an Apple Silicon chip (Intel Macs are not supported) and that it runs macOS 11 or later.
- **The disk widget stops updating.** A mount path in `mirabar.disk.drives` that no longer answers (a network share that is down) holds only its own widget; the others keep running. Remove the path from the setting, and the widget recovers at once.
- **The CPU use of the extension is high.** Check that `mirabar.allowFastRefresh` is off: with it on, a section can be read as often as every 200 ms.
- **The widgets are not where you expect.** `mirabar.alignment` picks the side of the status bar and `mirabar.priority` the position among the other items on that side (higher is further left). `mirabar.order`, or drag and drop in the settings panel, sets the order of the MiraBar widgets. Another extension with the same priority can change what sits next to them.

## Documentation

| Document | Content |
| :--- | :--- |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Build, test, package, CI and releases |
| [CHANGELOG.md](CHANGELOG.md) | What changed in each version |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How it works: sources, refresh model, scheduler, minimums, interface |
| [docs/adr/](docs/adr/README.md) | Architecture decisions and their reasons |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Phases, what is done and what is left |
| [docs/DARWIN_APPLE_SILICON.md](docs/DARWIN_APPLE_SILICON.md) | The macOS native addon: APIs, build, verification |

## License

[MIT](LICENSE)
