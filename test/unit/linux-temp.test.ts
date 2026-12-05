// Linux temperature sensors against a mocked sysfs tree: CPU limits (#4), NVMe (#33), RAM (#34),
// Wi-Fi (#35), battery (#36), labels, invalid values, rescan (components and CPU, #45), the CPU cache,
// the CPU sensor after failed reads and reused hwmon numbers (#64), rescans of a fallback stopped at
// the class links when no device changed, and the tooltip rows (ADR-0016).
//
// Usage (any OS):  pnpm test
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { ComponentTempProvider } from '../../src/platform/linux/components.js';
import { CpuTempProvider } from '../../src/platform/linux/cputemp.js';
import type { SysfsAttribute } from '../../src/platform/linux/sysfs.js';
import { renderTemp } from '../../src/sections.js';
import type { MiraBarConfig } from '../../src/config.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mirabar-sysfs-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const config = {} as MiraBarConfig;

/** Writes files under base (values as in sysfs, newline-terminated). */
function write(dir: string, files: Record<string, string | number>, base = root): void {
  fs.mkdirSync(path.join(base, dir), { recursive: true });
  for (const [name, value] of Object.entries(files)) {
    fs.writeFileSync(path.join(base, dir, name), `${value}\n`);
  }
}

/** hwmon<n> with a `device` link to a fake device directory. */
function hwmon(n: number, name: string, devicePath: string, files: Record<string, string | number>, base = root): void {
  const dir = `class/hwmon/hwmon${n}`;
  write(dir, { name, ...files }, base);
  fs.mkdirSync(path.join(base, devicePath), { recursive: true });
  fs.symlinkSync(path.join(base, devicePath), path.join(base, dir, 'device'));
}

/** Records the files and directories the component provider opens through fs.promises. */
const opened: string[] = [];
for (const method of ['readFile', 'readdir'] as const) {
  const real = fs.promises[method] as (...args: unknown[]) => Promise<unknown>;
  Object.assign(fs.promises, {
    [method]: (target: unknown, ...rest: unknown[]) => {
      opened.push(String(target));
      return real.call(fs.promises, target, ...rest);
    },
  });
}
/**
 * Sensor files (input and limits) opened since the last call, relative to `base`. They are opened by
 * their canonical path (#64), so relative to the canonical `base` (the temporary directory can be
 * behind a link, as /var on macOS).
 */
function sensorReads(base: string): string[] {
  const files = opened.splice(0).filter((f) => /\/(temp1_input|temp1_max|temp1_crit|temp)$/.test(f));
  return files.map((f) => path.relative(fs.realpathSync(base), f));
}

