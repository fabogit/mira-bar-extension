import * as path from 'node:path';
import type { BatteryInfo } from '../../types.js';
import { attribute, classLinks, closeDropped, exists, isSystemBattery, listDir, realpath, SysfsAttribute } from './sysfs.js';
import { monotonicNow, NEVER } from '../../clock.js';

/**
 * Internal descriptor of a battery's sysfs attributes (those found at discovery).
 */
interface BatteryFiles {
  /** Canonical path of the battery (`/sys/devices/.../power_supply/BAT0`): its identity across scans. */
  readonly dir: string;
  /** Charge level in percent (`capacity`). */
  readonly percent: SysfsAttribute;
  /** String charging state (`status`), if present. */
  readonly status?: SysfsAttribute;
  /** Charge now, in `capacityUnit`: `energy_now` or `charge_now` (if present, for the weighted level). */
  readonly currentCapacity?: SysfsAttribute;
  /** Charge when full, in `capacityUnit`: `energy_full` or `charge_full` (if present, for the weighted level). */
  readonly maxCapacity?: SysfsAttribute;
  /** Design charge when full, in `capacityUnit`: `energy_full_design` or `charge_full_design`. */
  readonly designCapacity?: SysfsAttribute;
  /** cycle_count, if present. */
  readonly cycleCount?: SysfsAttribute;
  /** Unit indicator ('mAh' for charge_*, 'mWh' for energy_*). */
  readonly capacityUnit?: 'mAh' | 'mWh';
  /** power_now (µW, with energy_*) or current_now (µA, with charge_*), matching `capacityUnit`. */
  readonly rate?: SysfsAttribute;
  /** time_to_empty_now (seconds), if the driver estimates it. */
  readonly timeToEmpty?: SysfsAttribute;
  /** time_to_full_now (seconds), if the driver estimates it. */
  readonly timeToFull?: SysfsAttribute;
}

/**
 * Interval between battery scans: a battery inserted, a second one added, one removed, or the driver
 * loaded after activation (#64).
 */
const REDISCOVERY_INTERVAL_MS = 60_000;

/** Estimates above this are discarded: the rate is too low to mean anything (e.g. right after unplugging). */
const MAX_ESTIMATE_MINUTES = 48 * 60;

/**
 * Combined state of several batteries: the highest ranked one wins (one charging battery means the
 * system is charging; one discharging battery means it runs on battery). Other states rank 0.
 */
const STATUS_RANK: Record<string, number> = {
  Charging: 4,
  Discharging: 3,
  'Not charging': 2,
  Full: 1,
};

/**
 * Validates an estimate in minutes.
 *
 * @param minutes - Estimate as computed or reported by the driver.
 * @returns Whole minutes (at least 1), or `null` if not positive or above `MAX_ESTIMATE_MINUTES`.
 */
function plausibleMinutes(minutes: number): number | null {
  if (!(minutes > 0) || minutes > MAX_ESTIMATE_MINUTES) {
    return null;
  }
  return Math.max(1, Math.round(minutes));
}

/**
 * Linux power supply and battery status provider.
 *
 * Scans `/sys/class/power_supply` for system batteries (e.g. `BAT0`, `BAT1`): `type` Battery and
 * not a peripheral's battery (`scope` Device), the rule of the battery temperature sensor too.
 *
 * Performance optimization:
 * - On desktop workstations and servers without battery hardware there is nothing to poll: the only
 *   cost is a rescan at most once a minute (a directory listing and each entry's link), which picks
 *   up a battery inserted or a driver loaded after activation.
 * - On laptops with multiple batteries, it calculates weighted capacity using
 *   energy or charge nodes to prevent asymmetric battery calculation errors.
 * - Which files exist is decided at discovery; samples only read them. Discovery runs again once a
 *   minute (#64), in full only when the power_supply entries or their links changed (a readdir and a
 *   readlink per entry otherwise): with the same batteries, identified by their canonical path, their
 *   open files are kept; when the set changes, the list is rebuilt and the files of the batteries gone
 *   are closed.
 *
 * Time remaining, in order: the driver's `time_to_empty_now` / `time_to_full_now` (single battery),
 * else remaining energy over `power_now` or remaining charge over `current_now` (summed over batteries).
 */
