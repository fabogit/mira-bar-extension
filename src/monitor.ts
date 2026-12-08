import * as vscode from 'vscode';
import { NEVER, SYSTEM_CLOCK, type Clock } from './clock.js';
import { otherOption, readStoredIntervals, SECTIONS, type MiraBarConfig, type SectionId } from './config.js';
import { TOOLTIP_COMMANDS } from './commands.js';
import { formatClock, formatDuration, renderDynamicAsciiTable } from './format.js';
import {
  renderBattery,
  renderCpu,
  renderDisk,
  renderFreqOrLoad,
  renderMemory,
  renderTemp,
  SECTION_LABELS,
  type RenderContext,
  type Rendered,
} from './sections.js';
import type { TelemetryPlatformProvider } from './platform/interface.js';
import type { DiskProvider } from './disk/disk_provider.js';
import { CPU_LAYOUTS, DISK_MULTI_DISPLAY_NAMES, DISK_MULTI_DISPLAYS, LOAD_FORMATS, TOOLTIP_MODES } from './types.js';

/**
 * Sections due within this margin of a wake-up are read in it: timers never fire exactly on time, and
 * close deadlines then share one wake-up instead of two.
 */
const SCHEDULE_SLACK_MS = 25;

/**
 * Sources refreshed off the event loop this long before their read:
 * - temperature (requestTempRefresh, macOS and Linux): a background sensor pass (macOS: the HID sensors,
 *   ~16-19 ms of wall time on an M4; Linux: the component sensors), so the read shows a reading taken
 *   just before it instead of one a whole interval old;
 * - battery (Linux ACPI): one read on the libuv pool pays the embedded controller query (~250 µs once
 *   the driver's 1 s cache has expired), so the read on this thread is served from the cache (#40).
 */
const PREFETCH_MS = 100;

/** Sections with a source that can be refreshed ahead of the read (PREFETCH_MS). */
const PREFETCH_SECTIONS = ['temp', 'battery'] as const;
type PrefetchSection = (typeof PREFETCH_SECTIONS)[number];

/**
 * Battery prefetch only from this interval up: the ACPI driver caches the battery state for 1 s
 * (`battery.cache_time`), so at shorter intervals most reads hit the cache anyway and the refresh
 * would add its cost to every read (#40, measured: at 200 ms the median grows from ~105 to ~150 µs).
 */
const BATTERY_PREFETCH_MIN_MS = 1000;

/**
 * CPU usage is the difference between two readings, and the first one after activation has only the
 * baseline taken by the provider a moment before: the second read comes this long after activation
 * instead of a whole interval later.
 */
const FIRST_CPU_DELTA_MS = 500;

/** Disk requests allowed in flight at once: the current one plus one superseded (possibly hung) one. */
const MAX_DISK_IN_FLIGHT = 2;

/** A per-section time table with no read yet (NEVER everywhere). */
const never = (): Record<SectionId, number> => ({ cpu: NEVER, freq: NEVER, temp: NEVER, mem: NEVER, battery: NEVER, disk: NEVER });

/**
 * Owns the status bar widgets and their schedule.
 *
 * Each section has two intervals (config.ts): the status bar interval, at which it reads its source and
 * updates its text, and the tooltip interval (Static mode), at which its tooltip is rebuilt from the
 * latest reading. There is no global tick: one timer wakes up at the earliest deadline among the visible
 * sections, and hidden sections cost nothing. The schedule runs on a monotonic clock (#62): a wall clock
 * set back or forward neither stops the reads nor makes them burst; the wall clock gives only the update
 * time shown in the tooltips.
 */
