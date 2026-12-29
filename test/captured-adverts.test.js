"use strict";

// Real advertisements captured by other projects, as the server's BLE Manager
// API would deliver them, through identification and decoding:
//   pySwitchbot  https://github.com/sblibs/pySwitchbot tests/test_adv_parser.py
//   HA SwitchBot https://github.com/home-assistant/core tests/components/switchbot/__init__.py
//   govee-ble    https://github.com/Bluetooth-Devices/govee-ble tests/test_parser.py
// The first two replaced most addresses; here each has the one in its data.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalizeAdvertisement } = require("../lib/ble-advertisement");
const { identifySensorType, decodeSensor } = require("../lib/sensor-types");

const SWITCHBOT = 0x0969;
const GOVEE = 0xec88;

function read({ name, company, md, sd }) {
  const adv = normalizeAdvertisement({
    mac: company === SWITCHBOT && md ? md.slice(0, 12).match(/../g).join(":") : "A4:C1:38:DD:DB:F8",
    name,
    rssi: -60,
    manufacturerData: md && { [company]: md },
    serviceData: sd && { "0000fd3d-0000-1000-8000-00805f9b34fb": sd },
  });
  const type = identifySensorType(adv);
  if (!type) return null;
  const values = decodeSensor(type, adv);
  for (const [tag, value] of Object.entries(values)) values[tag] = Math.round(value * 1000) / 1000;
  return { type: type.id, ...values };
}
const switchbot = (md, sd) => read({ company: SWITCHBOT, md, sd });
const govee = (name, md) => read({ name, company: GOVEE, md });

test("captured SwitchBot advertisements", async (t) => {
  await t.test("Meter, with 11 bytes of manufacturer data (HA SwitchBot, pySwitchbot)", () => {
    assert.deepEqual(switchbot("da2c1eb1864175030096ac", "5400640096ac"), {
      type: "switchbot-th",
      temp: 295.15, // 22.0 C
      humidity: 0.44, // display set to Fahrenheit
      battStrength: 1,
    });
    const expected = { type: "switchbot-th", temp: 297.75, humidity: 0.53, battStrength: 1 }; // 24.6 C
    assert.deepEqual(switchbot("d7c17d5deb43de03069835", "5400e4069835"), expected);
    assert.deepEqual(switchbot(undefined, "5400e4069835"), expected, "service data alone");
  });

  await t.test("Meter with nothing measured yet (pySwitchbot)", () => {
    assert.deepEqual(switchbot(undefined, "540000000000"), { type: "switchbot-th" });
    assert.deepEqual(switchbot(undefined, "540050000000"), { type: "switchbot-th", battStrength: 0.8 });
  });

  // No capture of a Meter Plus was found: this is the Meter's, with the model
  // changed to "i", as pySwitchbot parses both the same way.
  await t.test("Meter Plus, by its documented format", () => {
    const expected = { type: "switchbot-meter-plus", temp: 297.75, humidity: 0.53, battStrength: 1 };
    assert.deepEqual(switchbot("d7c17d5deb43de03069835", "6900e4069835"), expected);
  });

  await t.test("Indoor/Outdoor Thermo-Hygrometer, with and without service data (pySwitchbot)", () => {
    const expected = { type: "switchbot-th", temp: 297.75, humidity: 0.53 };
    assert.deepEqual(switchbot("aabbccddeeffe00f06983500", "7700e4"), { ...expected, battStrength: 1 });
    assert.deepEqual(switchbot("aabbccddeeffe00f06983500"), expected);
  });

  await t.test("a Keypad or Curtain with 12 bytes of manufacturer data isn't a thermometer (pySwitchbot)", () => {
    assert.equal(switchbot("eb1302e6230f8f6400000000", "790064"), null);
    // Its manufacturer data and service data are from two captures
    assert.equal(switchbot("e7ab46ac8f927c0f00110400", "63c058001104"), null);
  });
});

test("captured Govee advertisements (govee-ble)", async (t) => {
  await t.test("H5074", () => {
    assert.deepEqual(govee("Govee_H5074_5FF4", "00e609bc126402"), {
      type: "govee",
      temp: 298.49, // 25.34 C
      humidity: 0.48, // 47.96%
      battStrength: 1,
    });
  });

  await t.test("H5075, by the name it advertises", () => {
    assert.deepEqual(govee("GVH5075_DBF8", "00034db26400"), {
      type: "govee",
      temp: 294.75, // 21.6 C
      humidity: 0.498,
      battStrength: 1,
    });
    // With an iBeacon advertisement run on to the end
    assert.deepEqual(govee("GVH5075_2762", "000341c264004c000215494e54454c4c495f524f434b535f48575075f2ff0c"), {
      type: "govee",
      temp: 294.45, // 21.3 C
      humidity: 0.442,
      battStrength: 1,
    });
  });

  await t.test("H5075 readings far out of its range are left out, and the battery kept", () => {
    assert.deepEqual(govee("GVH5075_2762", "00bc00043e27"), { type: "govee", battStrength: 0.62 }); // -393.2 C
    assert.deepEqual(govee("GVH5075_2762", "004a00283b00"), { type: "govee", battStrength: 0.59 }); // 484.9 C
  });
});