export class BatteryProvider {
  /** System batteries found by the last discovery, with their open attributes. */
  private batteries: readonly BatteryFiles[] = [];
  /** Monotonic time of the last discovery, as set by the scan in the constructor (rescans are due after REDISCOVERY_INTERVAL_MS). */
  private lastDiscoveryAt = NEVER; // set by the scan in the constructor
  /** {@link classLinks} of power_supply at the last complete scan, or `null`: the next rescan runs in full. */
  private lastLinks: string | null = null;

  /**
   * Initializes the provider and checks for power supply hardware.
   *
   * @param sysRoot - Root of the sysfs tree (tests pass a mocked tree).
   * @param now - Monotonic clock in ms (src/clock.ts).
   */
  constructor(
    private readonly sysRoot = '/sys',
    private readonly now: () => number = monotonicNow
  ) {
    this.discoverBatteries();
  }

  /**
   * Indicates whether at least one battery device is present on this host. Checking rescans at most
   * once a minute (the monitor checks before each battery read).
   *
   * @returns `true` if the last discovery found a system battery.
   */
  public get isAvailable(): boolean {
    if (this.now() - this.lastDiscoveryAt >= REDISCOVERY_INTERVAL_MS) {
      this.discoverBatteries();
    }
    return this.batteries.length > 0;
  }

  /**
   * Discovers battery nodes under `/sys/class/power_supply/`. The same set of batteries as before keeps
   * the current list and its open files; another set gets a new list, which keeps the attributes of
   * the batteries still present (same file, same descriptor) and closes those of the batteries gone.
   * A scan that caught an entry half created is not trusted: the next one runs in full.
   */
  private discoverBatteries(): void {
    this.lastDiscoveryAt = this.now();
    const basePath = path.join(this.sysRoot, 'class', 'power_supply');
    // Same entries linking to the same devices as at the last complete scan: nothing to do. The rescan
    // runs on the extension host thread once a minute, and resolving each entry's canonical path and
    // reading its `type` cost ~0.3 ms there (bench:linux, 6 entries), against a few µs for the links.
    const links = classLinks(basePath);
    if (links === this.lastLinks) {
      return;
    }
    // Incomplete when an entry is caught between its link and its attributes (the kernel creates the
    // class link first): then compared again at the next rescan, not trusted.
    let complete = true;
    const dirs: string[] = [];
    for (const entry of listDir(basePath)) {
      const batDir = realpath(path.join(basePath, entry));
      if (batDir === null || !exists(path.join(batDir, 'type'))) {
        complete = false; // gone since the listing, or its attributes not created yet
        continue;
      }
      if (!isSystemBattery(batDir)) {
        continue;
      }
      // A battery without `capacity` is not read (checked with a stat, as by attribute()).
      if (exists(path.join(batDir, 'capacity'))) {
        dirs.push(batDir);
      } else {
        complete = false;
      }
    }
    this.lastLinks = complete ? links : null;
    if (dirs.join('\0') === this.batteries.map((bat) => bat.dir).join('\0')) {
      return; // same batteries, in the same order
    }

    const previous = this.batteries.flatMap(attributesOf);
    const reuse = new Map(previous.map((attr) => [attr.file, attr]));
    const found: BatteryFiles[] = [];
    for (const batDir of dirs) {
      const percent = attribute(batDir, 'capacity', reuse);
      if (!percent) {
        continue; // removed since the stat above
      }
      // An absent file leaves its property out (exactOptionalPropertyTypes): `attr && { key: attr }`.
      const status = attribute(batDir, 'status', reuse);
      const cycleCount = attribute(batDir, 'cycle_count', reuse);
      const timeToEmpty = attribute(batDir, 'time_to_empty_now', reuse);
      const timeToFull = attribute(batDir, 'time_to_full_now', reuse);
      found.push({
        dir: batDir,
        percent,
        ...(status && { status }),
        ...(capacityFiles(batDir, 'energy', 'power_now', 'mWh', reuse) ?? capacityFiles(batDir, 'charge', 'current_now', 'mAh', reuse)),
        ...(cycleCount && { cycleCount }),
        ...(timeToEmpty && { timeToEmpty }),
        ...(timeToFull && { timeToFull }),
      });
    }

    this.batteries = found;
    closeDropped(previous, found.flatMap(attributesOf));
  }