describe('laptop tree: CPU, NVMe, RAM, Wi-Fi, battery', () => {
  let cpu: ReturnType<CpuTempProvider['sample']>;
  let now = 1_000_000;
  let components: ComponentTempProvider;

  before(() => {
    // CPU: Intel coretemp with crit; ACPI zone fallback with a critical trip point.
    hwmon(0, 'coretemp', 'devices/platform/coretemp.0', { temp1_input: 52000, temp1_label: 'Package id 0', temp1_crit: 105000, temp1_max: 85000 });
    // Two NVMe drives, two DDR5 modules (one above max), a Wi-Fi chip without limits, a GPU (ignored).
    hwmon(1, 'nvme', 'devices/pci0000:00/0000:02:00.0/nvme/nvme1', { temp1_input: 41850, temp1_label: 'Composite', temp1_max: 74850, temp1_crit: 79850 });
    hwmon(2, 'nvme', 'devices/pci0000:00/0000:01:00.0/nvme/nvme0', { temp1_input: 27850, temp1_max: 74850, temp1_crit: 79850 });
    hwmon(3, 'spd5118', 'devices/i2c-21/21-0051', { temp1_input: 42250, temp1_max: 55000, temp1_crit: 85000 });
    hwmon(4, 'spd5118', 'devices/i2c-21/21-0050', { temp1_input: 56500, temp1_max: 55000, temp1_crit: 85000 });
    hwmon(5, 'mt7921_phy0', 'devices/pci0000:00/0000:03:00.0/ieee80211/phy0', { temp1_input: 44000 });
    hwmon(6, 'amdgpu', 'devices/pci0000:00/0000:c1:00.0', { temp1_input: 45000 });
    // Battery with temp in tenths of °C; mains supply and a peripheral's battery (scope Device) ignored.
    write('class/power_supply/BAT1', { type: 'Battery', temp: 312 });
    write('class/power_supply/ACAD', { type: 'Mains' });
    write('class/power_supply/hidpp_battery_0', { type: 'Battery', scope: 'Device', temp: 250 });
  });

  test('CPU limit from temp1_crit (#4)', () => {
    cpu = new CpuTempProvider(root).sample();
    assert.equal(cpu?.sensorName, 'coretemp');
    assert.equal(cpu?.tempCelsius, 52);
    assert.equal(cpu?.critCelsius, 105, 'temp1_crit preferred over temp1_max');
  });

  test('NVMe, RAM, Wi-Fi and battery found, labelled and ordered (#33-#36)', async () => {
    components = new ComponentTempProvider(root, () => now);
    assert.equal(components.latest(), null);
    await components.refresh();
    const first = components.latest()!;
    assert.deepEqual(
      first.sensors.map((s) => [s.label, s.celsius, s.maxCelsius, s.critCelsius]),
      [
        ['NVMe nvme0', 27.85, 74.85, 79.85],
        ['NVMe nvme1', 41.85, 74.85, 79.85],
        ['RAM DIMM 0', 56.5, 55, 85],
        ['RAM DIMM 1', 42.25, 55, 85],
        ['Wi-Fi', 44, undefined, undefined],
        ['Battery Cell', 31.2, undefined, undefined],
      ]
    );
  });

  test('at most one pass in flight', async () => {
    // One pass at a time.
    const a = components.refresh();
    const b = components.refresh();
    assert.equal(a, b, 'a running pass is reused');
    await a;
  });

  test('invalid readings skipped', async () => {
    // Invalid and missing values: the row disappears, the others stay; limits are read at scan time.
    write('class/hwmon/hwmon5', { temp1_input: 'garbage' });
    write('class/hwmon/hwmon1', { temp1_input: 999000 });
    await components.refresh();
    assert.deepEqual(
      components.latest()!.sensors.map((s) => s.label),
      ['NVMe nvme0', 'RAM DIMM 0', 'RAM DIMM 1', 'Battery Cell']
    );
  });

  test('rescan every 60 s', async () => {
    // Rescan after 60 s picks up a new sensor and drops removed ones.
    write('class/hwmon/hwmon5', { temp1_input: 44000 });
    write('class/hwmon/hwmon1', { temp1_input: 41850 });
    fs.rmSync(path.join(root, 'class/power_supply/BAT1'), { recursive: true });
    hwmon(7, 'nvme', 'devices/pci0000:00/0000:04:00.0/nvme/nvme2', { temp1_input: 30000 });
    await components.refresh();
    assert.equal(components.latest()!.sensors.length, 5, 'no rescan before 60 s: new drive not read, removed battery skipped');
    now += 60_000;
    await components.refresh();
    assert.deepEqual(
      components.latest()!.sensors.map((s) => s.label),
      ['NVMe nvme0', 'NVMe nvme1', 'NVMe nvme2', 'RAM DIMM 0', 'RAM DIMM 1', 'Wi-Fi']
    );
  });

  test('tooltip rows, limits and above-max note', () => {
    // Tooltip: CPU limit, a dash for sensors without limits, the note for readings above max.
    const tooltip = renderTemp({ ...cpu!, sensors: components.latest()!.sensors }, { config, updatedAt: '12:00:00' }, true).tooltip!;
    const line = (label: string): string => tooltip.split('\n').find((l) => l.startsWith(label + ' '))!;
    assert.match(line('CPU Package'), /52\.0 °C │ 105 °C$/);
    assert.match(line('NVMe nvme0'), /27\.9 °C │\s+80 °C$/);
    assert.match(line('Wi-Fi'), /44\.0 °C │\s+—$/);
    assert.match(tooltip, /\*Above the operating maximum: RAM DIMM 0 \(max 55 °C\)\.\*/);
  });
});

