import * as path from 'node:path';
import type { TemperatureInfo } from '../../types.js';
import { classLinks, exists, listDir, plausibleLimit, readInt, readText, realpath, SysfsAttribute } from './sysfs.js';
import { monotonicNow, NEVER } from '../../clock.js';

/**
 * Interval between sensor scans while none is in use or the one in use is a fallback (hwmon driver
 * loaded after activation, sensor dropped after failed reads, driver back after a reload).
 */
const REDISCOVERY_INTERVAL_MS = 60_000;

/**
 * Failed reads in a row after which the sensor is dropped and searched again (#64): its driver was
 * reloaded (the hwmon number changes) or the device is gone. A single failure can be a transient
 * error of the driver, so the sensor is kept for a few reads.
 */
const MAX_FAILED_READS = 3;

/**
 * Internal metadata descriptor for an identified hardware thermal sensor.
 */
interface DiscoveredSensor {
  /**
   * The temperature input file in m°C, by its canonical path (`/sys/devices/.../hwmon/hwmon5/temp1_input`),
   * with an identity check of the hwmon `name` or the thermal zone `type` when it is opened (#64).
   */
  readonly input: SysfsAttribute;
  /** The input file and its identity (hwmon `name`, thermal zone `type`) at discovery: the same sensor. */
  readonly key: string;
  /** Driver or subsystem identifier (e.g. `k10temp`, `coretemp`, `acpi`). */
  readonly sensorName: string;
  /** Descriptive label associated with the sensor node (e.g. `Tctl`, `Tccd1`). */
  readonly sensorLabel: string;
  /** Critical trip point in °C (`temp*_crit`, else `temp*_max`; thermal zone `critical` trip), if exposed. */
  readonly critCelsius?: number;
  /**
   * The CPU's own driver (`k10temp`, `zenpower`, `coretemp`), as opposed to a fallback (a generic
   * hwmon such as `acpitz`, a thermal zone), which keeps the rescan going for a better one.
   */
  readonly primary?: boolean;
}

/**
 * Hardware-adaptive thermal sensor provider for Linux systems.
 *
 * Implements a heuristic discovery mechanism that checks `/sys/class/hwmon`
 * with prioritized support for AMD Zen/Ryzen architectures (`k10temp`, `zenpower`)
 * and Intel platforms (`coretemp`), with fallback to generic ACPI thermal zones.
 * While no sensor is in use, or the one in use is a fallback, the scan is repeated at most once a
 * minute: a CPU driver loaded after activation, or back after a reload during which the scan fell back
 * to `acpitz` (seen on the test laptop, #64), replaces the fallback.
 *
 * The sensor is opened by its device's canonical path, not `/sys/class/hwmon/hwmonN` (#64): a driver
 * reload gives the device a new hwmon number and the old number can go to another device (a DIMM
 * sensor), which a reopen by the class path would read as the CPU. The canonical path disappears with
 * the device instead, and a thermal zone, whose canonical path is still a number
 * (`/sys/devices/virtual/thermal/thermal_zone0`), is checked by its `type` when reopened. After
 * MAX_FAILED_READS failed reads in a row the sensor is dropped and searched again.
 */
export class CpuTempProvider {
  private sensor: DiscoveredSensor | null = null;
  /** Failed reads in a row of {@link sensor}. */
  private failedReads = 0;
  private lastDiscoveryAt = NEVER; // set by the scan in the constructor
  /**
   * {@link classLinks} of hwmon and thermal at the last complete scan, or `null`: the next scan runs in
   * full. The rescans of a fallback (or of no sensor) run on the extension host thread once a minute and
   * stop at this comparison when no device was added, removed or replaced.
   */
  private lastLinks: string | null = null;
  /** Cache of {@link cached}: the latest reading with its sequence number, and when it was read. */
  private last: TemperatureInfo | null = null;
  private lastAt = NEVER;
  private seq = 0;

  /**
   * Initializes the provider and triggers initial sensor discovery.
   *
   * @param sysRoot - Root of the sysfs tree (tests pass a mocked tree).
   * @param now - Monotonic clock in ms (src/clock.ts).
   */
  constructor(
    private readonly sysRoot = '/sys',
    private readonly now: () => number = monotonicNow
  ) {
    this.discoverSensor();
  }