  /**
   * Makes the battery driver refresh its cached state off the extension host thread, ahead of the next
   * sample (the monitor calls it shortly before the read): one read of `capacity` per battery on the
   * libuv pool, which pays the ACPI embedded controller query there (issue #40).
   */
  public requestRefresh(): void {
    for (const bat of this.batteries) {
      bat.percent.refreshAsync();
    }
  }

  /** Closes the open battery files. */
  public dispose(): void {
    for (const attr of this.batteries.flatMap(attributesOf)) {
      attr.close();
    }
    this.batteries = [];
    this.lastLinks = null; // a later read discovers again in full
  }

  /**
   * Reads battery capacity percentage, charging status, time remaining, capacities and cycles, summed or
   * combined over the batteries (the percentage is weighted by capacity when the capacity files exist).
   *
   * @returns Aggregated battery state, or `null` if no battery exists or reading fails.
   */
  public sample(): BatteryInfo | null {
    if (!this.isAvailable) {
      return null;
    }

    let totalCurrent = 0;
    let totalMax = 0;
    let totalDesign = 0;
    let hasCapacityData = false;
    let hasDesignData = false;
    let detectedUnit: 'mAh' | 'mWh' = 'mAh';
    let totalCycles = 0;
    let hasCycleData = false;

    let fallbackPercentSum = 0;
    let fallbackCount = 0;
    let combinedStatus = '';

    // An unreadable attribute (NaN, null: battery removed, ENODATA) is skipped; the others still count.
    for (const bat of this.batteries) {
      if (bat.capacityUnit) {
        detectedUnit = bat.capacityUnit;
      }
      if (bat.currentCapacity && bat.maxCapacity) {
        const now = bat.currentCapacity.readInt();
        const full = bat.maxCapacity.readInt();
        if (!Number.isNaN(now) && !Number.isNaN(full) && full > 0) {
          totalCurrent += now;
          totalMax += full;
          hasCapacityData = true;
        }
      }
      if (bat.designCapacity) {
        const design = bat.designCapacity.readInt();
        if (!Number.isNaN(design) && design > 0) {
          totalDesign += design;
          hasDesignData = true;
        }
      }
      if (bat.cycleCount) {
        const cycles = bat.cycleCount.readInt();
        if (!Number.isNaN(cycles) && cycles >= 0) {
          totalCycles += cycles;
          hasCycleData = true;
        }
      }

      const cap = bat.percent.readInt();
      if (!Number.isNaN(cap)) {
        fallbackPercentSum += cap;
        fallbackCount++;
      }

      const rawStatus = bat.status?.readText() ?? null;
      if (rawStatus !== null && (combinedStatus === '' || (STATUS_RANK[rawStatus] ?? 0) > (STATUS_RANK[combinedStatus] ?? 0))) {
        combinedStatus = rawStatus;
      }
    }

    let percent = 0;
    if (hasCapacityData && totalMax > 0) {
      percent = Math.min(100, Math.max(0, Math.round((totalCurrent / totalMax) * 100)));
    } else if (fallbackCount > 0) {
      percent = Math.min(100, Math.max(0, Math.round(fallbackPercentSum / fallbackCount)));
    } else {
      return null;
    }

    if (combinedStatus === '') {
      combinedStatus = 'Unknown';
    }
    const isCharging = combinedStatus === 'Charging';
    const result: BatteryInfo = {
      percent,
      status: combinedStatus,
      isCharging,
    };

    // Full, Not charging, Unknown: no time. Discharging without an estimate: -1 (as macOS, "Estimating...").
    if (isCharging || combinedStatus === 'Discharging') {
      const minutes = this.timeRemaining(isCharging, hasCapacityData, totalCurrent, totalMax);
      if (minutes !== null) {
        result.timeRemainingMinutes = minutes;
      } else if (!isCharging) {
        result.timeRemainingMinutes = -1;
      }
    }

    if (hasCapacityData && totalMax > 0) {
      // Sysfs values are in µAh or µWh, convert to mAh or mWh
      result.currentCapacity = Math.round(totalCurrent / 1000);
      result.maxCapacity = Math.round(totalMax / 1000);
      result.capacityUnit = detectedUnit;

      if (hasDesignData && totalDesign > 0) {
        result.designCapacity = Math.round(totalDesign / 1000);
        result.healthPercent = Math.min(100, Math.max(0, (totalMax / totalDesign) * 100));
      }
    }

    if (hasCycleData) {
      result.cycleCount = totalCycles;
    }

    return result;
  }

