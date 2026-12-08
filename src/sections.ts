/**
 * Section renderers: turn one reading into the status bar text and, when requested, the tooltip
 * Markdown. Pure functions (no VS Code API, no sampling), so every section renders the same way
 * whatever schedule triggered it.
 */
import type { MiraBarConfig, SectionId } from './config.js';
import {
  barCell,
  FREQ_TEXT_WIDTH,
  formatBytes,
  formatMinutes,
  padNum,
  renderCoreList,
  renderDynamicAsciiTable,
  renderMonospaceTable,
  sanitizeExternal,
  sanitizeMarkdownText,
  sanitizeStatusText,
  UNIT_DIVISORS,
  type ColumnDef,
  type CoreLoad,
} from './format.js';
import type { BatteryInfo, CpuUsageInfo, DiskDriveInfo, FreqOrLoadInfo, MemoryInfo, TemperatureInfo } from './types.js';

/** Output of a section renderer. */
export interface Rendered {
  /** Status bar text. */
  text: string;
  /** Tooltip Markdown, or null when the tooltip was not requested (the current one is kept). */
  tooltip: string | null;
}

/** Inputs shared by the renderers. */
export interface RenderContext {
  /** Configuration in effect: units, formats, layouts. */
  config: MiraBarConfig;
  /** Time of the reading shown, already formatted (e.g. '16:15:27' or '16:15:27.4'). */
  updatedAt: string;
  /** Platform topology description (e.g. 'Apple M4 (4P + 6E)'), if any. */
  topology?: string | undefined;
}

/** Full section names, as in the settings panel ('freq' is system load on macOS, frequency on Linux). */
export const SECTION_LABELS: Record<SectionId, (isDarwin: boolean) => string> = {
  cpu: () => 'CPU usage',
  freq: (isDarwin) => (isDarwin ? 'System load' : 'CPU frequency'),
  temp: () => 'Temperature',
  mem: () => 'Memory',
  battery: () => 'Battery',
  disk: () => 'Disk',
};

/**
 * Common tooltip footer: the time of the reading shown and the settings / refresh links, on two lines.
 *
 * @param updatedAt - Formatted time of the reading.
 */
function tooltipFooter(updatedAt: string): string[] {
  return ['---', `*Updated at ${updatedAt}*`, '', '[$(gear) Settings](command:mirabar.openSettings) · [$(refresh) Refresh](command:mirabar.refresh)'];
}

/** Limit of the CPU row when the kernel exposes no trip point, and bar scale of sensors without limits. */
const DEFAULT_TEMP_LIMIT_C = 100;

/** Limits of the macOS rows, which come without thresholds: SoC die (peak and average), NAND flash, battery cell. */
const DARWIN_SOC_DIE_LIMIT_C = 100;
const DARWIN_NAND_LIMIT_C = 75;
const DARWIN_BATTERY_CELL_LIMIT_C = 45;

/** Per-core tables from this many cores on are split into two side-by-side columns. */
const TWO_COLUMN_MIN_CORES = 4;

/**
 * Splits per-core rows into a left and a right column (the left one longer when odd), or keeps them
 * all on the left below TWO_COLUMN_MIN_CORES.
 */
function splitColumns<T>(items: T[]): [T[], T[]] {
  if (items.length < TWO_COLUMN_MIN_CORES) {
    return [items, []];
  }
  const mid = Math.ceil(items.length / 2);
  return [items.slice(0, mid), items.slice(mid)];
}

/**
 * CPU usage: overall percentage; tooltip with cluster summary and per-core breakdown.
 *
 * @param cpu - Reading to render.
 * @param ctx - Configuration, time of the reading and CPU topology.
 * @param withTooltip - Build the tooltip too (otherwise `tooltip` is null).
 * @returns Status bar text and, when requested, tooltip Markdown.
 */
