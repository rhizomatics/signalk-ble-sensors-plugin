"use strict";

// Property tests: what must hold for any reading, name or order of
// advertisements, checked with generated ones. The encoders are written from
// each format's documentation, not from the decoders:
//   SwitchBot  OpenWonderLabs/SwitchBotAPI-BLE devicetypes/meter.md
//   RuuviTag   docs.ruuvi.com, data format 5 (RAWv2)
//   Xiaomi     pvvx/ATC_MiThermometer and atc1441/ATC_MiThermometer READMEs
//   Govee      Bluetooth-Devices/govee-ble

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fc = require("fast-check");
const { normalizeAdvertisement } = require("../lib/ble-advertisement");
const { identifySensorType, decodeSensor } = require("../lib/sensor-types");
const { FIELD_PATHS, resolvePath } = require("../lib/path-mapper");
const SensorManager = require("../lib/sensor-manager");

// fast-check returns a promise: a check that isn't awaited can't fail its test.
// The seed is fixed so that CI runs the same cases every time.
const check = (arb, predicate, examples = []) =>
  fc.assert(fc.property(arb, predicate), { seed: 20261229, numRuns: 300, examples: examples.map((e) => [e]) });

const int = (min, max) => fc.integer({ min, max });
const byte = int(0, 255);
const bytes = (minLength, maxLength = minLength) => fc.uint8Array({ minLength, maxLength }).map((b) => Buffer.from(b));
const orMissing = (arb) => fc.option(arb, { nil: undefined });

const SWITCHBOT = 0x0969;
const RUUVI = 0x0499;
const GOVEE = 0xec88;
const FD3D = "0000fd3d-0000-1000-8000-00805f9b34fb";
const ENVIRONMENTAL_SENSING = "0000181a-0000-1000-8000-00805f9b34fb";
const MAC = Buffer.from("c1c2c3c4c5c6", "hex");

// An advertisement as the server's BLE Manager API delivers it
function rawAdv({ name, manufacturer = {}, service = {} }) {
  const hex = (o) => Object.fromEntries(Object.entries(o).map(([k, b]) => [k, Buffer.from(b).toString("hex")]));
  const mac = MAC.toString("hex").toUpperCase().match(/../g).join(":");
  return { mac, name, rssi: -60, manufacturerData: hex(manufacturer), serviceData: hex(service) };
}

function read(raw) {
  const adv = normalizeAdvertisement(raw);
  const type = identifySensorType(adv);
  return type && { id: type.id, ...decodeSensor(type, adv) };
}

function assertReading(raw, expected) {
  const actual = read(raw);
  assert.ok(actual, "not recognised");
  for (const [key, value] of Object.entries(expected)) {
    if (value === undefined) assert.equal(actual[key], undefined, key);
    else assert.ok(Math.abs(actual[key] - value) < 1e-6, `${key}: expected ${value}, got ${actual[key]}`);
  }
}
const kelvin = (celsius) => 273.15 + celsius;

const switchbotReading = fc.record({
  tenths: int(-1279, 1279),
  humidity: int(1, 99), // 0% with 0 C means no reading
  battery: int(0, 100),
  alerts: int(0, 15),
  fahrenheitDisplay: fc.boolean(),
  batteryFlag: fc.boolean(),
  counter: byte,
  status: byte,
});
function switchbotAdv(model, r) {
  const magnitude = Math.abs(r.tenths);
  const climate = [
    (r.alerts << 4) | (magnitude % 10),
    (r.tenths >= 0 ? 0x80 : 0) | Math.trunc(magnitude / 10),
    (r.fahrenheitDisplay ? 0x80 : 0) | r.humidity,
  ];
  const outdoor = model === "w";
  const service = [model.charCodeAt(0), 0, (r.batteryFlag ? 0x80 : 0) | r.battery, ...(outdoor ? [] : climate)];
  const manufacturer = [...MAC, r.counter, r.status, ...climate, ...(outdoor ? [0] : [])];
  return rawAdv({ manufacturer: { [SWITCHBOT]: manufacturer }, service: { [FD3D]: service } });
}