  /**
   * Estimates minutes until empty (discharging) or full (charging).
   *
   * The driver's own estimate is used with a single battery only: with several, per-battery times
   * cannot be combined (they may discharge one after the other or together).
   *
   * @param charging - Direction of the estimate.
   * @param hasCapacityData - Whether `currentCapacity` and `maxCapacity` were read (µWh or µAh, summed).
   * @param currentCapacity - Charge now, summed over the batteries (µWh or µAh).
   * @param maxCapacity - Charge when full, summed over the batteries (µWh or µAh).
   * @returns Whole minutes, or `null` without a usable source (no rate, rate 0, implausible result).
   */
  private timeRemaining(charging: boolean, hasCapacityData: boolean, currentCapacity: number, maxCapacity: number): number | null {
    const single = this.batteries.length === 1 ? this.batteries[0] : undefined;
    const time = charging ? single?.timeToFull : single?.timeToEmpty;
    if (time) {
      const minutes = plausibleMinutes(time.readInt() / 60);
      if (minutes !== null) {
        return minutes;
      }
    }

    if (!hasCapacityData) {
      return null;
    }
    let rate = 0;
    for (const bat of this.batteries) {
      if (bat.rate) {
        // Some drivers sign current_now (negative while discharging); the direction comes from status.
        const value = bat.rate.readInt();
        if (!Number.isNaN(value)) {
          rate += Math.abs(value);
        }
      }
    }
    if (rate <= 0) {
      return null;
    }
    // µWh / µW or µAh / µA: hours.
    return plausibleMinutes(((charging ? maxCapacity - currentCapacity : currentCapacity) / rate) * 60);
  }
}

/**
 * The `<prefix>_now` / `<prefix>_full` pair of a battery, with its design capacity and rate.
 *
 * @param dir - Canonical path of the battery.
 * @param prefix - 'energy' (µWh) or 'charge' (µAh): the attribute family to look for.
 * @param rate - Rate attribute matching the family: `power_now` (µW) or `current_now` (µA).
 * @param capacityUnit - Unit reported for the family: 'mWh' for energy, 'mAh' for charge.
 * @param reuse - Open attributes of the previous scan by file, kept instead of opened again.
 * @returns The attributes, or `undefined` if the pair is incomplete (the battery reports the other unit).
 */
function capacityFiles(
  dir: string,
  prefix: 'energy' | 'charge',
  rate: 'power_now' | 'current_now',
  capacityUnit: 'mWh' | 'mAh',
  reuse: ReadonlyMap<string, SysfsAttribute>
): Pick<BatteryFiles, 'currentCapacity' | 'maxCapacity' | 'designCapacity' | 'capacityUnit' | 'rate'> | undefined {
  const currentCapacity = attribute(dir, `${prefix}_now`, reuse);
  const maxCapacity = attribute(dir, `${prefix}_full`, reuse);
  if (!currentCapacity || !maxCapacity) {
    return undefined;
  }
  const designCapacity = attribute(dir, `${prefix}_full_design`, reuse);
  const rateFile = attribute(dir, rate, reuse);
  return { currentCapacity, maxCapacity, capacityUnit, ...(designCapacity && { designCapacity }), ...(rateFile && { rate: rateFile }) };
}

/**
 * The attributes of a battery (every field holding one), to share or close them across scans.
 *
 * @param bat - Battery descriptor.
 */
function attributesOf(bat: BatteryFiles): SysfsAttribute[] {
  return Object.values(bat).filter((value): value is SysfsAttribute => value instanceof SysfsAttribute);
}