export function renderCpu(cpu: CpuUsageInfo, ctx: RenderContext, withTooltip: boolean): Rendered {
  const text = `$(pulse) ${padNum(cpu.overallPercent.toFixed(2), 5)}%`;
  if (!withTooltip) {
    return { text, tooltip: null };
  }
  const coreCount = cpu.perCorePercent.length;
  const lines = ['### CPU Utilization'];
  const context: string[] = [];
  if (ctx.topology) {
    context.push(sanitizeMarkdownText(ctx.topology)); // CPU brand string: not ours, running Markdown
  }
  if (coreCount > 0) {
    context.push(`${coreCount} logical cores`);
  }
  if (context.length > 0) {
    lines.push(context.join(' · '));
  }
  lines.push('');

  // Summary table in the same style as the other sections: overall load, then per cluster.
  const summaryRows: string[][] = [['Overall', barCell(cpu.overallPercent)]];
  const coreTypes = cpu.coreTypes?.length === coreCount ? cpu.coreTypes : undefined;
  if (coreTypes) {
    for (const [type, label] of [
      ['P', 'Performance'],
      ['E', 'Efficiency'],
    ] as const) {
      const values = cpu.perCorePercent.filter((_, idx) => coreTypes[idx] === type);
      if (values.length > 0) {
        summaryRows.push([label, barCell(values.reduce((a, b) => a + b, 0) / values.length)]);
      }
    }
  }
  lines.push(
    ...renderDynamicAsciiTable(
      [
        { header: 'Cluster', align: 'left' },
        { header: 'Load', align: 'left' },
      ],
      summaryRows
    )
  );
  lines.push('');

  const isTable = ctx.config.cpuTooltipLayout === 'Table';
  if (coreTypes) {
    const pCores: CoreLoad[] = [];
    const eCores: CoreLoad[] = [];
    cpu.perCorePercent.forEach((pct, idx) => {
      if (coreTypes[idx] === 'P') {
        pCores.push({ label: `P${idx}`, pct });
      } else {
        eCores.push({ label: `E${idx}`, pct });
      }
    });
    if (isTable) {
      lines.push(...renderMonospaceTable('Performance Cores', 'Efficiency Cores', pCores, eCores));
    } else {
      if (pCores.length > 0) {
        lines.push('#### Performance Cores', ...renderCoreList(pCores));
      }
      if (eCores.length > 0) {
        lines.push('#### Efficiency Cores', ...renderCoreList(eCores));
      }
    }
  } else if (coreCount > 0) {
    const [left, right] = splitColumns(cpu.perCorePercent.map((pct, idx) => ({ label: `C${idx}`, pct })));
    if (isTable && right.length > 0) {
      lines.push(...renderMonospaceTable('Cluster 0', 'Cluster 1', left, right));
    } else {
      lines.push('*Per-Core Utilization:*', ...renderCoreList(cpu.perCorePercent.map((pct, idx) => ({ label: String(idx), pct }))));
    }
  }
  lines.push(...tooltipFooter(ctx.updatedAt));
  return { text, tooltip: lines.join('\n') };
}

/**
 * System load average (macOS) or CPU frequency (Linux), by the kind of the reading.
 *
 * @param info - Reading to render.
 * @param ctx - Configuration (load format, frequency unit) and time of the reading.
 * @param withTooltip - Build the tooltip too (otherwise `tooltip` is null).
 * @returns Status bar text and, when requested, tooltip Markdown.
 */
