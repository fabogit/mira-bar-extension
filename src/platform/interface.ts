import type { BatteryInfo, ComponentSensorsMode, CpuUsageInfo, FreqOrLoadInfo, MemoryInfo, TemperatureInfo } from '../types.js';

/**
 * Where providers report problems that do not stop them (e.g. the native addon failing to load): the
 * MiraBar output channel in the extension (a vscode.LogOutputChannel fits), the console in tests.
 */
export interface PlatformLogger {
  warn(message: string): void;
}

/**
 * Universal contract for operating-system-specific telemetry providers.
 *
 * Every sample method returns `null` when its source is unavailable, so the monitor hides that widget.
 */
export interface TelemetryPlatformProvider {
  /**
   * Which provider this is, and so what its readings mean: 'darwin' reports the system load in
   * sampleFreqOrLoad(), 'linux' the CPU frequency. Use it, not process.platform, for anything that
   * depends on the readings (labels, options).
   */
  readonly platformName: 'darwin' | 'linux';

  /**
   * Samples active CPU utilization percentages across overall processor and logical cores.
   *
   * @returns Overall and per-core usage, or `null` if the source cannot be read.
   */
  sampleCpu(): CpuUsageInfo | null;

  /**
   * Samples either dynamic CPU clock frequency (Linux) or system load average (Darwin Apple Silicon).
   *
   * @returns A `freq` reading on Linux, a `load` reading on macOS, or `null` if the source is unavailable.
   */
  sampleFreqOrLoad(): FreqOrLoadInfo | null;

  /**
   * Samples CPU / SoC die temperature in degrees Celsius.
   *
   * @param maxAgeMs - Maximum age, in milliseconds, of a reading that is returned as it is: an older one
   *   is read again (Linux, CPU sensor) or replaced by a new background pass whose result a later call
   *   returns (macOS, and the Linux component sensors). With 0, Linux always reads again and macOS requests
   *   a pass without waiting. The monitor passes half the temperature interval, so a reading requested
   *   ahead of the read (requestTempRefresh) is accepted.
   * @returns The reading (with its age in `ageMs` when it was not taken by this call), or `null` if no sensor is available.
   */
  sampleTemp(maxAgeMs: number): TemperatureInfo | null;

  /**
   * Optional: starts a background temperature reading without waiting for it, so that the next
   * sampleTemp() returns a fresh value (macOS, where a sensor pass takes ~16-19 ms of wall time; Linux,
   * where the SSD, RAM and Wi-Fi sensors take up to ~40 ms and are read asynchronously).
   */
  requestTempRefresh?(): void;

  /**
   * Optional: which component temperature sensors to read (mirabar.temperature.componentSensors).
   * Linux only; on macOS the NAND and battery readings come with the SoC sensor pass and the setting
   * has no effect.
   *
   * @param mode - 'awake' skips runtime-suspended devices, 'always' reads every sensor, 'off' reads none.
   */
  setComponentSensors?(mode: ComponentSensorsMode): void;

  /**
   * Samples system physical memory (RAM) and swap metrics.
   *
   * @returns Memory and swap usage in bytes and percentages, or `null` if the source cannot be read.
   */
  sampleMemory(): MemoryInfo | null;

  /**
   * Samples battery charge status and remaining percentage.
   *
   * @returns Charge, status and capacity data, or `null` if there is no battery or it cannot be read.
   */
  sampleBattery(): BatteryInfo | null;

  /**
   * Returns whether battery hardware exists and is available for polling.
   *
   * @returns `true` if a battery is present (the monitor hides the section otherwise).
   */
  isBatteryAvailable(): boolean;

  /**
   * Optional: starts a battery read off the thread without waiting for it, so that the next
   * sampleBattery() is served from the driver's cache (Linux ACPI batteries, whose driver queries the
   * embedded controller once its 1 s cache has expired).
   */
  requestBatteryRefresh?(): void;

  /**
   * Optional: releases what the provider keeps open between reads (Linux: the sysfs files read at
   * every sample). Called when the monitor is disposed.
   */
  dispose?(): void;

  /**
   * Optional platform-specific architecture topology description (e.g. 'Apple M4 (4P + 6E)').
   *
   * @returns The description, shown in the CPU tooltip.
   */
  getTopologyDescription?(): string;
}
