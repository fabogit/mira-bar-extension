// Option lists of the enum settings, defined once: the types below, the validation on read (config.ts),
// the panel whitelist (settings/schema.ts) and the panel controls (settings/panel_html.ts) derive from them.

/** Supported CPU frequency units for display (mirabar.freq.unit). */
export const FREQ_UNITS = ['GHz', 'MHz', 'KHz', 'Hz'] as const;
export type FreqUnit = (typeof FREQ_UNITS)[number];

/** Supported memory units for display (mirabar.mem.unit). */
export const MEM_UNITS = ['GB', 'MB', 'KB', 'B'] as const;
export type MemUnit = (typeof MEM_UNITS)[number];

/** Supported formatting styles for disk space reporting (mirabar.disk.format). */
export const DISK_SPACE_FORMATS = ['PercentRemaining', 'PercentUsed', 'Remaining', 'UsedOutOfTotal'] as const;
export type DiskSpaceFormat = (typeof DISK_SPACE_FORMATS)[number];

/** Multi-disk status bar display (mirabar.disk.multiDisplay): every disk, or only the most full one. */
export const DISK_MULTI_DISPLAYS = ['All', 'MostFull'] as const;
export type DiskMultiDisplay = (typeof DISK_MULTI_DISPLAYS)[number];
/** Display names of the multi-disk modes (gear tooltip, settings panel). */
export const DISK_MULTI_DISPLAY_NAMES: Readonly<Record<DiskMultiDisplay, string>> = { All: 'All', MostFull: 'Most full' };

/**
 * Which component temperature sensors (SSD, RAM, Wi-Fi, battery) are read on Linux
 * (mirabar.temperature.componentSensors): 'awake' skips a device that is runtime-suspended,
 * 'always' reads every sensor at each pass, 'off' reads none (CPU only).
 */
export const COMPONENT_SENSORS_MODES = ['awake', 'always', 'off'] as const;
export type ComponentSensorsMode = (typeof COMPONENT_SENSORS_MODES)[number];

/** Status bar side (mirabar.alignment). */
export const ALIGNMENTS = ['Left', 'Right'] as const;
export type Alignment = (typeof ALIGNMENTS)[number];

/** Tooltip mode (mirabar.tooltip.mode): 'Static' (own interval or on click) or 'Live' (with every read). */
export const TOOLTIP_MODES = ['Static', 'Live'] as const;
export type TooltipMode = (typeof TOOLTIP_MODES)[number];

/** CPU per-core tooltip layout (mirabar.tooltip.cpuLayout). */
export const CPU_LAYOUTS = ['Table', 'List'] as const;
export type CpuLayout = (typeof CPU_LAYOUTS)[number];

/** System load format on macOS (mirabar.loadFormat). */
export const LOAD_FORMATS = ['Percent', 'Value'] as const;
export type LoadFormat = (typeof LOAD_FORMATS)[number];

/**
 * Represents CPU usage percentage statistics across the entire processor and individual cores.
 */
export interface CpuUsageInfo {
  /**
   * Aggregate CPU load across all active cores, ranging from 0.0 to 100.0.
   */
  overallPercent: number;

  /**
   * Per-core utilization percentages indexed by logical core ID (e.g. core 0 at index 0).
   */
  perCorePercent: number[];

  /**
   * Optional classification for each core (e.g. 'P' for Performance or 'E' for Efficiency).
   */
  coreTypes?: ('P' | 'E')[] | undefined;
}

/**
 * Represents CPU clock frequency measurements in Hertz.
 */
export interface CpuFreqInfo {
  /**
   * Mean frequency across all active online cores in Hz.
   */
  avgHz: number;

  /**
   * Highest clock frequency recorded among active cores in Hz.
   */
  maxHz: number;

  /**
   * Individual frequency measurements for each core indexed by logical core ID.
   */
  perCoreHz: number[];
}

/**
 * Represents system load average statistics (1m, 5m, 15m) and the core count that normalizes them.
 */
export interface CpuLoadInfo {
  /** 1-minute exponential system load average. */
  load1: number;
  /** 5-minute exponential system load average. */
  load5: number;
  /** 15-minute exponential system load average. */
  load15: number;
  /** Total number of logical cores. */
  totalCores: number;
}

/**
 * Unified representation for either CPU dynamic frequency or system load average.
 */
export type FreqOrLoadInfo = { kind: 'freq'; data: CpuFreqInfo } | { kind: 'load'; data: CpuLoadInfo };

/**
 * Temperature of a component other than the CPU, with the limits its driver reports.
 */
export interface TempSensorReading {
  /**
   * Row label in the tooltip (e.g. 'NVMe SSD', 'RAM DIMM 1', 'Wi-Fi', 'Battery Cell'); a kind with
   * several sensors gets a device id or number after its name.
   */
  label: string;

  /**
   * Temperature in °C, or `null` when the device was asleep (runtime-suspended) and not read, so as not
   * to wake it (mirabar.temperature.componentSensors 'awake').
   */
  celsius: number | null;

  /** Upper operating threshold in °C (hwmon `temp*_max`), if exposed. */
  maxCelsius?: number | undefined;

  /** Critical threshold in °C (hwmon `temp*_crit`), if exposed. */
  critCelsius?: number | undefined;
}

/**
 * A temperature reading: the CPU's, with the sensor that gave it, plus what the platform adds (NAND, battery, component sensors).
 */
