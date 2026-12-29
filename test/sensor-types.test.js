"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { identifySensorType, decodeSensor, decoders } = require("../lib/sensor-types");

test("identifySensorType", async (t) => {
  await t.test("registers every bundled decoder", () => {
    const ids = decoders.map((d) => d.id).sort();
    assert.deepEqual(ids, [
      "govee",
      "ruuvitag",
      "switchbot-leak",
      "switchbot-meter-plus",
      "switchbot-th",
      "xiaomi-atc",
    ]);
  });

  await t.test("returns null for an advertisement with no manufacturer or service data (RSSI-only)", () => {
    const adv = { name: "Unknown Device", manufacturerData: new Map(), serviceData: new Map(), serviceUuids: [] };
    assert.equal(identifySensorType(adv), null);
  });

  await t.test("returns the RuuviTag decoder for a format-5 RuuviTag advertisement", () => {
    const buf = Buffer.alloc(24);
    buf[0] = 5;
    const adv = { name: "", manufacturerData: new Map([[0x0499, buf]]), serviceData: new Map(), serviceUuids: [] };
    assert.equal(identifySensorType(adv).id, "ruuvitag");
  });

  await t.test("only ruuvitag declares providesPressure (the outsidePressureSource dropdown's filter)", () => {
    const providers = decoders.filter((d) => d.providesPressure).map((d) => d.id);
    assert.deepEqual(providers, ["ruuvitag"]);
  });

  await t.test("claims a MAC-prefixed 12-byte leak detector payload as switchbot-leak, not switchbot-th", () => {
    const md = Buffer.from([0xcc, 0x53, 0x83, 0x86, 0x2c, 0x57, 0, 90, 1, 0, 0, 0]);
    const adv = {
      mac: "CC:53:83:86:2C:57",
      name: "",
      manufacturerData: new Map([[0x0969, md]]),
      serviceData: new Map([["0000fd3d-0000-1000-8000-00805f9b34fb", Buffer.from([0x26, 0, 90])]]),
      serviceUuids: [],
    };
    assert.equal(identifySensorType(adv).id, "switchbot-leak");
  });

  await t.test("distinguishes SwitchBot Meter from Meter Plus by model byte", () => {
    const th = {
      name: "",
      manufacturerData: new Map([[0x0969, Buffer.from([0x77, ...Array(11).fill(0)])]]),
      serviceData: new Map(),
      serviceUuids: [],
    };
    assert.equal(identifySensorType(th).id, "switchbot-th");

    const meterPlus = {
      name: "",
      manufacturerData: new Map([[0x0969, Buffer.from([0x69])]]),
      serviceData: new Map([["0000fd3d-0000-1000-8000-00805f9b34fb", Buffer.alloc(6)]]),
      serviceUuids: [],
    };
    assert.equal(identifySensorType(meterPlus).id, "switchbot-meter-plus");
  });
});

test("decodeSensor", async (t) => {
  const decoded = (values, extra) => decodeSensor({ decode: () => values, ...extra }, {});

  await t.test("leaves out values that can't be true, and keeps the rest", () => {
    assert.deepEqual(decoded({ temp: -1, humidity: 1.27, battStrength: 0.9 }), { battStrength: 0.9 });
    assert.deepEqual(decoded({ temp: 280, humidity: 1, battStrength: 1.27 }), { temp: 280, humidity: 1 });
    assert.deepEqual(decoded({ leak: false }), { leak: false });
  });

  await t.test("keeps humidity over 100% from a sensor documented to send it", () => {
    assert.deepEqual(decoded({ humidity: 1.2 }, { humidityOver100: true }), { humidity: 1.2 });
    assert.equal(decoders.find((d) => d.id === "ruuvitag").humidityOver100, true);
  });
});
