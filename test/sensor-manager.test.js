"use strict";

const { test, mock } = require("node:test");
const assert = require("node:assert/strict");
const SensorManager = require("../lib/sensor-manager");

const MINUTE = 60_000;
const FD3D = "0000fd3d-0000-1000-8000-00805f9b34fb";
const MAC = "AA:BB:CC:DD:EE:FF";

// pySwitchbot's captured Indoor/Outdoor Thermo-Hygrometer, Keypad and leak
// detector, and govee-ble's H5075 (see captured-adverts.test.js)
const METER = { manufacturerData: { 2409: "aabbccddeeffe00f06983500" } };
const METER_BATTERY = { serviceData: { [FD3D]: "7700e4" } };
const KEYPAD = { mac: "EB:13:02:E6:23:0F", manufacturerData: { 2409: "eb1302e6230f8f6400000000" } };
const LEAK = { manufacturerData: { 2409: "c43430374c7a184e98675e94513c0500000000" } };
const GOVEE = { manufacturerData: { 60552: "00034db26400" } };

// A manager with a fake server and clock. hear() returns what was published
// because of one advertisement: { values, meta }, each by path.
function setUp(t, sensor = {}) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  t.after(() => mock.timers.reset());
  let deliver;
  let updates = [];
  const app = {
    bleApi: { onAdvertisement: (_id, callback) => ((deliver = callback), () => {}) },
    handleMessage: (_id, delta) => updates.push(...delta.updates),
  };
  const manager = new SensorManager(app, "test", () => {});
  manager.configure({ sensors: [{ mac: MAC, zone: "deck", ...sensor }] });
  manager.start();
  const published = (action) => {
    updates = [];
    action();
    const byPath = (key) => Object.fromEntries(updates.flatMap((u) => u[key] ?? []).map((v) => [v.path, v.value]));
    return { values: byPath("values"), meta: byPath("meta") };
  };
  return {
    manager,
    hear: (...parts) => published(() => deliver(Object.assign({ mac: MAC, rssi: -60 }, ...parts))),
    wait: (ms) => published(() => mock.timers.tick(ms)),
  };
}
const repeat = (n, action) => Array.from({ length: n }, action);
const sensorPath = ({ values }) => Object.keys(values).find((path) => path.endsWith(".reachable"));

test("units and zones are published for a value first heard in a later advertisement, once", (t) => {
  const { hear } = setUp(t, { name: "Deck" });
  assert.equal(hear(METER).meta["environment.deck.temperature"].units, "K");
  const later = hear(METER, METER_BATTERY);
  assert.deepEqual(Object.keys(later.meta), ["sensors.deck.battery.strength"]);
  assert.equal(later.meta["sensors.deck.battery.strength"].zones.length, 2);
  assert.deepEqual(hear(METER, METER_BATTERY).meta, {});
});

test("paths of a sensor with no name override", async (t) => {
  const named = { name: "WoSensor" };

  await t.test("are its advertised name's when it always gives one", (t) => {
    const { hear } = setUp(t);
    for (const adv of repeat(30, () => hear(METER, named))) assert.equal(sensorPath(adv), "sensors.wosensor.reachable");
  });
  await t.test("are its type's when it never gives one", (t) => {
    const { hear } = setUp(t);
    for (const adv of repeat(30, () => hear(METER))) assert.equal(sensorPath(adv), "sensors.switchbot_meter.reachable");
  });

  await t.test("don't move for the odd advertisement with or without a name", (t) => {
    const { hear, wait } = setUp(t);
    hear(METER, named);
    assert.equal(sensorPath(hear(METER)), "sensors.wosensor.reachable");
    assert.equal(sensorPath(hear(METER, named)), "sensors.wosensor.reachable");
    hear(METER);
    assert.deepEqual(wait(5 * MINUTE).values, { "sensors.wosensor.reachable": false });
  });

  // The server's local provider gives a name only when it changes, so this is
  // where such a sensor has always been published
  await t.test("settle on its type's when the name is only given at first", (t) => {
    const { hear } = setUp(t);
    hear(METER, named);
    const paths = repeat(30, () => sensorPath(hear(METER)));
    assert.equal(paths.at(-1), "sensors.switchbot_meter.reachable");
    assert.equal(new Set(paths.slice(10)).size, 1);
  });
});

test("advertisements holding only what changed", async (t) => {
  await t.test("a sensor known by its name is still read once the name stops coming", (t) => {
    const { hear } = setUp(t);
    hear(GOVEE, { name: "GVH5075_DBF8" });
    for (const adv of repeat(30, () => hear(GOVEE))) {
      assert.equal(adv.values["environment.deck.relativeHumidity"], 0.498);
      assert.equal(sensorPath(adv), "sensors.gvh5075_dbf8.reachable");
    }
  });

  await t.test("a name can come after the readings, on its own", (t) => {
    const { hear } = setUp(t);
    assert.deepEqual(hear(GOVEE).values, {});
    assert.deepEqual(hear({ name: "GVH5075_DBF8" }).values, {});
    assert.equal(hear(GOVEE).values["environment.deck.relativeHumidity"], 0.498);
  });

  await t.test("a leak detector's service data and manufacturer data can come separately", (t) => {
    const { hear } = setUp(t, { name: "Bilge" });
    hear({ serviceData: { [FD3D]: "26004e" } });
    assert.equal(hear(LEAK).values["sensors.bilge.waterLeak"], false);
  });

  await t.test("nothing is published again when only the signal strength changed", (t) => {
    const { hear } = setUp(t);
    hear(METER);
    assert.deepEqual(hear({}).values, {});
  });

  await t.test("readings from before a gap in contact aren't published again", (t) => {
    const { hear, wait } = setUp(t);
    hear(METER, METER_BATTERY);
    wait(6 * MINUTE);
    assert.deepEqual(hear(METER_BATTERY).values, {});
  });
});

test("a device taken for a thermometer is dropped from the list once its service data says otherwise", (t) => {
  const { manager, hear } = setUp(t);
  hear(KEYPAD);
  assert.equal(manager.getRecognizedDevices().length, 1);
  hear({ mac: KEYPAD.mac, serviceData: { [FD3D]: "790064" } });
  hear(KEYPAD);
  assert.deepEqual(manager.getRecognizedDevices(), []);
});

test("only the last 1000 devices are remembered", (t) => {
  const { manager, hear } = setUp(t);
  for (let i = 0; i < 1100; i++) hear(METER, { mac: `phone ${i}` });
  assert.equal(manager._remembered.size, 1000);
});