export interface TemperatureInfo {
  /**
   * Temperature reading in degrees Celsius (°C) (die average on multi-sensor SoC).
   */
  tempCelsius: number;

  /**
   * Linux: kernel driver or subsystem of the CPU sensor that discovery picked (e.g. 'k10temp', 'coretemp',
   * 'acpi'). Not rendered: it identifies the sensor in the smoke and integration output and in tests.
   */
  sensorName?: string | undefined;

  /** Linux: label of that sensor (e.g. 'Tctl', 'Package id 0'). Not rendered, as `sensorName`. */
  sensorLabel?: string | undefined;

  /** Peak die temperature recorded across all die thermal sensors in °C. */
  peakCelsius?: number | undefined;

  /** Temperature of the NAND flash storage controller in °C (if available). */
  nandCelsius?: number | undefined;

  /** Temperature of the battery cell in °C (if available). */
  batteryCelsius?: number | undefined;

  /** Critical trip point of the CPU sensor in °C, when the kernel exposes one (Linux `temp*_crit`). */
  critCelsius?: number | undefined;

  /** Other components with their own sensor (Linux hwmon and power_supply: SSD, RAM, Wi-Fi, battery). */
  sensors?: TempSensorReading[] | undefined;

  /** Sequence number of the sensor reading: it changes exactly when a new reading is taken. */
  sampleSeq?: number | undefined;

  /** Age of the reading in milliseconds when it was returned (readings may be cached). */
  ageMs?: number | undefined;
}

/**
 * Represents system physical memory (RAM) and swap space metrics in bytes.
 */
export interface MemoryInfo {
  /**
   * Total physical RAM installed in bytes.
   */
  totalBytes: number;

  /**
   * Estimated memory available for starting new applications without swapping, in bytes.
   */
  availableBytes: number;

  /**
   * Memory actively used by applications and kernel allocations in bytes.
   */
  usedBytes: number;

  /**
   * Memory utilization percentage relative to totalBytes, ranging from 0.0 to 100.0.
   */
  usedPercent: number;

  /**
   * Total swap partition/file capacity in bytes.
   */
  swapTotalBytes: number;

  /**
   * Unused swap space in bytes.
   */
  swapFreeBytes: number;

  /**
   * Actively consumed swap space in bytes.
   */
  swapUsedBytes: number;

  /**
   * Swap utilization percentage relative to swapTotalBytes, ranging from 0.0 to 100.0.
   */
  swapUsedPercent: number;

  /**
   * Memory occupied by active application processes (optional, platform-specific).
   */
  activeBytes?: number | undefined;

  /**
   * Wired memory that cannot be paged out to disk (e.g. kernel, drivers; optional).
   */
  wiredBytes?: number | undefined;

  /**
   * Memory compressed by the kernel virtual memory compressor (optional).
   */
  compressedBytes?: number | undefined;

  /**
   * Inactive/cached memory reclaimable by the system (optional).
   */
  inactiveBytes?: number | undefined;

  /**
   * Memory pressure in percent (0..100; Darwin: 100 - kern.memorystatus_level; optional).
   */
  pressurePercent?: number | undefined;

  /**
   * Kernel memory pressure state (optional; Darwin: kern.memorystatus_vm_pressure_level).
   */
  pressureLevel?: 'Normal' | 'Warning' | 'Critical' | undefined;
}

/**
 * Represents storage capacity and utilization metrics for a mounted filesystem.
 */
export interface DiskDriveInfo {
  /**
   * Filesystem mount point path (e.g. '/', '/home').
   */
  mountPath: string;

  /**
   * Total storage capacity in bytes.
   */
  totalBytes: number;

  /**
   * Storage space available to unprivileged processes in bytes.
   */
  freeBytes: number;

  /**
   * Storage space currently occupied in bytes.
   */
  usedBytes: number;

  /**
   * Percentage of storage space used, ranging from 0.0 to 100.0.
   */
  usedPercent: number;

  /**
   * Percentage of storage space free, ranging from 0.0 to 100.0.
   */
  freePercent: number;
}

/**
 * Represents battery charge state and status information.
 */
export interface BatteryInfo {
  /**
   * Remaining charge level expressed as an integer percentage from 0 to 100.
   */
  percent: number;

  /**
   * Power supply state reported by kernel (e.g. 'Charging', 'Discharging', 'Full').
   */
  status: string;

  /**
   * Estimated minutes until empty (when discharging) or full (when charging). -1 if calculating.
   */
  timeRemainingMinutes?: number | undefined;

  /**
   * Whether the battery is currently drawing charging current.
   */
  isCharging?: boolean | undefined;

  /**
   * Current residual capacity in mAh or mWh.
   */
  currentCapacity?: number | undefined;

  /**
   * Maximum full charge capacity in mAh or mWh.
   */
  maxCapacity?: number | undefined;

  /**
   * Nominal full charge capacity in mAh or mWh (optional; Darwin NominalChargeCapacity).
   */
  nominalCapacity?: number | undefined;

  /**
   * Factory nominal design capacity in mAh or mWh.
   */
  designCapacity?: number | undefined;

  /**
   * Battery health percentage: min(100, ((nominalCapacity ?? maxCapacity) / designCapacity) * 100).
   */
  healthPercent?: number | undefined;

  /**
   * Number of completed full charge/discharge cycles.
   */
  cycleCount?: number | undefined;

  /**
   * Capacity measurement unit ('mAh' or 'mWh').
   */
  capacityUnit?: 'mAh' | 'mWh' | undefined;
}