export class StatusBarMonitor implements vscode.Disposable {
  /** The metric widgets, recreated when their placement changes. */
  private items: Record<SectionId, vscode.StatusBarItem>;
  /** The gear widget, or null when mirabar.show.settings is off. */
  private settingsItem: vscode.StatusBarItem | null = null;
  /** Widgets currently shown (show() called, hide() not yet). */
  private readonly shown = new Set<vscode.StatusBarItem>();
  /** The one timer of the schedule, armed by schedule() at the earliest deadline (null when none runs). */
  private timer: NodeJS.Timeout | null = null;
  private disposed = false;
  /** Monotonic time of the last read per section (NEVER before the first): the status bar schedule. */
  private readonly lastReadAt = never();
  /** Monotonic time of the last tooltip rebuild per section (NEVER before the first). */
  private readonly lastTooltipAt = never();
  /** lastReadAt per section for which the refresh before the next read was already requested (PREFETCH_MS). */
  private readonly prefetchedFor: Record<PrefetchSection, number | undefined> = { temp: undefined, battery: undefined };
  /** Sequence number of the temperature reading in the current tooltip (Live rebuilds on change). */
  private tempTooltipSeq: number | undefined;
  /**
   * The disk sample in flight, if any. statfs can hang on a dead network mount: other sections keep
   * running, no new request for the same paths starts until it returns, and a change of paths starts
   * a new request whose result replaces the stale one.
   */
  private diskPending: { seq: number; key: string; withTooltip: boolean } | null = null;
  /** Sequence number of the last disk request started: a result is used only if it is still the pending one. */
  private diskSeq = 0;
  /**
   * Disk requests started and not yet settled, superseded ones included. Each hung statfs holds a libuv
   * pool thread (4 by default, shared by the whole extension host), so at most MAX_DISK_IN_FLIGHT run.
   */
  private diskInFlight = 0;
  /** Last error logged per section: each distinct error is logged once in a row. */
  private readonly lastErrors: Partial<Record<SectionId, string>> = {};
  /** The provider reports the system load instead of the CPU frequency (labels, load format option). */
  private readonly isDarwin: boolean;

  /**
   * Creates the widgets, reads every visible section once and starts the schedule.
   *
   * @param provider - Platform telemetry source.
   * @param diskProvider - Disk space source (async, off the event loop).
   * @param log - Where read errors are logged, once in a row per section.
   * @param config - Initial configuration (replaced by applyConfig()).
   * @param clock - Monotonic and wall clock (default: the system clocks; a fake in tests).
   */
  constructor(
    private readonly provider: TelemetryPlatformProvider,
    private readonly diskProvider: DiskProvider,
    private readonly log: vscode.LogOutputChannel,
    private config: MiraBarConfig,
    private readonly clock: Clock = SYSTEM_CLOCK
  ) {
    this.isDarwin = provider.platformName === 'darwin';
    this.provider.setComponentSensors?.(config.componentSensors);
    this.items = this.createItems();
    this.run(true);
    const cpuMs = config.statusBarMs.cpu;
    if (this.visible('cpu') && cpuMs > FIRST_CPU_DELTA_MS) {
      this.lastReadAt.cpu -= cpuMs - FIRST_CPU_DELTA_MS;
      this.run(false);
    }
  }

  /** Reads every visible section now and rebuilds every tooltip (click, command). */
  public refresh(): void {
    this.run(true);
  }

  /** Applies a new configuration: component sensors (Linux), placement, gear tooltip, then a full refresh. */
  public applyConfig(next: MiraBarConfig): void {
    if (this.disposed) {
      return;
    }
    const placementChanged =
      next.priority !== this.config.priority ||
      next.alignment !== this.config.alignment ||
      next.showSettings !== this.config.showSettings ||
      next.order.join() !== this.config.order.join();
    this.config = next;
    this.provider.setComponentSensors?.(next.componentSensors);
    if (placementChanged) {
      // VS Code cannot move an existing item: recreate them.
      this.disposeItems();
      this.items = this.createItems();
    } else if (this.settingsItem) {
      this.settingsItem.tooltip = trustedMarkdown(buildSettingsTooltip(next, this.isDarwin));
    }
    this.run(true);
  }