test("a reading in the documented format is decoded to what was encoded", async (t) => {
  await t.test("SwitchBot Meter, Meter Plus and Indoor/Outdoor Thermo-Hygrometer", async () => {
    await check(fc.tuple(fc.constantFrom("T", "t", "i", "w"), switchbotReading), ([model, r]) =>
      assertReading(switchbotAdv(model, r), {
        temp: kelvin(r.tenths / 10),
        humidity: r.humidity / 100,
        battStrength: r.battery / 100,
      }),
    );
  });

  await t.test("RuuviTag, with any field marked not available", async () => {
    const reading = fc.record({
      temp: orMissing(int(-32767, 32767)), // 0.005 C
      humidity: orMissing(int(0, 65534)), // 0.0025 %, over 100% included
      pressure: orMissing(int(50000, 115534)),
      millivolts: orMissing(int(1600, 3646)),
      motion: orMissing(int(0, 254)),
    });
    await check(reading, (r) => {
      const buf = Buffer.alloc(24);
      buf[0] = 5;
      buf.writeInt16BE(r.temp ?? -0x8000, 1);
      buf.writeUInt16BE(r.humidity ?? 0xffff, 3);
      buf.writeUInt16BE(r.pressure === undefined ? 0xffff : r.pressure - 50000, 5);
      buf.writeUInt16BE(((r.millivolts === undefined ? 2047 : r.millivolts - 1600) << 5) | 22, 13);
      buf[15] = r.motion ?? 255;
      assertReading(rawAdv({ manufacturer: { [RUUVI]: buf } }), {
        temp: r.temp === undefined ? undefined : kelvin(r.temp * 0.005),
        humidity: r.humidity === undefined ? undefined : r.humidity / 40000,
        pressure: r.pressure,
        battVoltage: r.millivolts === undefined ? undefined : r.millivolts / 1000,
        motionCounter: r.motion,
      });
    });
  });

  await t.test("Xiaomi, in the pvvx and atc1441 formats", async () => {
    const reading = fc.tuple(int(-400, 1250), int(0, 100), int(1800, 3600), int(0, 100));
    await check(reading, ([tenths, humidity, millivolts, battery]) => {
      const pvvx = Buffer.alloc(15);
      pvvx.writeInt16LE(tenths * 10, 6);
      pvvx.writeUInt16LE(humidity * 100, 8);
      pvvx.writeUInt16LE(millivolts, 10);
      pvvx[12] = battery;
      const atc1441 = Buffer.alloc(13);
      atc1441.writeInt16BE(tenths, 6);
      atc1441.set([humidity, battery], 8);
      atc1441.writeUInt16BE(millivolts, 10);
      for (const payload of [pvvx, atc1441]) {
        assertReading(rawAdv({ name: "ATC_C4C5C6", service: { [ENVIRONMENTAL_SENSING]: payload } }), {
          temp: kelvin(tenths / 10),
          humidity: humidity / 100,
          battVoltage: millivolts / 1000,
          battStrength: battery / 100,
        });
      }
    });
  });

  await t.test("Govee H5075, leaving out the climate when its sensor failed", async () => {
    const reading = fc.tuple(int(-400, 1000), int(0, 999), int(0, 100), fc.boolean());
    await check(reading, ([tenths, humidity, battery, failed]) => {
      const buf = Buffer.alloc(6);
      buf.writeUIntBE((tenths < 0 ? 0x800000 : 0) | (Math.abs(tenths) * 1000 + humidity), 1, 3);
      buf[4] = (failed ? 0x80 : 0) | battery;
      assertReading(rawAdv({ name: "GVH5075_C5C6", manufacturer: { [GOVEE]: buf } }), {
        temp: failed ? undefined : kelvin(tenths / 10),
        humidity: failed ? undefined : humidity / 1000,
        battStrength: battery / 100,
      });
    });
  });
});

