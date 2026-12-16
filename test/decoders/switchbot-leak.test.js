"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const leak = require("../../lib/decoders/switchbot-leak");

const MANUFACTURER_ID = 0x0969;
const SERVICE_DATA_UUID = "0000fd3d-0000-1000-8000-00805f9b34fb";
const MAC = [0xcc, 0x53, 0x83, 0x86, 0x2c, 0x57];

function buildMfr({ battery = 90, lowBattery = false, leaking = false, tampered = false, length = 13 } = {}) {
  const md = Buffer.alloc(length);
  Buffer.from(MAC).copy(md, 0);
  md[7] = (lowBattery ? 0x80 : 0) | (battery & 0x7f);
  md[8] = (leaking ? 0x01 : 0) | (tampered ? 0x02 : 0);
  return md;
}

function adv({ model = 0x26, md = buildMfr(), sd } = {}) {
  return {
    mac: "CC:53:83:86:2C:57",
    name: "",
    manufacturerData: new Map(md ? [[MANUFACTURER_ID, md]] : []),
    serviceData: new Map([[SERVICE_DATA_UUID, sd ?? Buffer.from([model, 0x00, 0x5a])]]),
  };
}

test("switchbot-leak identify", async (t) => {
  await t.test("true for service-data model '&' (0x26)", () => {
    assert.equal(leak.identify(adv()), true);
  });

  await t.test("true for the alternate 0x06 model byte, and with the encrypted bit set", () => {
    assert.equal(leak.identify(adv({ model: 0x06 })), true);
    assert.equal(leak.identify(adv({ model: 0x26 | 0x80 })), true);
  });

  await t.test("false for other SwitchBot models", () => {
    assert.equal(leak.identify(adv({ model: 0x69 })), false);
    assert.equal(leak.identify(adv({ model: 0x54 })), false);
  });

  await t.test("false without manufacturer data or when it's too short", () => {
    assert.equal(leak.identify(adv({ md: null })), false);
    assert.equal(leak.identify(adv({ md: buildMfr({ length: 8 }) })), false);
  });

  await t.test("false without service data", () => {
    const a = adv();
    a.serviceData = new Map();
    assert.equal(leak.identify(a), false);
  });
});

test("switchbot-leak decode", async (t) => {
  await t.test("dry, untampered, with battery", () => {
    assert.deepEqual(leak.decode(adv({ md: buildMfr({ battery: 87 }) })), {
      leak: false,
      tampered: false,
      battStrength: 0.87,
    });
  });

  await t.test("leak and tamper flags", () => {
    const values = leak.decode(adv({ md: buildMfr({ leaking: true, tampered: true }) }));
    assert.equal(values.leak, true);
    assert.equal(values.tampered, true);
  });

  await t.test("low-battery flag bit is not part of the battery value", () => {
    assert.equal(leak.decode(adv({ md: buildMfr({ battery: 15, lowBattery: true }) })).battStrength, 0.15);
  });
});