  /** Stops the timer, drops the pending disk request, disposes the widgets and the provider. Safe to call twice. */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.diskPending = null;
    this.disposeItems();
    this.provider.dispose?.();
  }

  // --- widgets -------------------------------------------------------------------------------------

  /**
   * Creates the metric widgets (plus the optional gear widget at the end) in the configured order.
   * VS Code places higher priorities further left on both sides, so priorities decrease along the order.
   *
   * @returns The metric widgets by section (the gear widget is kept in `settingsItem`).
   */
  private createItems(): Record<SectionId, vscode.StatusBarItem> {
    const config = this.config;
    const align = config.alignment === 'Right' ? vscode.StatusBarAlignment.Right : vscode.StatusBarAlignment.Left;
    const slots = config.order.length + 1; // metrics + gear
    const top = config.alignment === 'Left' ? config.priority : config.priority + slots - 1;

    const created = {} as Record<SectionId, vscode.StatusBarItem>;
    config.order.forEach((section, index) => {
      const item = vscode.window.createStatusBarItem(align, top - index);
      item.command = 'mirabar.refresh';
      item.name = `MiraBar: ${SECTION_LABELS[section](this.isDarwin)}`;
      created[section] = item;
    });
    if (config.showSettings) {
      this.settingsItem = vscode.window.createStatusBarItem(align, top - config.order.length);
      this.settingsItem.text = '$(settings-gear)';
      this.settingsItem.command = 'mirabar.openSettings';
      this.settingsItem.name = 'MiraBar Settings';
      this.settingsItem.tooltip = trustedMarkdown(buildSettingsTooltip(config, this.isDarwin));
      this.settingsItem.show();
    }
    for (const section of SECTIONS) {
      this.lastTooltipAt[section] = NEVER; // new items have no tooltip yet
    }
    return created;
  }

  /** Disposes the metric widgets and the gear widget. */
  private disposeItems(): void {
    for (const item of Object.values(this.items)) {
      item.dispose();
    }
    this.shown.clear();
    if (this.settingsItem) {
      this.settingsItem.dispose();
      this.settingsItem = null;
    }
  }

  /** Hides a section's widget if it is shown. */
  private hide(section: SectionId): void {
    const item = this.items[section];
    if (this.shown.delete(item)) {
      item.hide();
    }
  }

  /**
   * Writes a rendered section to its widget, touching only what changed: rewriting an unchanged
   * text or tooltip makes VS Code re-render the item and closes an open hover.
   *
   * @param section - Section whose widget is written (and shown if it was hidden).
   * @param rendered - Text and tooltip; a null tooltip leaves the current one untouched.
   * @param at - Monotonic time of the reading, recorded as the last tooltip rebuild when a tooltip is written.
   */
  private apply(section: SectionId, rendered: Rendered, at: number): void {
    const item = this.items[section];
    if (item.text !== rendered.text) {
      item.text = rendered.text;
    }
    if (rendered.tooltip !== null) {
      this.lastTooltipAt[section] = at;
      const current = item.tooltip instanceof vscode.MarkdownString ? item.tooltip.value : item.tooltip;
      if (current !== rendered.tooltip) {
        item.tooltip = trustedMarkdown(rendered.tooltip);
      }
    }
    if (!this.shown.has(item)) {
      item.show();
      this.shown.add(item);
    }
  }

  // --- schedule ------------------------------------------------------------------------------------

  /**
   * Whether a section is shown: enabled in the configuration and, for the battery, present on the machine.
   *
   * @param section - Section to check.
   */
  private visible(section: SectionId): boolean {
    const c = this.config;
    switch (section) {
      case 'cpu':
        return c.showCpuUsage;
      case 'freq':
        return c.showCpuFreq;
      case 'temp':
        return c.showCpuTemp;
      case 'mem':
        return c.showMem;
      case 'battery':
        if (!c.showBattery) {
          return false;
        }
        try {
          return this.provider.isBatteryAvailable();
        } catch {
          return false; // also called by schedule(), outside the per-section error handling
        }
      case 'disk':
        return c.showDisk;
    }
  }

  /**
   * When the refresh ahead of a section's next read is due, or null when there is none to request:
   * temperature (macOS sensors, Linux components) at intervals of 400 ms or more, battery at
   * BATTERY_PREFETCH_MIN_MS or more; at most one per read.
   *
   * @param section - Section whose source can be refreshed ahead of the read.
   * @returns Monotonic time (PREFETCH_MS before the next read), or null when no refresh is to be requested.
   */
  private prefetchAt(section: PrefetchSection): number | null {
    const interval = this.config.statusBarMs[section];
    const enabled =
      section === 'temp'
        ? this.config.showCpuTemp && this.provider.requestTempRefresh !== undefined && interval >= 4 * PREFETCH_MS
        : this.provider.requestBatteryRefresh !== undefined && interval >= BATTERY_PREFETCH_MIN_MS && this.visible('battery');
    if (!enabled || this.prefetchedFor[section] === this.lastReadAt[section]) {
      return null;
    }
    return this.lastReadAt[section] + interval - PREFETCH_MS;
  }

  /**
   * One wake-up: requests the refreshes ahead of a read that are due (temperature, battery), reads every
   * section whose status bar interval has elapsed (all of them when forced) and schedules the next wake-up.
   * An error in one section is logged and does not stop the others.
   *
   * @param force - Read every visible section and rebuild every tooltip, whatever the intervals (no refresh ahead).
   */
  private run(force: boolean): void {
    if (this.disposed) {
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const now = this.clock.now();
    for (const section of PREFETCH_SECTIONS) {
      const at = force ? null : this.prefetchAt(section);
      if (at !== null && now + SCHEDULE_SLACK_MS >= at) {
        this.prefetchedFor[section] = this.lastReadAt[section];
        if (section === 'temp') {
          this.provider.requestTempRefresh?.();
        } else {
          this.provider.requestBatteryRefresh?.();
        }
      }
    }
    for (const section of SECTIONS) {
      try {
        this.processSection(section, now, force);
        delete this.lastErrors[section];
      } catch (err) {
        // Keep the previous display; log each distinct error once in a row.
        const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
        if (message !== this.lastErrors[section]) {
          this.lastErrors[section] = message;
          this.log.error(`${SECTION_LABELS[section](this.isDarwin)}: ${message}`);
        }
      }
    }
    this.schedule();
  }

  /**
   * Arms one timer at the earliest deadline among the visible sections and the refreshes ahead of a read
   * (none when all are hidden). A visible section never read (NEVER) is due at once.
   */
  private schedule(): void {
    let next = Number.POSITIVE_INFINITY;
    for (const section of SECTIONS) {
      if (this.visible(section)) {
        next = Math.min(next, this.lastReadAt[section] + this.config.statusBarMs[section]);
      }
    }
    for (const section of PREFETCH_SECTIONS) {
      const at = this.prefetchAt(section);
      if (at !== null) {
        next = Math.min(next, at);
      }
    }
    if (next === Number.POSITIVE_INFINITY) {
      return;
    }
    this.timer = setTimeout(() => this.run(false), Math.max(0, next - this.clock.now()));
    this.timer.unref();
  }

  /**
   * Whether a section's tooltip is rebuilt with the reading taken now.
   * Live: with every reading. Static: on click, and with auto-refresh at the read closest to the tooltip
   * interval (so the update time in the tooltip is always the time of its reading).
   *
   * @param section - Section to check.
   * @param now - Monotonic time of the read.
   * @param force - Click or command: always rebuild.
   */
  private tooltipDue(section: SectionId, now: number, force: boolean): boolean {
    const c = this.config;
    if (force || this.lastTooltipAt[section] === NEVER || c.tooltipMode === 'Live') {
      return true;
    }
    if (!c.tooltipAutoRefresh) {
      return false;
    }
    return now - this.lastTooltipAt[section] >= c.tooltipMs[section] - c.statusBarMs[section] / 2;
  }

  /**
   * Builds what the renderers need besides the reading.
   *
   * @param at - Monotonic time of the reading, shown as the wall-clock time it was taken.
   * @param section - Section to render (its status bar interval sets the clock precision; only 'cpu' gets the topology).
   */
  private context(at: number, section: SectionId): RenderContext {
    const wallAt = this.clock.wallNow() - (this.clock.now() - at);
    return {
      config: this.config,
      updatedAt: formatClock(new Date(wallAt), this.config.statusBarMs[section] < 1000),
      topology: section === 'cpu' ? this.provider.getTopologyDescription?.() : undefined,
    };
  }

  /**
   * Reads one section if it is due and writes the result to its widget: hides the widget when the section
   * is not visible or the provider has no reading. The disk read is started here and rendered when it arrives.
   *
   * @param section - Section to process.
   * @param now - Monotonic time of the wake-up.
   * @param force - Read even if the interval has not elapsed, and rebuild the tooltip.
   */
  private processSection(section: SectionId, now: number, force: boolean): void {
    if (!this.visible(section)) {
      this.hide(section);
      return;
    }
    const interval = this.config.statusBarMs[section];
    if (!force && this.lastReadAt[section] !== NEVER && now - this.lastReadAt[section] + SCHEDULE_SLACK_MS < interval) {
      return;
    }
    this.lastReadAt[section] = now;
    let withTooltip = this.tooltipDue(section, now, force);
    const ctx = this.context(now, section);

    switch (section) {
      case 'cpu': {
        const cpu = this.provider.sampleCpu();
        if (cpu) {
          this.apply(section, renderCpu(cpu, ctx, withTooltip), now);
        } else {
          this.hide(section);
        }
        break;
      }
      case 'freq': {
        const info = this.provider.sampleFreqOrLoad();
        if (info) {
          this.apply(section, renderFreqOrLoad(info, ctx, withTooltip), now);
        } else {
          this.hide(section);
        }
        break;
      }
      case 'temp': {
        // Accept the reading requested ahead of this read; without one, request a pass for the next read.
        const temp = this.provider.sampleTemp(interval / 2);
        if (!temp) {
          this.hide(section);
          break;
        }
        if (this.config.tooltipMode === 'Live' && !force && temp.sampleSeq !== undefined && temp.sampleSeq === this.tempTooltipSeq) {
          withTooltip = false; // same reading as the current tooltip
        }
        if (withTooltip) {
          this.tempTooltipSeq = temp.sampleSeq;
        }
        // The tooltip shows when the sensors were read, which can precede this read (cached reading).
        const tempCtx = temp.ageMs ? this.context(now - temp.ageMs, section) : ctx;
        this.apply(section, renderTemp(temp, tempCtx, withTooltip), now);
        break;
      }
      case 'mem': {
        const mem = this.provider.sampleMemory();
        if (mem) {
          this.apply(section, renderMemory(mem, ctx, withTooltip), now);
        } else {
          this.hide(section);
        }
        break;
      }
      case 'battery': {
        const battery = this.provider.sampleBattery();
        if (battery) {
          this.apply(section, renderBattery(battery, ctx, withTooltip), now);
        } else {
          this.hide(section);
        }
        break;
      }
      case 'disk':
        this.readDisk(withTooltip);
        break;
    }
  }

  /**
   * Starts a disk sample off the event loop turn; the widget is rendered when the result arrives. Does
   * nothing while a request for the same paths is pending (its result serves this read too) or while
   * MAX_DISK_IN_FLIGHT requests are unsettled.
   *
   * @param withTooltip - Whether the tooltip is rebuilt with the result.
   */
  private readDisk(withTooltip: boolean): void {
    const drives = this.config.diskDrives;
    const defaultPath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '/';
    const key = JSON.stringify([drives, defaultPath]);
    if (this.diskPending && this.diskPending.key === key) {
      this.diskPending.withTooltip ||= withTooltip; // same paths in flight: its result serves this read
      return;
    }
    if (this.diskInFlight >= MAX_DISK_IN_FLIGHT) {
      return; // earlier requests still hung: retried at the next disk read
    }
    const seq = ++this.diskSeq;
    this.diskPending = { seq, key, withTooltip };
    this.diskInFlight++;
    const settled = (): void => {
      this.diskInFlight--;
    };
    this.diskProvider
      .sample(drives, defaultPath)
      .finally(settled)
      .then(
        (disks) => {
          if (this.disposed || this.diskPending?.seq !== seq) {
            return; // disposed, or superseded by a request for other paths
          }
          const rebuild = this.diskPending.withTooltip;
          this.diskPending = null;
          if (!this.config.showDisk) {
            return;
          }
          if (disks.length === 0) {
            return this.hide('disk');
          }
          const at = this.clock.now();
          this.apply('disk', renderDisk(disks, this.context(at, 'disk'), rebuild), at);
        },
        () => {
          if (this.diskPending?.seq === seq) {
            this.diskPending = null;
          }
        }
      );
  }
}