  /**
   * Scans for the sensor and puts it in use. The sensor in use is kept when found again (same file:
   * its open descriptor and its count of failed reads stay), else closed.
   */
  private discoverSensor(): void {
    this.lastDiscoveryAt = this.now();
    const links = `${classLinks(path.join(this.sysRoot, 'class', 'hwmon'))}\n\n${classLinks(path.join(this.sysRoot, 'class', 'thermal'))}`;
    if (links === this.lastLinks) {
      return; // the same devices as at the last complete scan: the same sensor would be found
    }
    const { sensor: found, complete } = this.findSensor();
    this.lastLinks = complete ? links : null;
    if (found && this.sensor && found.key === this.sensor.key) {
      return; // the new SysfsAttribute was never opened: nothing to close
    }
    this.sensor?.input.close();
    this.sensor = found;
    this.failedReads = 0;
  }

  /**
   * Scans hwmon and thermal zone directories to locate the primary CPU die sensor.
   *
   * @returns The sensor, and whether the scan saw every device complete: not when an hwmon is caught
   *   between its class link and its attributes (created first by the kernel), or gone since the listing.
   */
  private findSensor(): { sensor: DiscoveredSensor | null; complete: boolean } {
    const hwmonBase = path.join(this.sysRoot, 'class', 'hwmon');

    let amdSensor: DiscoveredSensor | null = null;
    let intelSensor: DiscoveredSensor | null = null;
    let genericHwmonSensor: DiscoveredSensor | null = null;
    let complete = true;

    for (const dir of listDir(hwmonBase)) {
      const dirPath = realpath(path.join(hwmonBase, dir));
      const name = dirPath === null ? undefined : readText(path.join(dirPath, 'name'))?.toLowerCase();
      if (dirPath === null || name === undefined) {
        complete = false;
        continue;
      }

      const found = findTempInHwmon(dirPath, name);
      if (!found) {
        if (isCpuCandidate(name)) {
          complete = false; // a CPU driver without its temperature inputs yet
        }
        continue;
      }

      if (name === 'k10temp' || name === 'zenpower') {
        amdSensor = { ...found, primary: true };
        break; // AMD high-priority match found!
      } else if (name === 'coretemp') {
        intelSensor = { ...found, primary: true };
      } else if (!genericHwmonSensor && isCpuCandidate(name)) {
        genericHwmonSensor = found;
      }
    }

    const hwmonSensor = amdSensor ?? intelSensor ?? genericHwmonSensor;
    if (hwmonSensor) {
      return { sensor: hwmonSensor, complete };
    }

    // Fallback: /sys/class/thermal/thermal_zone0/temp
    const zoneDir = realpath(path.join(this.sysRoot, 'class', 'thermal', 'thermal_zone0'));
    const thermalZonePath = zoneDir === null ? null : path.join(zoneDir, 'temp');
    if (zoneDir !== null && thermalZonePath !== null && exists(thermalZonePath)) {
      const type = path.join(zoneDir, 'type');
      const crit = criticalTripPoint(zoneDir);
      const sensor: DiscoveredSensor = {
        input: new SysfsAttribute(thermalZonePath, sameText(type)),
        key: sensorKey(thermalZonePath, type),
        sensorName: 'acpi',
        sensorLabel: 'thermal_zone0',
        ...(crit !== undefined && { critCelsius: crit }),
      };
      return { sensor, complete };
    }
    return { sensor: null, complete: complete && zoneDir === null }; // a zone without its `temp` yet: scanned again
  }

  /** Closes the open sensor file. The next scan runs in full (also after failed reads: same devices). */
  public dispose(): void {
    this.sensor?.input.close();
    this.sensor = null;
    this.lastLinks = null;
  }

  /**
   * Reads the sensor, rescanning first when none is in use, or a fallback is, and the last scan is at
   * least REDISCOVERY_INTERVAL_MS old.
   *
   * @returns The value in m°C, or `null` without a sensor or when the read failed (unreadable, not a
   *   number, or not above 0: a CPU die is never at or below 0 °C, and the drivers report a failing
   *   sensor as 0 or a negative error code, so these count as failed reads too).
   */
  private readSensor(): number | null {
    if (!this.sensor?.primary && this.now() - this.lastDiscoveryAt >= REDISCOVERY_INTERVAL_MS) {
      this.discoverSensor(); // a CPU driver loaded (or back) since the last scan, or the sensor dropped below
    }
    if (!this.sensor) {
      return null;
    }
    const milliC = this.sensor.input.readInt();
    if (!Number.isNaN(milliC) && milliC > 0) {
      this.failedReads = 0;
      return milliC;
    }
    if (++this.failedReads >= MAX_FAILED_READS) {
      this.dispose(); // searched again by the next read, at most once a minute
    }
    return null;
  }