export function renderFreqOrLoad(info: FreqOrLoadInfo, ctx: RenderContext, withTooltip: boolean): Rendered {
  const config = ctx.config;
  if (info.kind === 'load') {
    const load = info.data;
    // No core count (the os.cpus() fallback can be empty): 0% rather than NaN.
    const pct = (v: number): number => (load.totalCores > 0 ? Math.min(100, Math.max(0, (v / load.totalCores) * 100)) : 0);
    const pct1 = pct(load.load1);
    const text = config.loadFormat === 'Percent' ? `$(dashboard) ${padNum(pct1.toFixed(1), 5)}% L` : `$(dashboard) ${padNum(load.load1.toFixed(2), 4)} L`;
    if (!withTooltip) {
      return { text, tooltip: null };
    }
    const columns: ColumnDef[] = [
      { header: 'Period', align: 'right' },
      { header: 'Load Capacity', align: 'left' },
      { header: 'Queue Depth', align: 'right' },
    ];
    const rows: string[][] = [
      ['1 min', barCell(pct1), `${load.load1.toFixed(2)} thr`],
      ['5 min', barCell(pct(load.load5)), `${load.load5.toFixed(2)} thr`],
      ['15 min', barCell(pct(load.load15)), `${load.load15.toFixed(2)} thr`],
    ];
    const tooltip = [
      '### System Load Average',
      `Normalized capacity across **${load.totalCores} logical cores**:`,
      '',
      ...renderDynamicAsciiTable(columns, rows),
      ...tooltipFooter(ctx.updatedAt),
    ].join('\n');
    return { text, tooltip };
  }

  const freq = info.data;
  const divisor = UNIT_DIVISORS[config.freqUnit];
  const text = `$(dashboard) ${padNum((freq.avgHz / divisor).toFixed(2), FREQ_TEXT_WIDTH[config.freqUnit])} ${config.freqUnit}`;
  if (!withTooltip) {
    return { text, tooltip: null };
  }
  const fmt = (hz: number): string => `${(hz / divisor).toFixed(2)} ${config.freqUnit}`;
  const lines = [
    '### CPU Clock Frequency',
    '',
    ...renderDynamicAsciiTable(
      [
        { header: 'Clock', align: 'left' },
        { header: 'Frequency', align: 'right' },
      ],
      [
        ['Average', fmt(freq.avgHz)],
        ['Peak', fmt(freq.maxHz)],
      ]
    ),
  ];
  if (freq.perCoreHz.length > 0) {
    const [left, right] = splitColumns(freq.perCoreHz.map((hz, i) => [`C${i}`, fmt(hz)]));
    const cols: ColumnDef[] = [
      { header: 'Core', align: 'left' },
      { header: 'Clock', align: 'right' },
    ];
    let rows = left;
    if (right.length > 0) {
      cols.push({ header: 'Core', align: 'left' }, { header: 'Clock', align: 'right' });
      rows = left.map((cells, i) => [...cells, ...(right[i] ?? ['', ''])]);
    }
    lines.push('', '*Per-Core Clock:*', ...renderDynamicAsciiTable(cols, rows));
  }
  lines.push(...tooltipFooter(ctx.updatedAt));
  return { text, tooltip: lines.join('\n') };
}

/**
 * Temperature: SoC die average/peak, NAND and battery cell on macOS; CPU package and component sensors on Linux.
 * A reading with `peakCelsius` is rendered as macOS, any other as Linux.
 *
 * @param temp - Reading to render.
 * @param ctx - Configuration and time of the reading (the time the sensors were read, not of the read).
 * @param withTooltip - Build the tooltip too (otherwise `tooltip` is null).
 * @returns Status bar text and, when requested, tooltip Markdown.
 */