/**
 * Tooltip Markdown whose `command:` links may run the extension's own commands only (not
 * `isTrusted = true`: a link that got into the text from outside would run any command of VS Code).
 *
 * @param value - Markdown text (theme icons enabled).
 */
function trustedMarkdown(value: string): vscode.MarkdownString {
  const md = new vscode.MarkdownString(value, true);
  md.isTrusted = { enabledCommands: TOOLTIP_COMMANDS };
  return md;
}

/**
 * Tooltip of the settings (gear) widget, as two tables: the sections (shown, status bar and tooltip
 * intervals in effect, in status bar order) and the display options with one-click toggles, plus a
 * link to the full panel.
 *
 * @param config - Configuration in effect.
 * @param isDarwin - The provider reports the system load instead of the CPU frequency (TelemetryPlatformProvider.platformName).
 * @returns Markdown for the gear widget's tooltip.
 */
function buildSettingsTooltip(config: MiraBarConfig, isDarwin: boolean): string {
  const mode = config.tooltipMode;
  const shown: Record<SectionId, boolean> = {
    cpu: config.showCpuUsage,
    freq: config.showCpuFreq,
    temp: config.showCpuTemp,
    mem: config.showMem,
    battery: config.showBattery,
    disk: config.showDisk,
  };
  // Stored values, to flag where what applies differs from what is set.
  const stored = readStoredIntervals();
  let raised = false;
  const barCell = (section: SectionId): string => {
    if (config.statusBarMs[section] > stored.statusBarMs[section]) {
      raised = true;
      return `${formatDuration(config.statusBarMs[section])} *`;
    }
    return formatDuration(config.statusBarMs[section]);
  };
  const tooltipCell = (section: SectionId): string => {
    if (mode === 'Live' || (config.tooltipAutoRefresh && stored.tooltipMs[section] < config.statusBarMs[section])) {
      return 'with bar'; // Live, or a tooltip interval shorter than the status bar
    }
    return config.tooltipAutoRefresh ? formatDuration(config.tooltipMs[section]) : 'on click';
  };
  const sectionRows = config.order.map((section) => [SECTION_LABELS[section](isDarwin), shown[section] ? 'yes' : 'no', barCell(section), tooltipCell(section)]);
  const notes: string[] = [];
  if (raised) {
    notes.push('\\* raised to its measured minimum ([details](command:mirabar.openSettings))');
  }

  // Options: a Markdown table, because the toggles are command links (not possible in a code block).
  const option = (name: string, current: string, action: string, command: string): string => `| ${name} | ${current} | [${action}](command:${command}) |`;
  const options = [
    '| Option | Current | |',
    '| :--- | :--- | :--- |',
    option('Tooltip mode', mode, `switch to ${otherOption(TOOLTIP_MODES, mode)}`, 'mirabar.toggleTooltipMode'),
  ];
  if (mode === 'Static') {
    options.push(
      option('Auto-refresh', config.tooltipAutoRefresh ? 'on' : 'off', `turn ${config.tooltipAutoRefresh ? 'off' : 'on'}`, 'mirabar.toggleTooltipAutoRefresh')
    );
  }
  options.push(option('CPU cores', config.cpuTooltipLayout, `switch to ${otherOption(CPU_LAYOUTS, config.cpuTooltipLayout)}`, 'mirabar.toggleCpuLayout'));
  if (isDarwin) {
    options.push(option('System load', config.loadFormat, `switch to ${otherOption(LOAD_FORMATS, config.loadFormat)}`, 'mirabar.toggleLoadFormat'));
  }
  options.push(
    option(
      'Several disks',
      DISK_MULTI_DISPLAY_NAMES[config.diskMultiDisplay],
      `switch to ${DISK_MULTI_DISPLAY_NAMES[otherOption(DISK_MULTI_DISPLAYS, config.diskMultiDisplay)]}`,
      'mirabar.toggleDiskMultiDisplay'
    )
  );

  return [
    '### MiraBar Settings',
    '',
    ...renderDynamicAsciiTable(
      [
        { header: 'Section', align: 'left' },
        { header: 'Shown', align: 'left' },
        { header: 'Status bar', align: 'right' },
        { header: 'Tooltip', align: 'right' },
      ],
      sectionRows
    ),
    ...notes,
    '',
    ...options,
    '',
    '---',
    '[$(settings-gear) Open settings panel](command:mirabar.openSettings)',
  ].join('\n');
}
