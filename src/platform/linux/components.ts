import * as path from 'node:path';
import type { ComponentSensorsMode, TempSensorReading } from '../../types.js';
import {
  existsAsync,
  isSystemBatteryAsync,
  listDirAsync,
  plausibleCelsius,
  plausibleLimit,
  readNumberAsync,
  readText,
  readTextAsync,
  realpathAsync,
} from './sysfs.js';
import { monotonicNow, NEVER } from '../../clock.js';

/** Interval between two scans of hwmon and power_supply (hotplug, driver reloads). */
const RESCAN_MS = 60_000;

/** Kind of component a sensor belongs to: NVMe SSD, RAM module, wireless adapter or battery. */
type ComponentKind = 'ssd' | 'ram' | 'wifi' | 'battery';

/** Row order in the tooltip and labels: the first when a kind has one sensor, the second (+ id) with several. */
const KINDS: Record<ComponentKind, { single: string; multiple: string }> = {
  ssd: { single: 'NVMe SSD', multiple: 'NVMe' },
  ram: { single: 'RAM DIMM', multiple: 'RAM DIMM' },
  wifi: { single: 'Wi-Fi', multiple: 'Wi-Fi' },
  battery: { single: 'Battery Cell', multiple: 'Battery' },
};

/** Wireless drivers whose hwmon device is not under an ieee80211 phy (iwlwifi registers a thermal zone). */
const WIFI_HWMON_NAME = /^(iwlwifi|mt76|mt79|ath\d+k|rtw)/;

/** One component temperature sensor found by a scan. */
interface ComponentSensor {
  kind: ComponentKind;
  /** Name shown in the tooltip (KINDS, with the device id when the kind has several sensors). */
  label: string;
  /** File read for the temperature (`temp1_input` for hwmon, `temp` for power_supply), by canonical path. */
  inputPath: string;
  /** Divisor from the file's unit to °C: 1000 for hwmon (m°C), 10 for power_supply (tenths). */
  divisor: number;
  /** Directory holding `temp1_max` / `temp1_crit` (hwmon), or null (power_supply: no limits). */
  limitsDir: string | null;
  /** Whether the limits were read: deferred to the first pass that finds the device awake. */
  limitsRead: boolean;
  /** `temp1_max` in °C, when the device reports a plausible one. */
  maxCelsius?: number | undefined;
  /** `temp1_crit` in °C, when the device reports a plausible one. */
  critCelsius?: number | undefined;
  /**
   * `power/runtime_status` files of the device and of its ancestors whose runtime PM was enabled at
   * scan time: the nodes that can be suspended (PCI function and port, SMBus/I2C controller).
   */
  pmStatusFiles: string[];
}

/** Latest pass over the component sensors. */
interface ComponentReadings {
  /** Time the pass started (monotonic ms, src/clock.ts). */
  at: number;
  /** One reading per sensor, in KINDS order; a sleeping device has `celsius: null`, an unreadable one is left out. */
  sensors: TempSensorReading[];
}

/**
 * Temperatures of components other than the CPU on Linux: NVMe drives (hwmon `nvme`), memory modules
 * (`spd5118`, `jc42`), wireless adapters and batteries (`power_supply/BAT*\/temp`).
 *
 * These reads go through the device: an NVMe SMART log command (up to ~40 ms when the drive is in a low
 * power state), I2C for the DIMM sensors (~1.5 ms each), a firmware command for the Wi-Fi chip (~2 ms).
 * They are read asynchronously, one file at a time, with at most one pass in flight, so the extension
 * host thread never waits and a stuck device holds at most one libuv pool thread (ADR-0016).
 *
 * In 'awake' mode a sensor whose device is runtime-suspended is not read (the read would resume it):
 * its row is reported asleep (`celsius: null`) until a pass finds the device active again.
 */
export class ComponentTempProvider {
  /** Sensors found by the last scan. */
  private sensors: readonly ComponentSensor[] = [];
  /** Monotonic time of the last scan (NEVER before the first). */
  private scannedAt = NEVER;
  /** The pass in progress, or null. */
  private inFlight: Promise<void> | null = null;
  /** Latest completed pass. */
  private last: ComponentReadings | null = null;
  /** Current mirabar.temperature.componentSensors value. */
  private mode: ComponentSensorsMode = 'awake';
  /** Incremented when the mode changes: a pass started before keeps neither its scan nor its readings. */
  private generation = 0;

  /**
   * @param sysRoot - Root of the sysfs tree (tests pass a mocked tree).
   * @param now - Monotonic clock in ms (src/clock.ts).
   */
  constructor(
    private readonly sysRoot = '/sys',
    private readonly now: () => number = monotonicNow
  ) {}

  /** Latest completed pass, or `null` before the first one completes (always `null` in 'off' mode). */
  public latest(): ComponentReadings | null {
    return this.last;
  }