test('thermal zone critical trip point, 100 °C fallback', () => {
  // Fallbacks: thermal zone with a critical trip point; no limit at all → 100 °C.
  const zoneRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mirabar-sysfs-'));
  fs.mkdirSync(path.join(zoneRoot, 'class/thermal/thermal_zone0'), { recursive: true });
  for (const [f, v] of Object.entries({
    temp: 48000,
    trip_point_0_type: 'passive',
    trip_point_0_temp: 90000,
    trip_point_1_type: 'critical',
    trip_point_1_temp: 110000,
  })) {
    fs.writeFileSync(path.join(zoneRoot, 'class/thermal/thermal_zone0', f), `${v}\n`);
  }
  assert.equal(new CpuTempProvider(zoneRoot).sample()?.critCelsius, 110);
  fs.rmSync(path.join(zoneRoot, 'class/thermal/thermal_zone0/trip_point_1_type'));
  const noLimit = new CpuTempProvider(zoneRoot).sample()!;
  assert.equal(noLimit.critCelsius, undefined);
  assert.match(renderTemp(noLimit, { config, updatedAt: '12:00:00' }, true).tooltip!, /48\.0 °C │ 100 °C/);
  fs.rmSync(zoneRoot, { recursive: true, force: true });
});

test('CPU sensor appearing after activation found by the rescan (#45)', () => {
  // No sensor at activation (driver loaded later): rescanned at most once a minute until one is found.
  const lateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mirabar-sysfs-'));
  let clock = 2_000_000;
  const late = new CpuTempProvider(lateRoot, () => clock);
  assert.equal(late.sample(), null);
  hwmon(0, 'k10temp', 'devices/pci0000:00/0000:00:18.3', { temp1_input: 61250, temp1_label: 'Tctl' }, lateRoot);
  clock += 59_999;
  assert.equal(late.sample(), null, 'no rescan before 60 s');
  clock += 1;
  assert.deepEqual([late.sample()?.sensorName, late.sample()?.sensorLabel, late.sample()?.tempCelsius], ['k10temp', 'Tctl', 61.25]);
  fs.rmSync(lateRoot, { recursive: true, force: true });
});

test('CPU reading cached for maxAgeMs, with its age and sequence', () => {
  // The cache: a reading younger than maxAgeMs is served with its age, a new reading gets the next seq.
  const cachedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mirabar-sysfs-'));
  let clock = 3_000_000;
  hwmon(0, 'k10temp', 'devices/pci0000:00/0000:00:18.3', { temp1_input: 50000 }, cachedRoot);
  const cachedTemp = new CpuTempProvider(cachedRoot, () => clock);
  const firstRead = cachedTemp.cached(1000)!;
  assert.equal(firstRead.ageMs, undefined);
  write('class/hwmon/hwmon0', { temp1_input: 55000 }, cachedRoot);
  clock += 400;
  const fromCache = cachedTemp.cached(1000)!;
  assert.deepEqual([fromCache.tempCelsius, fromCache.sampleSeq, fromCache.ageMs], [50, firstRead.sampleSeq, 400]);
  clock += 600;
  const reread = cachedTemp.cached(1000)!;
  assert.deepEqual([reread.tempCelsius, reread.sampleSeq, reread.ageMs], [55, firstRead.sampleSeq! + 1, undefined]);
  // A monotonic clock starts near 0 (performance.now(), #62): a reading taken at 0 is cached too.
  const atZero = new CpuTempProvider(cachedRoot, () => 0);
  const zeroRead = atZero.cached(1000)!;
  write('class/hwmon/hwmon0', { temp1_input: 57000 }, cachedRoot);
  assert.deepEqual([atZero.cached(1000)?.tempCelsius, atZero.cached(1000)?.sampleSeq], [55, zeroRead.sampleSeq], 'read at 0 served from cache');
  fs.rmSync(cachedRoot, { recursive: true, force: true });
});

