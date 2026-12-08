import type { BatteryInfo, ComponentSensorsMode, CpuUsageInfo, FreqOrLoadInfo, MemoryInfo, TemperatureInfo } from '../../types.js';
import type { TelemetryPlatformProvider } from '../interface.js';
import { BatteryProvider } from './battery.js';
import { ComponentTempProvider } from './components.js';
import { CpuProvider } from './cpu.js';
import { CpuFreqProvider } from './cpufreq.js';
import { CpuTempProvider } from './cputemp.js';
import { MemoryProvider } from './memory.js';
import { monotonicNow } from '../../clock.js';

/** Component readings older than this many temperature intervals are not shown (stuck device). */
const COMPONENT_STALE_INTERVALS = 3;
/** Floor, in ms, of the age beyond which component readings are not shown (see COMPONENT_STALE_INTERVALS). */
const COMPONENT_STALE_MIN_MS = 5000;

/** Where the Linux provider reads from (tests pass mocked trees and a driven clock). */
export interface LinuxProviderOptions {
  /** Root of the sysfs tree (default `/sys`). */
  sysRoot?: string;
  /** Root of the procfs tree (default `/proc`). */
  procRoot?: string;
  /** Monotonic clock in ms (default `performance.now()`, src/clock.ts): caches and rescans. */
  now?: () => number;
}

/**
 * Linux platform telemetry implementation reading from /proc and /sys pseudo-filesystems.
 */
export class LinuxTelemetryProvider implements TelemetryPlatformProvider {
  public readonly platformName = 'linux' as const;

  private readonly now: () => number;
  /** CPU usage from /proc/stat. */
  private readonly cpu: CpuProvider;
  /** CPU frequency from cpufreq. */
  private readonly freq: CpuFreqProvider;
  /** CPU package temperature (synchronous). */
  private readonly temp: CpuTempProvider;
  /** SSD, RAM, Wi-Fi and battery temperatures (asynchronous). */
  private readonly components: ComponentTempProvider;
  /** RAM and swap from /proc/meminfo. */
  private readonly mem: MemoryProvider;
  /** Battery from power_supply. */
  private readonly batt: BatteryProvider;

  /**
   * @param options - Roots of the sysfs and procfs trees and the monotonic clock (all default to the real ones).
   */
  constructor({ sysRoot = '/sys', procRoot = '/proc', now = monotonicNow }: LinuxProviderOptions = {}) {
    this.now = now;
    this.cpu = new CpuProvider(procRoot);
    this.freq = new CpuFreqProvider(sysRoot, now);
    this.temp = new CpuTempProvider(sysRoot, now);
    this.components = new ComponentTempProvider(sysRoot, now);
    this.mem = new MemoryProvider(procRoot);
    this.batt = new BatteryProvider(sysRoot, now);
  }

  /**
   * Samples active CPU utilization across overall system and individual logical cores from /proc/stat.
   *
   * @returns Comprehensive CPU usage percentages, or `null` if /proc/stat is unreadable.
   */
  public sampleCpu(): CpuUsageInfo | null {
    return this.cpu.sample();
  }

  /**
   * Samples dynamic CPU clock frequency scaling from /sys/devices/system/cpu/cpu* endpoints.
   *
   * @returns FreqOrLoadInfo with kind 'freq', or `null` if cpufreq nodes are unavailable.
   */
  public sampleFreqOrLoad(): FreqOrLoadInfo | null {
    const freq = this.freq.sample();
    if (!freq) {
      return null;
    }
    return { kind: 'freq', data: freq };
  }

  /**
   * Starts an asynchronous pass over the component sensors (SSD, RAM, Wi-Fi, battery) without waiting
   * for it (no pass runs with mirabar.temperature.componentSensors 'off' or while one is in progress).
   * The monitor calls it shortly before a temperature read, so that read shows fresh values.
   */
  public requestTempRefresh(): void {
    void this.components.refresh();
  }

  /**
   * Applies mirabar.temperature.componentSensors: 'awake' skips runtime-suspended devices, 'always'
   * reads every sensor, 'off' reads none (the CPU sensor only). Takes effect at the next pass.
   *
   * @param mode - New value of mirabar.temperature.componentSensors.
   */
  public setComponentSensors(mode: ComponentSensorsMode): void {
    this.components.setMode(mode);
  }

  /**
   * Samples CPU package temperature in degrees Celsius from /sys/class/hwmon/ or thermal zones, with
   * the latest component readings (read asynchronously by requestTempRefresh) in `sensors`.
   * CPU readings younger than `maxAgeMs` are served from cache (the monitor passes half the temperature
   * status bar interval, mirabar.statusBarMs.temp), with their age in `ageMs`.
   *
   * @param maxAgeMs - Maximum age of a cached reading (0: always read).
   * @returns The temperature reading and driver name, or `null` if no hwmon sensors exist.
   */
  public sampleTemp(maxAgeMs: number): TemperatureInfo | null {
    const now = this.now();
    const result = this.temp.cached(maxAgeMs, now);
    if (!result) {
      return null;
    }
    const components = this.components.latest();
    if (!this.components.busy && (!components || now - components.at > maxAgeMs)) {
      void this.components.refresh(); // not requested ahead (first read, click, short interval): next read
    }
    const staleMs = Math.max(COMPONENT_STALE_MIN_MS, COMPONENT_STALE_INTERVALS * 2 * maxAgeMs);
    if (components && components.sensors.length > 0 && now - components.at <= staleMs) {
      result.sensors = components.sensors;
    }
    return result;
  }

  /**
   * Samples RAM and swap utilization statistics from /proc/meminfo.
   *
   * @returns MemoryInfo containing total, available, and used memory in bytes and percentages.
   */
  public sampleMemory(): MemoryInfo | null {
    return this.mem.sample();
  }

  /**
   * Samples battery state, capacity, and cycles from /sys/class/power_supply/BAT*.
   *
   * @returns BatteryInfo telemetry object, or `null` if host has no battery hardware.
   */
  public sampleBattery(): BatteryInfo | null {
    return this.batt.sample();
  }

  /**
   * Checks whether at least one power supply battery node exists on this system.
   *
   * @returns `true` if laptop battery exists, `false` on desktop workstations and servers.
   */
  public isBatteryAvailable(): boolean {
    return this.batt.isAvailable;
  }

  /**
   * Refreshes the battery driver's cache off the thread before the next sampleBattery() (issue #40).
   * The monitor calls it shortly before a battery read, from a 1 s interval up.
   */
  public requestBatteryRefresh(): void {
    this.batt.requestRefresh();
  }

  /** Closes the sysfs files kept open between reads (cpufreq, CPU sensor, battery). */
  public dispose(): void {
    this.freq.dispose();
    this.temp.dispose();
    this.batt.dispose();
  }
}