  /**
   * Applies mirabar.temperature.componentSensors. 'off' drops the sensors and the readings, and turning
   * them back on scans again at the next pass; between 'awake' and 'always' the readings are kept.
   *
   * @param mode - New value of mirabar.temperature.componentSensors.
   */
  public setMode(mode: ComponentSensorsMode): void {
    if (mode === this.mode) {
      return;
    }
    this.generation++;
    if (mode === 'off' || this.mode === 'off') {
      this.sensors = [];
      this.scannedAt = NEVER;
      this.last = null;
    }
    this.mode = mode;
  }

  /** Whether a pass is running. */
  public get busy(): boolean {
    return this.inFlight !== null;
  }

  /**
   * Starts a pass unless one is already running (none in 'off' mode).
   *
   * @returns The running pass, which never rejects.
   */
  public refresh(): Promise<void> {
    if (this.mode === 'off') {
      return this.inFlight ?? Promise.resolve();
    }
    if (!this.inFlight) {
      this.inFlight = this.pass().finally(() => {
        this.inFlight = null;
      });
    }
    return this.inFlight;
  }

  /**
   * One pass: rescans the sensors when the last scan is RESCAN_MS old, then reads them one after the other
   * and stores the result in `last`. A mode change during the pass discards its results.
   */
  private async pass(): Promise<void> {
    const generation = this.generation;
    const skipAsleep = this.mode === 'awake';
    const at = this.now();
    try {
      if (this.scannedAt === NEVER || at - this.scannedAt >= RESCAN_MS) {
        const found = await this.scan(skipAsleep);
        if (generation !== this.generation) {
          return;
        }
        this.sensors = found;
        this.scannedAt = at;
      }
    } catch {
      // keep the previous sensor list
    }
    const sensors: TempSensorReading[] = [];
    for (const s of this.sensors) {
      if (generation !== this.generation) {
        return; // mode changed during the pass (e.g. 'off'): no further reads
      }
      // Checked right before the read: the device may have suspended since the previous sensor.
      if (skipAsleep && isAsleep(s.pmStatusFiles)) {
        sensors.push({ label: s.label, celsius: null, maxCelsius: s.maxCelsius, critCelsius: s.critCelsius });
        continue;
      }
      if (!s.limitsRead) {
        await readLimits(s);
      }
      const value = await readNumberAsync(s.inputPath);
      if (value === null) {
        continue; // device gone or busy: skipped until the next pass (or rescan)
      }
      const celsius = value / s.divisor;
      if (!plausibleCelsius(celsius)) {
        continue;
      }
      sensors.push({ label: s.label, celsius, maxCelsius: s.maxCelsius, critCelsius: s.critCelsius });
    }
    if (generation === this.generation) {
      this.last = { at, sensors };
    }
  }

  /**
   * Finds the component sensors and their limits (limits are static, read once per scan). With
   * `skipAsleep`, a runtime-suspended device is not read: its input file only has to exist, and its
   * limits are kept from the previous scan or read by the first pass that finds it awake.
   *
   * @param skipAsleep - Do not read the sensors of runtime-suspended devices ('awake' mode).
   * @returns The sensors found, sorted by kind (KINDS order) and device id, with their labels.
   */
  private async scan(skipAsleep: boolean): Promise<ComponentSensor[]> {
    const found: Array<Omit<ComponentSensor, 'label'> & { id: string }> = [];
    const devicesRoot = await realpathAsync(path.join(this.sysRoot, 'devices'));
    const previous = new Map(this.sensors.map((s) => [s.inputPath, s]));

    const add = async (sensor: Omit<ComponentSensor, 'label' | 'limitsRead' | 'pmStatusFiles'> & { id: string }, device: string | null): Promise<void> => {
      const entry = { ...sensor, limitsRead: false, pmStatusFiles: await runtimePmFiles(device, devicesRoot) };
      if (skipAsleep && isAsleep(entry.pmStatusFiles)) {
        if (!(await existsAsync(entry.inputPath))) {
          return;
        }
        const before = previous.get(entry.inputPath);
        if (before?.limitsRead) {
          Object.assign(entry, { limitsRead: true, maxCelsius: before.maxCelsius, critCelsius: before.critCelsius });
        }
      } else {
        if ((await readNumberAsync(entry.inputPath)) === null) {
          return;
        }
        await readLimits(entry);
      }
      found.push(entry);
    };

    const hwmonBase = path.join(this.sysRoot, 'class', 'hwmon');
    for (const dir of await listDirSorted(hwmonBase)) {
      const dirPath = path.join(hwmonBase, dir);
      const name = (await readTextAsync(path.join(dirPath, 'name')))?.toLowerCase();
      if (!name) {
        continue;
      }
      const device = await realpathAsync(path.join(dirPath, 'device'));
      let kind: ComponentKind | null = null;
      if (name === 'nvme') {
        kind = 'ssd';
      } else if (name === 'spd5118' || name === 'jc42') {
        kind = 'ram';
      } else if (WIFI_HWMON_NAME.test(name) || device?.includes(`${path.sep}ieee80211${path.sep}`)) {
        kind = 'wifi';
      }
      // Read by the canonical path (/sys/devices/...), which disappears with the device: between two
      // scans a hwmon number reused by another driver is not read under this sensor's label (#64).
      const realDir = kind ? await realpathAsync(dirPath) : null;
      if (!kind || realDir === null) {
        continue;
      }
      await add(
        { kind, id: device !== null ? path.basename(device) : dir, inputPath: path.join(realDir, 'temp1_input'), divisor: 1000, limitsDir: realDir },
        device ?? realDir
      );
    }

    const psBase = path.join(this.sysRoot, 'class', 'power_supply');
    for (const dir of await listDirSorted(psBase)) {
      const dirPath = path.join(psBase, dir);
      if (!(await isSystemBatteryAsync(dirPath))) {
        continue; // system batteries only, as the battery section (no mouse or keyboard battery)
      }
      // Same rule as the other sensors: an ACPI battery has no runtime PM in its chain (always read), a
      // fuel gauge on I2C/SMBus (sbs-battery, bq27xxx) sits behind a controller that can be suspended.
      const realDir = await realpathAsync(dirPath);
      if (realDir === null) {
        continue; // gone since the listing
      }
      await add({ kind: 'battery', id: dir, inputPath: path.join(realDir, 'temp'), divisor: 10, limitsDir: null }, realDir);
    }

    const order = Object.keys(KINDS) as ComponentKind[];
    found.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.id.localeCompare(b.id, 'en', { numeric: true }));
    return found.map(({ id, ...s }, _i, all) => {
      const sameKind = all.filter((o) => o.kind === s.kind);
      const names = KINDS[s.kind];
      if (sameKind.length === 1) {
        return { ...s, label: names.single };
      }
      // DIMMs are numbered in bus order; the others keep their device name (nvme1, phy0, BAT1).
      const suffix = s.kind === 'ram' ? String(sameKind.findIndex((o) => o.id === id)) : id;
      return { ...s, label: `${names.multiple} ${suffix}` };
    });
  }
}