export function renderTemp(temp: TemperatureInfo, ctx: RenderContext, withTooltip: boolean): Rendered {
  const text = `$(flame) ${padNum(temp.tempCelsius.toFixed(2), 5)} C`;
  if (!withTooltip) {
    return { text, tooltip: null };
  }
  const columns: ColumnDef[] = [
    { header: 'Component', align: 'left' },
    { header: 'Heat Saturation', align: 'left' },
    { header: 'Temp', align: 'right' },
    { header: 'Limit', align: 'right' },
  ];
  // Without a limit the bar is drawn against 100 °C and the Limit column shows a dash.
  const row = (label: string, celsius: number, limit: number | undefined): string[] => [
    label,
    barCell(Math.min(100, Math.max(0, (celsius / (limit ?? DEFAULT_TEMP_LIMIT_C)) * 100))),
    `${celsius.toFixed(1)} °C`,
    limit !== undefined ? `${Math.round(limit)} °C` : '—',
  ];
  const rows: string[][] = [];
  const aboveMax: string[] = [];
  const asleep: string[] = [];
  if (temp.peakCelsius !== undefined) {
    rows.push(row('SoC Die Peak', temp.peakCelsius, DARWIN_SOC_DIE_LIMIT_C), row('SoC Die Average', temp.tempCelsius, DARWIN_SOC_DIE_LIMIT_C));
    if (temp.nandCelsius !== undefined && temp.nandCelsius > 0) {
      rows.push(row('NAND Flash SSD', temp.nandCelsius, DARWIN_NAND_LIMIT_C));
    }
    if (temp.batteryCelsius !== undefined && temp.batteryCelsius > 0) {
      rows.push(row('Battery Cell', temp.batteryCelsius, DARWIN_BATTERY_CELL_LIMIT_C));
    }
  } else {
    rows.push(row('CPU Package', temp.tempCelsius, temp.critCelsius ?? DEFAULT_TEMP_LIMIT_C));
    for (const s of temp.sensors ?? []) {
      const limit = s.critCelsius ?? s.maxCelsius;
      const label = sanitizeExternal(s.label); // sysfs: not ours (table cell)
      const listed = sanitizeMarkdownText(s.label); // the same in the running text below the table
      if (s.celsius === null) {
        // Not read so as not to wake the device: no value rather than an old one shown as current.
        rows.push([label, '', 'asleep', limit !== undefined ? `${Math.round(limit)} °C` : '—']);
        asleep.push(listed);
        continue;
      }
      rows.push(row(label, s.celsius, limit));
      if (s.maxCelsius !== undefined && s.celsius >= s.maxCelsius) {
        aboveMax.push(`${listed} (max ${Math.round(s.maxCelsius)} °C)`);
      }
    }
  }
  const lines = ['### Temperature', '', ...renderDynamicAsciiTable(columns, rows)];
  if (aboveMax.length > 0) {
    lines.push('', `*Above the operating maximum: ${aboveMax.join(', ')}.*`);
  }
  if (asleep.length > 0) {
    const it = asleep.length === 1 ? 'it' : 'them';
    lines.push('', `*Asleep (runtime-suspended), not read so as not to wake ${it}: ${asleep.join(', ')}.*`);
  }
  const tooltip = [...lines, ...tooltipFooter(ctx.updatedAt)].join('\n');
  return { text, tooltip };
}

/**
 * Memory and swap, with memory pressure and RAM breakdown on macOS.
 *
 * @param mem - Reading to render.
 * @param ctx - Configuration (memory unit) and time of the reading.
 * @param withTooltip - Build the tooltip too (otherwise `tooltip` is null).
 * @returns Status bar text and, when requested, tooltip Markdown.
 */