test("any bytes at all give a possible reading or none, without throwing", async () => {
  const data = (keys) => fc.dictionary(fc.constantFrom(...keys), bytes(0, 30), { noNullPrototype: true });
  const anyAdv = fc.record({
    name: fc.constantFrom(undefined, "ATC_C4C5C6", "Govee_H5074_C5C6", "GVH5075_C5C6"),
    manufacturer: data([SWITCHBOT, RUUVI, GOVEE].map(String)),
    service: data([FD3D, ENVIRONMENTAL_SENSING]),
  });
  // Purely random bytes are rarely recognised, so also ones with the right start and length
  const recognised = fc.oneof(
    bytes(6).map((b) => ({ manufacturer: { [SWITCHBOT]: [...MAC, ...b] } })),
    bytes(5).map((b) => ({ service: { [FD3D]: [0x69, ...b] } })),
    bytes(13, 15).map((b) => ({ name: "ATC_C4C5C6", service: { [ENVIRONMENTAL_SENSING]: b } })),
    fc
      .tuple(fc.constantFrom("Govee_H5074_C5C6", "GVH5075_C5C6"), bytes(7))
      .map(([name, b]) => ({ name, manufacturer: { [GOVEE]: b } })),
  );
  await check(fc.oneof(anyAdv, recognised), (parts) => {
    const reading = read(rawAdv(parts)) ?? {};
    if (reading.temp !== undefined) assert.ok(reading.temp > 0, `temp ${reading.temp}`);
    const ratios = reading.id === "ruuvitag" ? ["battStrength"] : ["battStrength", "humidity"];
    for (const key of ratios) {
      if (reading[key] !== undefined) assert.ok(reading[key] >= 0 && reading[key] <= 1, `${key} ${reading[key]}`);
    }
  });
});

test("any name and zone give paths with no empty or illegal part", async () => {
  const label = fc.oneof(fc.string(), fc.string({ unit: "grapheme" }));
  await check(
    label,
    (text) => {
      assert.match(resolvePath(FIELD_PATHS.rssi.path, { name: text }), /^sensors\.[\w-]+\.RSSI$/);
      assert.match(resolvePath(FIELD_PATHS.temp.path, { zone: text }), /^environment(\.[\w-]+)+\.temperature$/);
    },
    ["冷蔵庫", "_", "..", "inside.Kühlschrank"],
  );
});

test("whatever each advertisement leaves out, units come before values and the odd one doesn't move paths", async () => {
  const step = fc.record({ named: fc.boolean(), battery: fc.boolean(), readings: fc.boolean() });
  // Fewer steps than it takes for a changed name to count
  await check(fc.array(step, { minLength: 1, maxLength: 9 }), (steps) => {
    const described = new Set();
    const ids = new Set();
    let deliver;
    const app = {
      bleApi: { onAdvertisement: (_id, callback) => ((deliver = callback), () => {}) },
      handleMessage: (_id, { updates }) => {
        for (const { path } of updates.flatMap((u) => u.meta ?? [])) described.add(path);
        for (const { path } of updates.flatMap((u) => u.values ?? [])) {
          assert.ok(described.has(path), `no units for ${path}`);
          if (path.startsWith("sensors.")) ids.add(path.split(".")[1]);
        }
      },
    };
    const manager = new SensorManager(app, "test", () => {});
    manager.configure({ sensors: [{ mac: rawAdv({}).mac, zone: "deck" }] });
    manager.start();
    for (const { named, battery, readings } of steps) {
      deliver(
        rawAdv({
          name: named ? "WoSensor" : undefined,
          manufacturer: readings ? { [SWITCHBOT]: [...MAC, 0, 0, 5, 0x94, 50, 0] } : {},
          service: battery ? { [FD3D]: [0x77, 0, 90] } : {},
        }),
      );
    }
    manager.stop();
    assert.ok(ids.size <= 1, `published under ${[...ids].join(" and ")}`);
  });
});
