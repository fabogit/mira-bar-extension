import * as vscode from 'vscode';
import {
  ALIGNMENTS,
  COMPONENT_SENSORS_MODES,
  CPU_LAYOUTS,
  DISK_MULTI_DISPLAYS,
  DISK_SPACE_FORMATS,
  FREQ_UNITS,
  LOAD_FORMATS,
  MEM_UNITS,
  TOOLTIP_MODES,
  type Alignment,
  type ComponentSensorsMode,
  type CpuLayout,
  type DiskMultiDisplay,
  type DiskSpaceFormat,
  type FreqUnit,
  type LoadFormat,
  type MemUnit,
  type TooltipMode,
} from './types.js';

/** Id of a status bar section ('freq' is CPU frequency on Linux, system load on macOS). */
export type SectionId = 'cpu' | 'freq' | 'temp' | 'mem' | 'battery' | 'disk';

/** Every section, in the default left-to-right order of the widgets. */
export const SECTIONS: readonly SectionId[] = ['cpu', 'freq', 'temp', 'mem', 'battery', 'disk'];

/**
 * Validates mirabar.order: keeps known, unique section ids in the given order and appends any
 * missing section in its default position, so a partial or invalid list never hides a widget.
 *
 * @param raw - Untrusted value of mirabar.order (settings or panel).
 * @returns Every section id exactly once.
 */
export function readWidgetOrder(raw: unknown): SectionId[] {
  const order: SectionId[] = [];
  if (Array.isArray(raw)) {
    for (const value of raw) {
      if (typeof value === 'string' && (SECTIONS as readonly string[]).includes(value) && !order.includes(value as SectionId)) {
        order.push(value as SectionId);
      }
    }
  }
  for (const section of SECTIONS) {
    if (!order.includes(section)) {
      order.push(section);
    }
  }
  return order;
}

/** Lowest interval accepted anywhere (status bar and tooltip), in milliseconds: the floor with mirabar.allowFastRefresh. */
export const MIN_INTERVAL_MS = 200;
/** Highest interval accepted anywhere (status bar and tooltip), in milliseconds (one hour). */
export const MAX_INTERVAL_MS = 3_600_000;

/** Platforms whose minimums have been measured. */
type MeasuredPlatform = 'darwin' | 'linux';

/**
 * Measured minimum status bar interval per platform and section, in milliseconds: the interval at which
 * the section's reads alone would use the whole project budget (0.5% of one core, docs/ROADMAP.md),
 * rounded up to 100 ms. Reads happen only at the status bar interval, so the minimum applies there;
 * tooltips reuse the latest reading. The defaults keep the whole extension within the budget.
 * The rule and the measurements: docs/ARCHITECTURE.md, "Refresh Floors" (ADR-0010).
 */
const MEASURED_MIN_STATUS_BAR_MS: Readonly<Record<MeasuredPlatform, Readonly<Record<SectionId, number>>>> = {
  /**
   * Apple M4, 2026-09-30, test/bench-darwin.mjs and test/bench-extension.mjs. Temperature: one sensor
   * pass costs 40.4 ms of CPU across the system (HID server and our worker thread) plus 1.1 ms in the
   * extension host, so 41.6 ms / 0.5% = 8314 ms -> 8400 ms. The other sections cost 0.35-0.47 ms per
   * read (70-95 ms by the rule), so the UI minimum applies.
   */
  darwin: {
    cpu: MIN_INTERVAL_MS,
    freq: MIN_INTERVAL_MS,
    temp: 8400,
    mem: MIN_INTERVAL_MS,
    battery: MIN_INTERVAL_MS,
    disk: MIN_INTERVAL_MS,
  },
  /**
   * AMD Ryzen 7 7840U laptop (16 threads), 2026-10-03, test/bench-linux.mjs and test/bench-extension.mjs,
   * three runs at the machine's usual load (load average 1.1-2.0), highest result. Costs are process CPU,
   * kernel time in our syscalls included. Temperature: CPU hwmon read ~0.03 ms, component pass up to
   * 1.7 ms (async, libuv pool; the device time of the SSD, RAM and Wi-Fi sensors is not CPU) and up to
   * 0.87 ms in the extension host: 2.5 ms / 0.5% = 505 ms -> 600 ms. The other sections cost 0.2-0.7 ms
   * per read (40-136 ms by the rule), so the UI minimum applies.
   */
  linux: {
    cpu: MIN_INTERVAL_MS,
    freq: MIN_INTERVAL_MS,
    temp: 600,
    mem: MIN_INTERVAL_MS,
    battery: MIN_INTERVAL_MS,
    disk: MIN_INTERVAL_MS,
  },
};