/**
 * `power/runtime_status` files of `device` and its ancestors below /sys/devices, keeping the nodes whose
 * runtime PM is enabled ('unsupported' means disabled, which changes when a driver binds or unbinds:
 * the next scan picks that up). For an NVMe drive this is the PCI function (the `nvme` class device is
 * 'unsupported') and its PCIe port; for a DIMM sensor, the SMBus/I2C controller (the I2C client is
 * 'unsupported' and the adapter has no runtime attributes); for a Wi-Fi chip, its PCI function and port.
 *
 * @param device - Canonical device path under /sys/devices, or null when unknown.
 * @param devicesRoot - Canonical path of /sys/devices, or null when unreadable.
 * @returns The files to check with isAsleep() (empty when no node of the chain can be suspended).
 */
async function runtimePmFiles(device: string | null, devicesRoot: string | null): Promise<string[]> {
  const files: string[] = [];
  if (device === null || devicesRoot === null) {
    return files;
  }
  for (let dir = device; dir.startsWith(devicesRoot + path.sep); dir = path.dirname(dir)) {
    const file = path.join(dir, 'power', 'runtime_status');
    const status = await readTextAsync(file);
    if (status !== null && status !== 'unsupported') {
      files.push(file);
    }
  }
  return files;
}

/**
 * Whether a device is runtime-suspended: one of its runtime_status files reads 'suspended' or
 * 'suspending' ('active', 'resuming', 'error' or a missing file: the sensor is read). The attribute is
 * served from the kernel's runtime PM bookkeeping without touching the device, so it is read
 * synchronously like the CPU sensor: ~25 µs per file, against ~200 µs of CPU through fs.promises.
 *
 * @param statusFiles - `power/runtime_status` files of the device and its ancestors (runtimePmFiles()).
 */
function isAsleep(statusFiles: readonly string[]): boolean {
  for (const file of statusFiles) {
    // null when the device is gone: its sensor read fails and the next scan drops it
    const status = readText(file);
    if (status === 'suspended' || status === 'suspending') {
      return true;
    }
  }
  return false;
}

/**
 * Reads a sensor's `temp1_max` / `temp1_crit` (for NVMe, `temp1_max` is a command to the drive) and marks
 * its limits as read.
 *
 * @param s - Sensor to update (its limits are set in place).
 */
async function readLimits(s: Omit<ComponentSensor, 'label'>): Promise<void> {
  if (s.limitsDir !== null) {
    s.maxCelsius = plausibleLimit(await readNumberAsync(path.join(s.limitsDir, 'temp1_max')), 1000);
    s.critCelsius = plausibleLimit(await readNumberAsync(path.join(s.limitsDir, 'temp1_crit')), 1000);
  }
  s.limitsRead = true;
}

/**
 * A directory's entries in natural order (hwmon2 before hwmon10), or `[]` if it is missing.
 *
 * @param dir - Directory to list.
 */
async function listDirSorted(dir: string): Promise<string[]> {
  return (await listDirAsync(dir)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}