/**
 * The CPU sensor when its driver is reloaded (#64), on a tree laid out as sysfs: each hwmon directory
 * under its device (`devices/.../hwmon/hwmonN`), `class/hwmon/hwmonN` a link to it.
 *
 * On sysfs, a descriptor of a removed hwmon device fails its read (ENODEV, seen on the test laptop) and
 * SysfsAttribute reopens the file by path. On tmpfs a deleted file stays readable through an open
 * descriptor, so these tests close the provider's descriptor (`failRead`), as the failed read does: the
 * next read reopens by path, which is the step that used to find another device under a reused number.
 */
describe('CPU sensor after a driver reload (#64)', () => {
  const k10 = 'devices/pci0000:00/0000:00:18.3';
  let base: string;
  let now: number;

  /** hwmon<n> of `device` (replacing a previous link of that number); returns its directory. */
  const linkedHwmon = (n: number, name: string, device: string, files: Record<string, string | number>): string => {
    const dir = path.join(device, 'hwmon', `hwmon${n}`);
    write(dir, { name, ...files }, base);
    const link = path.join(base, 'class/hwmon', `hwmon${n}`);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.rmSync(link, { force: true });
    fs.symlinkSync(path.join(base, dir), link);
    return dir;
  };
  /** Removes hwmon<n> of `device` and its link, as unloading its driver does. */
  const unload = (n: number, device: string): void => {
    fs.rmSync(path.join(base, 'class/hwmon', `hwmon${n}`), { force: true });
    fs.rmSync(path.join(base, device, 'hwmon', `hwmon${n}`), { recursive: true, force: true });
  };
  /** Closes the sensor's descriptor, as a read failing on a removed device does (see above). */
  const failRead = (p: CpuTempProvider): void => (p as unknown as { sensor: { input: SysfsAttribute } | null }).sensor?.input.close();
  const reading = (p: CpuTempProvider): string | null => {
    const r = p.sample();
    return r ? `${r.sensorName}/${r.sensorLabel} ${r.tempCelsius}` : null;
  };

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'mirabar-sysfs-'));
    now = 4_000_000;
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  test('reads failing, driver back under another number: found again after 3 failed reads', () => {
    // The audit's case 1: k10temp as hwmon3, its reads fail and the driver is back as hwmon7. Before #64
    // every read returned null until the window was reloaded.
    linkedHwmon(3, 'k10temp', k10, { temp1_input: 60000, temp1_label: 'Tctl' });
    const p = new CpuTempProvider(base, () => now);
    assert.equal(reading(p), 'k10temp/Tctl 60');
    unload(3, k10);
    failRead(p);
    const readings: Array<string | null> = [];
    for (let i = 0; i < 10; i++) {
      now += 20_000;
      if (i === 3) {
        linkedHwmon(7, 'k10temp', k10, { temp1_input: 61000, temp1_label: 'Tctl' }); // back after the drop
      }
      readings.push(reading(p));
    }
    assert.deepEqual(readings, [
      null,
      null,
      null, // 3 failed reads: dropped, rescan (60 s since the last) finds nothing yet
      null,
      null, // driver back, but the last scan is less than 60 s old
      'k10temp/Tctl 61',
      'k10temp/Tctl 61',
      'k10temp/Tctl 61',
      'k10temp/Tctl 61',
      'k10temp/Tctl 61',
    ]);
    p.dispose();
  });

  test('number reused by another device: its temperature is never shown as the CPU', () => {
    // The audit's case 2, seen on the test laptop with a DDR5 sensor: hwmon3 (k10temp, 60 °C) goes
    // away, the number is taken by another device (a DIMM sensor, 33 °C), k10temp is now hwmon4.
    // Before #64 the reopen by /sys/class/hwmon/hwmon3 read 33 °C labelled k10temp/Tctl.
    linkedHwmon(3, 'k10temp', k10, { temp1_input: 60000, temp1_label: 'Tctl' });
    const p = new CpuTempProvider(base, () => now);
    assert.equal(reading(p), 'k10temp/Tctl 60');
    unload(3, k10);
    linkedHwmon(3, 'spd5118', 'devices/pci0000:00/0000:00:14.0/i2c-21/21-0050', { temp1_input: 33000 });
    linkedHwmon(4, 'k10temp', k10, { temp1_input: 60000, temp1_label: 'Tctl' });
    failRead(p);
    const readings: Array<string | null> = [];
    for (let i = 0; i < 10; i++) {
      now += 60_000;
      readings.push(reading(p));
    }
    assert.ok(
      readings.every((r) => r === null || r === 'k10temp/Tctl 60'),
      `never 33 °C: ${readings.join(', ')}`
    );
    assert.deepEqual(readings.slice(2), Array(8).fill('k10temp/Tctl 60'), 'k10temp found as hwmon4 at the third read');
  });

  test('a reading of 0 or below counts as a failed read', () => {
    linkedHwmon(3, 'k10temp', k10, { temp1_input: 60000 });
    const p = new CpuTempProvider(base, () => now);
    assert.equal(reading(p), 'k10temp/temp1_input 60');
    write(path.join(k10, 'hwmon/hwmon3'), { temp1_input: 0 }, base);
    now += 60_000;
    assert.deepEqual([reading(p), reading(p)], [null, null]);
    write(path.join(k10, 'hwmon/hwmon3'), { temp1_input: 59000 }, base);
    assert.equal(reading(p), 'k10temp/temp1_input 59', 'a good read resets the count');
    write(path.join(k10, 'hwmon/hwmon3'), { temp1_input: -61 }, base);
    assert.deepEqual([reading(p), reading(p)], [null, null], 'two failures: the sensor is kept');
    unload(3, k10);
    linkedHwmon(5, 'k10temp', k10, { temp1_input: 58000 });
    failRead(p);
    assert.equal(reading(p), 'k10temp/temp1_input 58', 'third failure: dropped and found again (last scan > 60 s ago)');
  });

  test('thermal zone fallback reopened only while its type is the same', () => {
    // The canonical path of a thermal zone is still a number (/sys/devices/virtual/thermal/thermal_zone0),
    // so the zone is checked by its type when reopened: another zone under the number fails the read.
    // A thermal zone is a fallback, so the scan runs once a minute and takes the new zone with its own
    // type and trip point.
    const zone = 'devices/virtual/thermal/thermal_zone0';
    const zoneFiles = (type: string, milliC: number, critMilliC: number) => ({
      type,
      temp: milliC,
      trip_point_0_type: 'critical',
      trip_point_0_temp: critMilliC,
    });
    write(zone, zoneFiles('acpitz', 48000, 110000), base);
    fs.mkdirSync(path.join(base, 'class/thermal'), { recursive: true });
    fs.symlinkSync(path.join(base, zone), path.join(base, 'class/thermal/thermal_zone0'));
    const p = new CpuTempProvider(base, () => now);
    assert.deepEqual([p.sample()?.tempCelsius, p.sample()?.critCelsius], [48, 110]);
    write(zone, zoneFiles('iwlwifi_1', 30000, 120000), base);
    failRead(p);
    assert.deepEqual([p.sample(), p.sample(), p.sample()], [null, null, null], 'another zone under the number: not read as this one');
    now += 60_000;
    assert.deepEqual([p.sample()?.tempCelsius, p.sample()?.critCelsius], [30, 120], 'found again by the scan, with its trip point');
  });

  test('fallback in use: the CPU driver back after a reload replaces it at the next scan', () => {
    // Seen on the test laptop: k10temp unloaded, the scan after 3 failed reads finds only acpitz (a
    // fallback, read without errors); k10temp back a few seconds later must replace it.
    linkedHwmon(1, 'acpitz', 'devices/virtual/thermal/thermal_zone0', { temp1_input: 49800 });
    linkedHwmon(7, 'k10temp', k10, { temp1_input: 60000, temp1_label: 'Tctl' });
    const p = new CpuTempProvider(base, () => now);
    assert.equal(reading(p), 'k10temp/Tctl 60');
    unload(7, k10);
    failRead(p);
    now += 60_000;
    assert.deepEqual([reading(p), reading(p), reading(p)], [null, null, 'acpitz/temp1_input 49.8'], 'third failure: fallback');
    linkedHwmon(5, 'k10temp', k10, { temp1_input: 61000, temp1_label: 'Tctl' });
    now += 59_999;
    assert.equal(reading(p), 'acpitz/temp1_input 49.8', 'no scan before 60 s');
    now += 1;
    assert.equal(reading(p), 'k10temp/Tctl 61', 'the CPU driver replaces the fallback');
    now += 60_000;
    assert.equal(reading(p), 'k10temp/Tctl 61');
    p.dispose();
  });

  test('fallback at activation: a CPU driver loaded later replaces it (#45 gap)', () => {
    linkedHwmon(1, 'acpitz', 'devices/virtual/thermal/thermal_zone0', { temp1_input: 49800 });
    const p = new CpuTempProvider(base, () => now);
    assert.equal(reading(p), 'acpitz/temp1_input 49.8');
    now += 60_000;
    assert.equal(reading(p), 'acpitz/temp1_input 49.8', 'scanned again: the same fallback kept');
    linkedHwmon(4, 'coretemp', 'devices/platform/coretemp.0', { temp1_input: 55000, temp1_label: 'Package id 0' });
    now += 60_000;
    assert.equal(reading(p), 'coretemp/Package id 0 55');
    p.dispose();
  });

  test('fallback rescans stop at the links when no device changed', () => {
    // A fallback keeps the scan going once a minute on the extension host thread: with the same hwmon
    // and thermal links it stops there. Shown with a change only a full scan sees (no driver makes it
    // without registering the device again, which changes the link); an added hwmon is scanned.
    linkedHwmon(1, 'acpitz', 'devices/virtual/thermal/thermal_zone0', { temp1_input: 49800 });
    const nvme = linkedHwmon(2, 'nvme', 'devices/pci0000:00/0000:00:02.4/nvme/nvme0', { temp1_input: 38000 });
    const p = new CpuTempProvider(base, () => now);
    assert.equal(reading(p), 'acpitz/temp1_input 49.8');
    write(nvme, { name: 'k10temp', temp1_label: 'Tctl' }, base);
    now += 60_000;
    assert.equal(reading(p), 'acpitz/temp1_input 49.8', 'links unchanged: not scanned again');
    linkedHwmon(4, 'coretemp', 'devices/platform/coretemp.0', { temp1_input: 55000, temp1_label: 'Package id 0' });
    now += 60_000;
    assert.equal(reading(p), 'k10temp/Tctl 38', 'an hwmon added: full scan (the AMD driver first)');
    p.dispose();
  });

  test('an hwmon caught before its attributes is scanned again at the next rescan', () => {
    // The kernel creates the class link before the device's attributes: a scan in between sees no
    // `name` (or no temperature input yet) and must not take the links as settled.
    linkedHwmon(1, 'acpitz', 'devices/virtual/thermal/thermal_zone0', { temp1_input: 49800 });
    const p = new CpuTempProvider(base, () => now);
    const dir = path.join(k10, 'hwmon', 'hwmon5');
    fs.mkdirSync(path.join(base, dir), { recursive: true });
    fs.symlinkSync(path.join(base, dir), path.join(base, 'class/hwmon/hwmon5'));
    now += 60_000;
    assert.equal(reading(p), 'acpitz/temp1_input 49.8', 'no attributes yet');
    write(dir, { name: 'k10temp' }, base);
    now += 60_000;
    assert.equal(reading(p), 'acpitz/temp1_input 49.8', '`name` but no input yet');
    write(dir, { temp1_input: 62000, temp1_label: 'Tctl' }, base);
    now += 60_000;
    assert.equal(reading(p), 'k10temp/Tctl 62', 'found with the links unchanged');
    p.dispose();
  });

  test('components: a number reused between two scans is not read under the old label', async () => {
    // Components are read by path at each pass and rescanned once a minute; between two scans the
    // number of an unloaded driver can go to another device. They are read by canonical path, which
    // disappears with the device (on tmpfs too: no descriptor is kept open between passes).
    const nvme = 'devices/pci0000:00/0000:00:02.4/0000:02:00.0/nvme/nvme0';
    linkedHwmon(0, 'nvme', nvme, { temp1_input: 35850 });
    const c = new ComponentTempProvider(base, () => now);
    c.setMode('always');
    await c.refresh();
    assert.deepEqual(
      c.latest()!.sensors.map((s) => [s.label, s.celsius]),
      [['NVMe SSD', 35.85]]
    );
    unload(0, nvme);
    linkedHwmon(0, 'mt7921_phy0', 'devices/pci0000:00/0000:00:02.2/0000:01:00.0', { temp1_input: 52000 });
    now += 30_000; // before the next scan
    await c.refresh();
    assert.deepEqual(c.latest()!.sensors, [], 'the SSD row gone until the rescan, not 52 °C as NVMe SSD');
    now += 30_000;
    await c.refresh();
    assert.deepEqual(
      c.latest()!.sensors.map((s) => [s.label, s.celsius]),
      [['Wi-Fi', 52]],
      'rescan: the new device under its own label'
    );
  });
});