/**
 * Measured minimums of a platform. A platform not measured yet (Windows) takes, per section, the highest
 * measured minimum: no section can cost more than the budget on a platform we know less about.
 *
 * @param platform - Host platform (default: this process).
 * @returns The minimum status bar interval of every section, in milliseconds.
 */
export function measuredMinimums(platform: NodeJS.Platform = process.platform): Readonly<Record<SectionId, number>> {
  if (platform === 'darwin' || platform === 'linux') {
    return MEASURED_MIN_STATUS_BAR_MS[platform];
  }
  const highest = {} as Record<SectionId, number>;
  for (const section of SECTIONS) {
    highest[section] = Math.max(...Object.values(MEASURED_MIN_STATUS_BAR_MS).map((m) => m[section]));
  }
  return highest;
}

/** Default status bar interval per section: how often it reads its source and updates its text. */
export const DEFAULT_STATUS_BAR_MS: Readonly<Record<SectionId, number>> = {
  cpu: 2000,
  freq: 2000,
  temp: 10_000,
  mem: 2000,
  battery: 10_000,
  disk: 10_000,
};

/** Default tooltip interval per section (Static mode with auto-refresh). */
export const DEFAULT_TOOLTIP_MS: Readonly<Record<SectionId, number>> = {
  cpu: 5000,
  freq: 5000,
  temp: 10_000,
  mem: 5000,
  battery: 10_000,
  disk: 10_000,
};

/** Lowest accepted status bar base priority (mirabar.priority). */
export const MIN_PRIORITY = -10_000;
/** Highest accepted status bar base priority (mirabar.priority). */
export const MAX_PRIORITY = 10_000;

/**
 * Minimum status bar interval of a section.
 *
 * @param section - Status bar section.
 * @param allowFast - mirabar.allowFastRefresh: lowers every minimum to MIN_INTERVAL_MS.
 * @param platform - Host platform whose measurements apply (default: this process).
 * @returns The minimum in milliseconds: MIN_INTERVAL_MS with `allowFast`, else the larger of it and the measured minimum.
 */
export function minStatusBarMs(section: SectionId, allowFast: boolean, platform: NodeJS.Platform = process.platform): number {
  return allowFast ? MIN_INTERVAL_MS : Math.max(MIN_INTERVAL_MS, measuredMinimums(platform)[section]);
}

/**
 * Validates a per-section interval object: missing or invalid entries take `fallback[section]`, and
 * values are rounded and clamped to [min(section), MAX_INTERVAL_MS].
 *
 * @param raw - Untrusted value (settings or panel).
 * @param fallback - Value per section when `raw` has none.
 * @param min - Minimum per section (default: MIN_INTERVAL_MS).
 * @returns The validated interval of every section, in milliseconds.
 */
export function readIntervals(
  raw: unknown,
  fallback: Readonly<Record<SectionId, number>>,
  min: (section: SectionId) => number = () => MIN_INTERVAL_MS
): Record<SectionId, number> {
  const values = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const result = {} as Record<SectionId, number>;
  for (const section of SECTIONS) {
    const value = values[section];
    const chosen = typeof value === 'number' && Number.isFinite(value) ? value : fallback[section];
    result[section] = Math.round(Math.min(MAX_INTERVAL_MS, Math.max(min(section), chosen)));
  }
  return result;
}

