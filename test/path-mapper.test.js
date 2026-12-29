"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  resolvePath,
  sensorId,
  sanitize,
  sanitizeZone,
  buildDelta,
  buildMetaDelta,
  resolveBatteryZones,
  buildBatteryAlertClearDelta,
  FIELD_PATHS,
} = require("../lib/path-mapper");

test("sanitize", async (t) => {
  await t.test("replaces non-alphanumeric runs with a single underscore and trims edges", () => {
    assert.equal(sanitize("My Cabin!! Sensor"), "My_Cabin_Sensor");
    assert.equal(sanitize("  leading and trailing  "), "leading_and_trailing");
  });
});

test("sensorId", async (t) => {
  await t.test("sanitizes and lowercases the name", () => {
    assert.equal(sensorId("Cabin Fridge"), "cabin_fridge");
  });

  await t.test("falls back to 'sensor' when no name is given", () => {
    assert.equal(sensorId(""), "sensor");
  });

  await t.test("falls back to 'sensor' when the name has no ASCII letters or digits", () => {
    assert.equal(sensorId("冷蔵庫"), "sensor");
    assert.equal(sensorId(" "), "sensor");
  });
});

test("sanitizeZone", async (t) => {
  await t.test("sanitizes a plain zone", () => {
    assert.equal(sanitizeZone("engine room"), "engine_room");
  });

  await t.test("keeps dots as nested path segments", () => {
    assert.equal(sanitizeZone("inside.mainCabin"), "inside.mainCabin");
  });

  await t.test("sanitizes each dot-separated segment independently", () => {
    assert.equal(sanitizeZone("inside!.main cabin"), "inside.main_cabin");
  });

  await t.test("drops empty segments from consecutive or stray dots", () => {
    assert.equal(sanitizeZone(".inside..cabin."), "inside.cabin");
  });

  await t.test("defaults to 'unknown' when not provided or empty after sanitizing", () => {
    assert.equal(sanitizeZone(""), "unknown");
    assert.equal(sanitizeZone("..."), "unknown");
  });
});

test("resolvePath", async (t) => {
  await t.test("substitutes {zone}", () => {
    assert.equal(
      resolvePath(FIELD_PATHS.temp.path, { zone: "engine room", name: "Sensor" }),
      "environment.engine_room.temperature",
    );
  });

  await t.test("nests dotted zones", () => {
    assert.equal(
      resolvePath(FIELD_PATHS.temp.path, { zone: "inside.mainCabin", name: "Sensor" }),
      "environment.inside.mainCabin.temperature",
    );
  });

  await t.test("defaults zone to 'unknown' when not provided", () => {
    assert.equal(resolvePath(FIELD_PATHS.temp.path, { name: "Sensor" }), "environment.unknown.temperature");
  });

  await t.test("substitutes {sensorId}", () => {
    assert.equal(resolvePath(FIELD_PATHS.battStrength.path, { name: "Cabin" }), "sensors.cabin.battery.strength");
  });
});

test("buildDelta", async (t) => {
  const base = { name: "Cabin", zone: "cabin", source: "test.ruuvitag" };

  await t.test("builds a values array from known tags", () => {
    const delta = buildDelta({ ...base, values: { temp: 295.15, humidity: 0.5 } });
    assert.equal(delta.updates.length, 1);
    assert.equal(delta.updates[0].$source, "test.ruuvitag");
    assert.deepEqual(delta.updates[0].values, [
      { path: "environment.cabin.temperature", value: 295.15 },
      { path: "environment.cabin.relativeHumidity", value: 0.5 },
    ]);
  });

  await t.test("drops tags with no known path mapping", () => {
    const delta = buildDelta({ ...base, values: { temp: 295.15, unknownTag: 42 } });
    assert.equal(delta.updates[0].values.length, 1);
  });

  await t.test("drops null, undefined, and NaN values", () => {
    const delta = buildDelta({
      ...base,
      values: { temp: 295.15, humidity: null, pressure: undefined, battVoltage: NaN },
    });
    assert.equal(delta.updates[0].values.length, 1);
  });

  await t.test("a leak also raises an alarm notification, cleared to normal when dry", () => {
    const wet = buildDelta({ ...base, name: "Bilge", values: { leak: true, tampered: false } });
    assert.deepEqual(wet.updates[0].values, [
      { path: "sensors.bilge.waterLeak", value: true },
      {
        path: "notifications.sensors.bilge.waterLeak",
        value: { state: "alarm", method: ["visual", "sound"], message: "Water leak detected" },
      },
      { path: "sensors.bilge.tampered", value: false },
    ]);

    const dry = buildDelta({ ...base, name: "Bilge", values: { leak: false } });
    assert.deepEqual(dry.updates[0].values[1], {
      path: "notifications.sensors.bilge.waterLeak",
      value: { state: "normal", method: [], message: "Water leak detected" },
    });
  });

  await t.test("returns null when nothing survives filtering", () => {
    assert.equal(buildDelta({ ...base, values: { unknownTag: 1 } }), null);
  });

  await t.test("passes boolean values (e.g. reachable) through unfiltered", () => {
    const delta = buildDelta({ ...base, values: { reachable: false } });
    assert.deepEqual(delta.updates[0].values, [{ path: "sensors.cabin.reachable", value: false }]);
  });
});