/**
 * mirabar.temperature.componentSensors: 'awake' skips runtime-suspended devices (and reads them again
 * once active), 'always' reads them, 'off' neither scans nor reads. Layout of the test laptop: NVMe
 * behind a PCI function and its PCIe port, a DDR5 module on the SMBus controller, an ACPI battery.
 */
describe('mirabar.temperature.componentSensors', () => {
  const base = path.join(root, 'pm');
  const nvmeFn = 'devices/pci0000:00/0000:00:02.4/0000:02:00.0';
  const nvmePort = 'devices/pci0000:00/0000:00:02.4';
  const smbus = 'devices/pci0000:00/0000:00:14.0';
  const status = (dev: string, value: string): void => write(`${dev}/power`, { runtime_status: value }, base);
  const rows = (p: ComponentTempProvider): Array<[string, number | null]> => p.latest()!.sensors.map((s) => [s.label, s.celsius]);
  let now = 5_000_000;
  let p: ComponentTempProvider;

  before(() => {
    hwmon(0, 'nvme', `${nvmeFn}/nvme/nvme0`, { temp1_input: 35850, temp1_max: 74850, temp1_crit: 79850 }, base);
    hwmon(1, 'spd5118', `${smbus}/i2c-21/21-0050`, { temp1_input: 40250, temp1_max: 55000, temp1_crit: 85000 }, base);
    // Runtime PM disabled ('unsupported'): the class device, the I2C client, the root complex, the battery chain.
    for (const dev of [`${nvmeFn}/nvme/nvme0`, `${smbus}/i2c-21/21-0050`, 'devices/pci0000:00', 'devices/LNXSYSTM:00/PNP0C0A:00']) {
      status(dev, 'unsupported');
    }
    status(nvmeFn, 'active');
    status(nvmePort, 'active');
    status(smbus, 'active');
    // power_supply entries are links into the device tree, as in sysfs.
    const bat = 'devices/LNXSYSTM:00/PNP0C0A:00/power_supply/BAT0';
    write(bat, { type: 'Battery', temp: 305 }, base);
    status(bat, 'unsupported');
    fs.mkdirSync(path.join(base, 'class/power_supply'), { recursive: true });
    fs.symlinkSync(path.join(base, bat), path.join(base, 'class/power_supply/BAT0'));
  });

  test('awake (default): active devices read', async () => {
    // Default 'awake', everything active: read as before.
    p = new ComponentTempProvider(base, () => now);
    opened.length = 0;
    await p.refresh();
    assert.deepEqual(rows(p), [
      ['NVMe SSD', 35.85],
      ['RAM DIMM', 40.25],
      ['Battery Cell', 30.5],
    ]);
    sensorReads(base);
  });

  test('awake: suspended device skipped, row asleep with its limits', async () => {
    // The NVMe PCI function suspends: not read (neither input nor limits), row asleep with the scanned limits.
    status(nvmeFn, 'suspended');
    await p.refresh();
    const asleep = p.latest()!.sensors[0]!;
    assert.deepEqual([asleep.label, asleep.celsius, asleep.maxCelsius, asleep.critCelsius], ['NVMe SSD', null, 74.85, 79.85]);
    assert.deepEqual(sensorReads(base), ['class/hwmon/hwmon1/temp1_input', 'devices/LNXSYSTM:00/PNP0C0A:00/power_supply/BAT0/temp'], 'by canonical path');
    const tooltip = renderTemp(
      { tempCelsius: 50, sensorName: 'k10temp', sensorLabel: 'Tctl', sensors: p.latest()!.sensors },
      { config, updatedAt: '12:00:00' },
      true
    ).tooltip!;
    assert.match(tooltip.split('\n').find((l) => l.startsWith('NVMe SSD '))!, /│\s+asleep │\s+80 °C$/);
    assert.match(tooltip, /\*Asleep \(runtime-suspended\), not read so as not to wake it: NVMe SSD\.\*/);
  });

  test('awake: suspended/suspending up the chain skipped, read again once active', async () => {
    // A rescan while it sleeps keeps the sensor and its limits without touching the drive.
    now += 60_000;
    await p.refresh();
    assert.equal(p.latest()!.sensors[0]!.celsius, null);
    assert.equal(p.latest()!.sensors[0]!.critCelsius, 79.85, 'limits kept from the previous scan');
    assert.ok(!sensorReads(base).some((f) => f.startsWith('class/hwmon/hwmon0/')), 'rescan does not read the sleeping drive');

    // 'suspending' anywhere up the chain (here the PCIe port) also counts as asleep.
    status(nvmeFn, 'active');
    status(nvmePort, 'suspending');
    await p.refresh();
    assert.equal(p.latest()!.sensors[0]!.celsius, null, 'suspending port');
    // Awake again: read again.
    status(nvmePort, 'active');
    write('class/hwmon/hwmon0', { temp1_input: 36850 }, base);
    await p.refresh();
    assert.deepEqual(rows(p)[0], ['NVMe SSD', 36.85]);
    assert.ok(sensorReads(base).includes('class/hwmon/hwmon0/temp1_input'));
  });

  test('awake: asleep at scan, limits read once awake', async () => {
    // A device asleep at the first scan: listed without limits, which are read by the first awake pass.
    status(smbus, 'suspended');
    const fresh = new ComponentTempProvider(base, () => now);
    await fresh.refresh();
    const dimm = fresh.latest()!.sensors[1]!;
    assert.deepEqual([dimm.label, dimm.celsius, dimm.maxCelsius], ['RAM DIMM', null, undefined]);
    assert.ok(!sensorReads(base).some((f) => f.startsWith('class/hwmon/hwmon1/')), 'DIMM not read at scan');
    status(smbus, 'active');
    await fresh.refresh();
    const dimmAwake = fresh.latest()!.sensors[1]!;
    assert.deepEqual([dimmAwake.celsius, dimmAwake.maxCelsius, dimmAwake.critCelsius], [40.25, 55, 85]);
  });

  test('always: suspended device read', async () => {
    // 'always': the suspended drive is read anyway.
    status(nvmeFn, 'suspended');
    p.setMode('always');
    assert.equal(p.latest()!.sensors[0]!.celsius, 36.85, 'readings kept when switching awake -> always');
    await p.refresh();
    assert.deepEqual(rows(p)[0], ['NVMe SSD', 36.85]);
    assert.ok(sensorReads(base).includes('class/hwmon/hwmon0/temp1_input'));
  });

  test('off: no scan, no reads, no rows; back on rescans', async () => {
    // 'off': no readings, no scan, no reads; a pass running when it is set is dropped.
    const running = p.refresh();
    p.setMode('off');
    await running;
    assert.equal(p.latest(), null, 'pass started before off is dropped');
    opened.length = 0;
    now += 60_000;
    await p.refresh();
    assert.equal(p.latest(), null);
    assert.equal(p.busy, false);
    assert.deepEqual(opened, [], 'off: nothing opened (no scan, no reads)');
    // Back on: scanned again at the next pass.
    p.setMode('awake');
    await p.refresh();
    assert.deepEqual(rows(p), [
      ['NVMe SSD', null],
      ['RAM DIMM', 40.25],
      ['Battery Cell', 30.5],
    ]);
  });
});