/**
 * Value the user set for a key in any scope (workspace folder, workspace, then user), or undefined when
 * only the default applies.
 *
 * @param config - Configuration to inspect.
 * @param key - Setting key, without the 'mirabar.' prefix.
 */
function userValue(config: vscode.WorkspaceConfiguration, key: string): unknown {
  const inspected = config.inspect<unknown>(key);
  return inspected?.workspaceFolderValue ?? inspected?.workspaceValue ?? inspected?.globalValue;
}

/**
 * Stored per-section intervals (mirabar.statusBarMs, mirabar.tooltipMs) with defaults for the sections
 * the user did not set, before any minimum is applied.
 *
 * @param config - Configuration to read (default: the 'mirabar' section of the workspace configuration).
 * @returns The status bar and tooltip intervals per section, in milliseconds.
 */
export function readStoredIntervals(config: vscode.WorkspaceConfiguration = vscode.workspace.getConfiguration('mirabar')): {
  statusBarMs: Record<SectionId, number>;
  tooltipMs: Record<SectionId, number>;
} {
  // The user's own object, not get(): a partial object then keeps the defaults of the other sections.
  return {
    statusBarMs: readIntervals(userValue(config, 'statusBarMs'), DEFAULT_STATUS_BAR_MS),
    tooltipMs: readIntervals(userValue(config, 'tooltipMs'), DEFAULT_TOOLTIP_MS),
  };
}

/**
 * Strongly typed configuration options for MiraBar.
 */
export interface MiraBarConfig {
  /** Whether to show CPU usage percentage in the status bar. */
  showCpuUsage: boolean;
  /** Whether to show CPU clock frequency in the status bar. */
  showCpuFreq: boolean;
  /** Whether to show CPU temperature in the status bar. */
  showCpuTemp: boolean;
  /** Whether to show RAM consumption in the status bar. */
  showMem: boolean;
  /** Whether to show battery percentage in the status bar. */
  showBattery: boolean;
  /** Whether to show disk space in the status bar. */
  showDisk: boolean;
  /** Whether to show the settings (gear) widget in the status bar. */
  showSettings: boolean;
  /** Left-to-right order of the metric widgets in the status bar. */
  order: SectionId[];
  /** Format used to render disk space strings. */
  diskFormat: DiskSpaceFormat;
  /** Explicit filesystem mount points to monitor. Empty means active workspace or root. */
  diskDrives: string[];
  /** Display unit for CPU frequency (GHz, MHz, KHz, Hz). */
  freqUnit: FreqUnit;
  /** Display unit for memory metrics (GB, MB, KB, B). */
  memUnit: MemUnit;
  /** Base priority for status bar positioning. */
  priority: number;
  /** Status bar alignment side ('Left' | 'Right'). */
  alignment: Alignment;
  /** Tooltip mode: 'Static' (on click, plus optional auto-refresh at tooltipMs) or 'Live' (with every read). */
  tooltipMode: TooltipMode;
  /** Static mode: whether tooltips refresh automatically at tooltipMs (otherwise only on click). */
  tooltipAutoRefresh: boolean;
  /**
   * Effective status bar interval per section (ms, minimums applied): how often the section reads its
   * source and updates its text. Live tooltips follow it.
   */
  statusBarMs: Record<SectionId, number>;
  /**
   * Effective Static tooltip interval per section (ms): the stored value, never shorter than the
   * section's status bar interval (a tooltip can only show what was read).
   */
  tooltipMs: Record<SectionId, number>;
  /** Lowers every measured minimum to MIN_INTERVAL_MS (performance impact, see package.json). */
  allowFastRefresh: boolean;
  /** CPU core breakdown layout in tooltip: 'Table' (compact side-by-side grid) or 'List' (vertical clusters). */
  cpuTooltipLayout: CpuLayout;
  /** Multi-disk status bar display mode: 'All' or 'MostFull'. */
  diskMultiDisplay: DiskMultiDisplay;
  /** Format used to display System Load Average on Darwin: 'Percent' or 'Value'. */
  loadFormat: LoadFormat;
  /** Linux component temperature sensors (SSD, RAM, Wi-Fi, battery): 'awake', 'always' or 'off'. */
  componentSensors: ComponentSensorsMode;
}