test("buildMetaDelta", async (t) => {
  const base = { name: "Cabin", zone: "cabin", source: "test.ruuvitag" };

  await t.test("builds units/description meta for known tags", () => {
    const meta = buildMetaDelta({ ...base, values: { temp: 295.15, humidity: 0.5 } });
    assert.equal(meta.updates.length, 1);
    assert.equal(meta.updates[0].$source, "test.ruuvitag");
    assert.deepEqual(meta.updates[0].meta, [
      { path: "environment.cabin.temperature", value: { units: "K", description: "Zone's current temperature" } },
      {
        path: "environment.cabin.relativeHumidity",
        value: { units: "ratio", description: "Zone's current relative humidity" },
      },
    ]);
  });

  await t.test("includes zones for fields that declare them (e.g. battStrength)", () => {
    const meta = buildMetaDelta({ ...base, values: { battStrength: 0.8 } });
    assert.deepEqual(meta.updates[0].meta[0].value.zones, FIELD_PATHS.battStrength.zones);
  });

  await t.test("omits units for fields with none (e.g. reachable)", () => {
    const meta = buildMetaDelta({ ...base, values: { reachable: true } });
    assert.deepEqual(meta.updates[0].meta, [
      {
        path: "sensors.cabin.reachable",
        value: { description: "Whether the sensor is currently in Bluetooth contact" },
      },
    ]);
  });

  await t.test("drops tags with no known path mapping", () => {
    const meta = buildMetaDelta({ ...base, values: { unknownTag: 42 } });
    assert.equal(meta, null);
  });
});

test("resolveBatteryZones", async (t) => {
  const defaults = FIELD_PATHS.battStrength.zones;

  await t.test("uses the default zones when unset or default", () => {
    assert.deepEqual(resolveBatteryZones(), { zones: defaults });
    assert.deepEqual(resolveBatteryZones({ batteryAlerts: "default", batteryLow: 0.2 }), { zones: defaults });
    assert.deepEqual(
      defaults.map(({ lower, upper, state }) => [lower, upper, state]),
      [
        [0.3, 0.5, "alert"],
        [0, 0.3, "warn"],
      ],
    );
  });

  await t.test("returns null zones when disabled", () => {
    assert.deepEqual(resolveBatteryZones({ batteryAlerts: "disabled" }), { zones: null });
  });

  await t.test("builds zones from custom thresholds", () => {
    const { zones, error } = resolveBatteryZones({ batteryAlerts: "custom", batteryLow: 0.2, batteryVeryLow: 0.1 });
    assert.equal(error, undefined);
    assert.deepEqual(
      zones.map(({ lower, upper, state }) => [lower, upper, state]),
      [
        [0.1, 0.2, "alert"],
        [0, 0.1, "warn"],
      ],
    );
  });

  await t.test("leaves out empty custom zones", () => {
    const states = (batteryLow, batteryVeryLow) =>
      resolveBatteryZones({ batteryAlerts: "custom", batteryLow, batteryVeryLow }).zones?.map((z) => z.state);
    assert.deepEqual(states(0.2, 0), ["alert"]);
    assert.deepEqual(states(0.2, 0.2), ["warn"]);
    assert.equal(resolveBatteryZones({ batteryAlerts: "custom", batteryLow: 0, batteryVeryLow: 0 }).zones, null);
  });

  await t.test("falls back to defaults with an error for unusable thresholds", () => {
    for (const [batteryLow, batteryVeryLow] of [
      [0.1, 0.3],
      [1.5, 0.3],
      [0.5, -0.1],
      ["0.5", 0.3],
    ]) {
      const { zones, error } = resolveBatteryZones({ batteryAlerts: "custom", batteryLow, batteryVeryLow });
      assert.deepEqual(zones, defaults);
      assert.match(error, /Invalid battery thresholds/);
    }
  });
});

test("buildMetaDelta battery zone override", () => {
  const base = {
    name: "Fridge",
    zone: "inside",
    source: "test.ruuvitag",
    values: { battStrength: 0.4, battVoltage: 2.4 },
  };
  const [strength, voltage] = buildMetaDelta({ ...base, batteryZones: null }).updates[0].meta;
  assert.equal(strength.value.zones, null); // explicit null clears the server's zones
  assert.equal(strength.value.units, "ratio");
  assert.ok(!("zones" in voltage.value));
});

test("buildBatteryAlertClearDelta", async (t) => {
  await t.test("clears zones for every enabled sensor with alerts off", () => {
    const delta = buildBatteryAlertClearDelta(
      [
        { name: "Fridge", batteryAlerts: "disabled" },
        { name: "Cabin" },
        { name: "Bilge", batteryAlerts: "custom", batteryLow: 0.2, batteryVeryLow: 0.1 },
        { name: "Locker", batteryAlerts: "custom", batteryLow: 0, batteryVeryLow: 0 },
        { name: "Spare", batteryAlerts: "disabled", enabled: false },
        { batteryAlerts: "disabled" }, // no name, so its path isn't known yet
      ],
      "test",
    );
    assert.equal(delta.updates.length, 1);
    assert.equal(delta.updates[0].$source, "test");
    assert.deepEqual(
      delta.updates[0].meta.map((m) => [m.path, m.value.zones]),
      [
        ["sensors.fridge.battery.strength", null],
        ["sensors.locker.battery.strength", null],
      ],
    );
    assert.equal(delta.updates[0].meta[0].value.units, "ratio");
  });

  await t.test("returns null when there is nothing to clear", () => {
    assert.equal(buildBatteryAlertClearDelta([], "test"), null);
    assert.equal(buildBatteryAlertClearDelta([{ name: "Cabin" }], "test"), null);
  });
});