export function renderMemory(mem: MemoryInfo, ctx: RenderContext, withTooltip: boolean): Rendered {
  const config = ctx.config;
  const divisor = UNIT_DIVISORS[config.memUnit];
  const used = padNum((mem.usedBytes / divisor).toFixed(2), 5);
  const total = padNum((mem.totalBytes / divisor).toFixed(2), 5);
  const text = `$(ellipsis) ${used}/${total} ${config.memUnit}`;
  if (!withTooltip) {
    return { text, tooltip: null };
  }
  const lines = ['### Memory Usage', ''];
  const statusCols: ColumnDef[] = [
    { header: 'Subsystem', align: 'left' },
    { header: 'Usage', align: 'left' },
    { header: 'Capacity / State', align: 'left' },
  ];
  const statusRows: string[][] = [
    ['Physical RAM', barCell(mem.usedPercent), `${formatBytes(mem.usedBytes)} / ${formatBytes(mem.totalBytes)}`],
    [
      mem.pressurePercent !== undefined ? 'Dynamic VM' : 'Swap Space',
      barCell(mem.swapUsedPercent),
      `${formatBytes(mem.swapUsedBytes)} / ${formatBytes(mem.swapTotalBytes)}`,
    ],
  ];
  if (mem.pressurePercent !== undefined) {
    const pressureLabel = mem.pressureLevel ?? (mem.pressurePercent < 60 ? 'Normal' : mem.pressurePercent < 80 ? 'Warning' : 'Critical');
    statusRows.push(['Pressure', barCell(mem.pressurePercent), pressureLabel]);
  }
  lines.push(...renderDynamicAsciiTable(statusCols, statusRows));

  if (mem.activeBytes !== undefined || mem.wiredBytes !== undefined || mem.compressedBytes !== undefined) {
    lines.push('', '*RAM Allocation Breakdown:*');
    const totalBytes = mem.totalBytes > 0 ? mem.totalBytes : 1;
    const allocCols: ColumnDef[] = [
      { header: 'Segment', align: 'left' },
      { header: 'Allocation', align: 'left' },
      { header: 'Size', align: 'right' },
    ];
    const allocRows: string[][] = [];
    for (const [label, bytes] of [
      ['Active', mem.activeBytes],
      ['Wired', mem.wiredBytes],
      ['Compressed', mem.compressedBytes],
      ['Inactive', mem.inactiveBytes],
    ] as const) {
      if (bytes !== undefined) {
        allocRows.push([label, barCell((bytes / totalBytes) * 100), formatBytes(bytes)]);
      }
    }
    lines.push(...renderDynamicAsciiTable(allocCols, allocRows));
  }
  lines.push(...tooltipFooter(ctx.updatedAt));
  return { text, tooltip: lines.join('\n') };
}

/**
 * Battery: charge, power state and time remaining; capacities and cycles when available.
 *
 * @param bat - Reading to render.
 * @param ctx - Time of the reading.
 * @param withTooltip - Build the tooltip too (otherwise `tooltip` is null).
 * @returns Status bar text and, when requested, tooltip Markdown.
 */
export function renderBattery(bat: BatteryInfo, ctx: RenderContext, withTooltip: boolean): Rendered {
  let icon = '$(plug)';
  if (bat.isCharging) {
    icon = '$(zap)';
  } else if (bat.status === 'Discharging') {
    icon = '🔋';
  }
  const text = `${icon} ${padNum(String(bat.percent), 3)}%`;
  if (!withTooltip) {
    return { text, tooltip: null };
  }
  const cols: ColumnDef[] = [
    { header: 'Metric', align: 'left' },
    { header: 'Level / State', align: 'left' },
    { header: 'Details / Capacity', align: 'left' },
  ];
  const rows: string[][] = [];
  const unit = bat.capacityUnit ?? 'mAh';
  const chargeDetail = bat.currentCapacity && bat.maxCapacity ? `${bat.currentCapacity} / ${bat.maxCapacity} ${unit}` : `${bat.percent.toFixed(1)}%`;
  rows.push(['Charge Level', barCell(bat.percent), chargeDetail]);

  if (bat.healthPercent !== undefined && bat.healthPercent > 0) {
    const healthCapacity = bat.nominalCapacity ?? bat.maxCapacity;
    const healthDetail = bat.designCapacity && healthCapacity ? `${healthCapacity} / ${bat.designCapacity} ${unit}` : `${bat.healthPercent.toFixed(1)}%`;
    // Nominal full-charge capacity vs design capacity. macOS "Maximum Capacity" uses an internal
    // calculation that is not exposed to apps, so the label says what this is.
    rows.push(['Nominal vs Design', barCell(bat.healthPercent), healthDetail]);
  }

  let timeStr: string;
  if (bat.timeRemainingMinutes !== undefined && bat.timeRemainingMinutes > 0) {
    timeStr = `${formatMinutes(bat.timeRemainingMinutes)} (${bat.isCharging ? 'until full' : 'remaining'})`;
  } else if (bat.timeRemainingMinutes === -1 && bat.status === 'Discharging') {
    timeStr = 'Estimating...';
  } else {
    timeStr = bat.status === 'Full' ? 'Fully charged' : 'AC Connected';
  }
  rows.push(['Power State', sanitizeExternal(bat.status), timeStr]); // sysfs / native: not ours

  if (bat.cycleCount !== undefined && bat.cycleCount >= 0) {
    rows.push(['Cycle Count', `${bat.cycleCount} cycles`, '']); // no platform reports a condition: none shown
  }
  const tooltip = ['### Battery Status & Health', '', ...renderDynamicAsciiTable(cols, rows), ...tooltipFooter(ctx.updatedAt)].join('\n');
  return { text, tooltip };
}