/** Receives the warnings about invalid settings (the extension's output channel), once set. */
let warn: ((message: string) => void) | undefined;

/** Invalid values already reported, as 'key=value': each one is logged once, not at every read. */
const reported = new Set<string>();

/**
 * Sets where invalid settings are reported (the output channel; undefined stops reporting). Values read
 * before it is set are reported at the first read after.
 *
 * @param log - Receiver of the warnings, or undefined to stop reporting.
 */
export function setConfigLog(log: { warn(message: string): void } | undefined): void {
  warn = log ? (message) => log.warn(message) : undefined;
}

/**
 * Reports an invalid setting once per value.
 *
 * @param key - Setting key, without the 'mirabar.' prefix.
 * @param raw - The invalid value as read.
 * @param fallback - Value used instead.
 */
function reportInvalid(key: string, raw: unknown, fallback: unknown): void {
  const id = `${key}=${JSON.stringify(raw)}`;
  if (!warn || reported.has(id)) {
    return;
  }
  reported.add(id);
  warn(`Setting mirabar.${key}: invalid value ${JSON.stringify(raw)}, using ${JSON.stringify(fallback)}`);
}

// Readers of one setting. VS Code does not enforce the package.json schema on settings.json (a wrong type
// or an unknown option is only underlined), so every value is checked here: an invalid one falls back to
// the default and is logged.

/**
 * A boolean setting; a value of another type is reported and replaced by `fallback`.
 *
 * @param config - Configuration to read.
 * @param key - Setting key, without the 'mirabar.' prefix.
 * @param fallback - Value when the setting is unset or invalid.
 */
function readBoolean(config: vscode.WorkspaceConfiguration, key: string, fallback: boolean): boolean {
  const raw = config.get<unknown>(key);
  if (raw === undefined || typeof raw === 'boolean') {
    return raw ?? fallback;
  }
  reportInvalid(key, raw, fallback);
  return fallback;
}

/**
 * A setting restricted to a list of strings; a value outside the list is reported and replaced by `fallback`.
 *
 * @param config - Configuration to read.
 * @param key - Setting key, without the 'mirabar.' prefix.
 * @param options - Accepted values.
 * @param fallback - Value when the setting is unset or invalid.
 */
function readEnum<T extends string>(config: vscode.WorkspaceConfiguration, key: string, options: readonly T[], fallback: T): T {
  const raw = config.get<unknown>(key);
  if (raw === undefined) {
    return fallback;
  }
  if ((options as readonly unknown[]).includes(raw)) {
    return raw as T;
  }
  reportInvalid(key, raw, fallback);
  return fallback;
}

/**
 * A list of strings: entries that are not strings are dropped (and reported), the others kept. A value
 * that is not a list is reported and replaced by `fallback`.
 *
 * @param config - Configuration to read.
 * @param key - Setting key, without the 'mirabar.' prefix.
 * @param fallback - Value when the setting is unset or invalid (copied, never returned as is).
 */
function readStringArray(config: vscode.WorkspaceConfiguration, key: string, fallback: readonly string[]): string[] {
  const raw = config.get<unknown>(key);
  if (raw === undefined) {
    return [...fallback];
  }
  if (!Array.isArray(raw)) {
    reportInvalid(key, raw, fallback);
    return [...fallback];
  }
  const strings = raw.filter((value): value is string => typeof value === 'string');
  if (strings.length !== raw.length) {
    reportInvalid(key, raw, strings);
  }
  return strings;
}