  /**
   * Reads and parses the current temperature from the discovered sensor file.
   *
   * @returns Temperature metrics including value in °C, sensor name, and label, or `null` if reading fails.
   */
  public sample(): TemperatureInfo | null {
    const hadSensor = this.sensor !== null;
    let milliC = this.readSensor();
    if (hadSensor && !this.sensor) {
      milliC = this.readSensor(); // dropped by this read: search again now if the last scan allows it
    }
    if (milliC === null || !this.sensor) {
      return null;
    }

    return {
      tempCelsius: milliC / 1000,
      sensorName: this.sensor.sensorName,
      sensorLabel: this.sensor.sensorLabel,
      critCelsius: this.sensor.critCelsius,
    };
  }

  /**
   * The latest reading, read again when it is older than `maxAgeMs`. Each new reading gets the next
   * `sampleSeq`; a reading served from cache carries its age in `ageMs`.
   *
   * @param maxAgeMs - Maximum age of a cached reading (0: always read).
   * @param now - Time of the request (monotonic ms), from this provider's clock by default.
   * @returns A copy of the reading, or `null` if the latest read found no sensor or failed.
   */
  public cached(maxAgeMs: number, now = this.now()): TemperatureInfo | null {
    if (this.lastAt === NEVER || now - this.lastAt >= maxAgeMs) {
      const reading = this.sample();
      this.last = reading ? { ...reading, sampleSeq: ++this.seq } : null;
      this.lastAt = now;
    }
    if (!this.last) {
      return null;
    }
    const result: TemperatureInfo = { ...this.last };
    if (now !== this.lastAt) {
      result.ageMs = now - this.lastAt;
    }
    return result;
  }
}

/** Whether an hwmon of this name can be the CPU sensor (the CPU drivers and the fallbacks). */
function isCpuCandidate(name: string): boolean {
  return name === 'k10temp' || name === 'zenpower' || name === 'coretemp' || name.includes('cpu') || name === 'acpitz';
}

/** An identity check: the file still reads as it did now (hwmon `name`, thermal zone `type`). */
function sameText(file: string): () => boolean {
  const expected = readText(file);
  return () => readText(file) === expected;
}

/** {@link DiscoveredSensor.key}: the input file and the content of its identity file. */
function sensorKey(input: string, identityFile: string): string {
  return `${input}\0${readText(identityFile) ?? ''}`;
}

/**
 * Evaluates a single hwmon directory to find the most appropriate temperature input file.
 *
 * @param dirPath - Canonical path of the `hwmon*` directory (under `/sys/devices`).
 * @param sensorName - Cleaned name string from `name` file.
 * @returns Discovered sensor metadata or `null` if no valid input files exist.
 */
function findTempInHwmon(dirPath: string, sensorName: string): DiscoveredSensor | null {
  // Prefer temp1_input (typically Tctl for AMD or Package ID for Intel)
  const inputFiles = listDir(dirPath)
    .filter((f: string) => /^temp\d+_input$/.test(f))
    .sort();

  const [firstFile] = inputFiles;
  if (firstFile === undefined) {
    return null;
  }

  const targetFile = inputFiles.includes('temp1_input') ? 'temp1_input' : firstFile;

  // Read label if present (e.g. temp1_label); the label file is optional
  const rawLabel = readText(path.join(dirPath, targetFile.replace('_input', '_label')));

  const input = path.join(dirPath, targetFile);
  const crit = readLimit(path.join(dirPath, targetFile.replace('_input', '_crit'))) ?? readLimit(path.join(dirPath, targetFile.replace('_input', '_max')));
  return {
    input: new SysfsAttribute(input, sameText(path.join(dirPath, 'name'))),
    key: sensorKey(input, path.join(dirPath, 'name')),
    sensorName,
    sensorLabel: rawLabel || targetFile,
    ...(crit !== undefined && { critCelsius: crit }),
  };
}

/** A limit file in m°C as °C, or undefined when missing or implausible. */
function readLimit(file: string): number | undefined {
  return plausibleLimit(readInt(file), 1000);
}

/** The `critical` trip point of a thermal zone in °C, if any. */
function criticalTripPoint(zoneDir: string): number | undefined {
  for (const file of listDir(zoneDir)) {
    const match = /^trip_point_(\d+)_type$/.exec(file);
    if (match && readText(path.join(zoneDir, file)) === 'critical') {
      return readLimit(path.join(zoneDir, `trip_point_${match[1]}_temp`));
    }
  }
  return undefined;
}