/**
 * Last path segment of a mount point, for compact multi-disk texts (sanitized: a path can come from a workspace).
 *
 * @param mountPath - Mount point path.
 */
function shortDiskName(mountPath: string): string {
  if (mountPath === '/' || mountPath === '') {
    return '/';
  }
  const clean = mountPath.endsWith('/') ? mountPath.slice(0, -1) : mountPath;
  const parts = clean.split(/[/\\]/).filter(Boolean);
  return sanitizeStatusText(parts[parts.length - 1] ?? mountPath);
}

/**
 * Disk space of one or more mount points.
 *
 * @param disks - Readings to render (non-empty: the caller hides the widget when there are none).
 * @param ctx - Configuration (disk format, multi-disk display) and time of the reading.
 * @param withTooltip - Build the tooltip too (otherwise `tooltip` is null).
 * @returns Status bar text and, when requested, tooltip Markdown.
 */
export function renderDisk(disks: DiskDriveInfo[], ctx: RenderContext, withTooltip: boolean): Rendered {
  const config = ctx.config;
  const metric = (d: DiskDriveInfo): string => {
    switch (config.diskFormat) {
      case 'PercentRemaining':
        return `${padNum(d.freePercent.toFixed(1), 5)}% free`;
      case 'PercentUsed':
        return `${padNum(d.usedPercent.toFixed(1), 5)}% used`;
      case 'Remaining':
        return `${formatBytes(d.freeBytes)} free`;
      case 'UsedOutOfTotal':
        return `${formatBytes(d.usedBytes)}/${formatBytes(d.totalBytes)}`;
    }
  };
  let display: string;
  const [only] = disks;
  if (only !== undefined && disks.length === 1) {
    display = metric(only);
  } else if (config.diskMultiDisplay === 'MostFull') {
    const worst = disks.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
    display = `${shortDiskName(worst.mountPath)}: ${metric(worst)}`;
  } else {
    display = disks.map((d) => `${shortDiskName(d.mountPath)}: ${metric(d)}`).join(' | ');
  }
  const text = `$(database) ${display}`;
  if (!withTooltip) {
    return { text, tooltip: null };
  }
  const cols: ColumnDef[] = [
    { header: 'Mount', align: 'left', minWidth: 5, maxWidth: 28, truncatePath: true },
    { header: 'Used Space', align: 'left' },
    { header: 'Available Space', align: 'left' },
  ];
  const rows = disks.map((d) => [sanitizeExternal(d.mountPath), barCell(d.usedPercent), `${formatBytes(d.freeBytes)} of ${formatBytes(d.totalBytes)}`]);
  const tooltip = ['### Storage Utilization', '', ...renderDynamicAsciiTable(cols, rows), ...tooltipFooter(ctx.updatedAt)].join('\n');
  return { text, tooltip };
}