/**
 * A finite number, clamped to [min, max]; a value that is not a finite number is reported and replaced by `fallback`.
 *
 * @param config - Configuration to read.
 * @param key - Setting key, without the 'mirabar.' prefix.
 * @param fallback - Value when the setting is unset or invalid (clamped too).
 * @param min - Lowest accepted value.
 * @param max - Highest accepted value.
 */
function readFiniteNumber(config: vscode.WorkspaceConfiguration, key: string, fallback: number, min: number, max: number): number {
  const raw = config.get<unknown>(key);
  let value = fallback;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    value = raw;
  } else if (raw !== undefined) {
    reportInvalid(key, raw, fallback);
  }
  return Math.min(max, Math.max(min, value));
}

/**
 * The other value of a two-option setting: the quick toggles (commands and gear tooltip links).
 *
 * @param options - The two values of the setting.
 * @param value - Current value.
 * @returns The option that is not `value` (the first one when `value` is neither).
 */
export function otherOption<T>(options: readonly [T, T], value: T): T {
  return value === options[0] ? options[1] : options[0];
}

/**
 * Retrieves the current MiraBar settings from VS Code workspace configuration. Invalid values are logged
 * (see setConfigLog) and replaced by the default.
 *
 * @returns An immutable snapshot of the user configuration with safe defaults applied.
 */
export function getConfig(): MiraBarConfig {
  const config = vscode.workspace.getConfiguration('mirabar');
  const allowFastRefresh = readBoolean(config, 'allowFastRefresh', false);
  const stored = readStoredIntervals(config);
  const statusBarMs = readIntervals(stored.statusBarMs, DEFAULT_STATUS_BAR_MS, (s) => minStatusBarMs(s, allowFastRefresh));
  const tooltipMs = readIntervals(stored.tooltipMs, DEFAULT_TOOLTIP_MS, (s) => statusBarMs[s]);

  return {
    showCpuUsage: readBoolean(config, 'show.cpuusage', true),
    showCpuFreq: readBoolean(config, 'show.cpufreq', true),
    showCpuTemp: readBoolean(config, 'show.cputemp', true),
    showMem: readBoolean(config, 'show.mem', true),
    showBattery: readBoolean(config, 'show.battery', true),
    showDisk: readBoolean(config, 'show.disk', false),
    showSettings: readBoolean(config, 'show.settings', true),
    order: readWidgetOrder(config.get<unknown>('order')),
    diskFormat: readEnum(config, 'disk.format', DISK_SPACE_FORMATS, 'PercentRemaining'),
    diskDrives: readStringArray(config, 'disk.drives', []),
    diskMultiDisplay: readEnum(config, 'disk.multiDisplay', DISK_MULTI_DISPLAYS, 'All'),
    freqUnit: readEnum(config, 'freq.unit', FREQ_UNITS, 'GHz'),
    memUnit: readEnum(config, 'mem.unit', MEM_UNITS, 'GB'),
    priority: readFiniteNumber(config, 'priority', 100, MIN_PRIORITY, MAX_PRIORITY),
    alignment: readEnum(config, 'alignment', ALIGNMENTS, 'Left'),
    tooltipMode: readEnum(config, 'tooltip.mode', TOOLTIP_MODES, 'Static'),
    tooltipAutoRefresh: readBoolean(config, 'tooltip.autoRefresh', true),
    statusBarMs,
    tooltipMs,
    allowFastRefresh,
    cpuTooltipLayout: readEnum(config, 'tooltip.cpuLayout', CPU_LAYOUTS, 'Table'),
    loadFormat: readEnum(config, 'loadFormat', LOAD_FORMATS, 'Percent'),
    componentSensors: readEnum(config, 'temperature.componentSensors', COMPONENT_SENSORS_MODES, 'awake'),
  };
}
