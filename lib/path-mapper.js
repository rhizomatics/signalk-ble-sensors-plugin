"use strict";

const DEFAULT_BATTERY_LOW = 0.5;
const DEFAULT_BATTERY_VERY_LOW = 0.3;

// Zones for the given thresholds. A threshold of 0 (or a very-low equal to
// low) leaves that zone out, since it would be empty.
function batteryZones(low, veryLow) {
  const zones = [];
  if (low > veryLow) {
    zones.push({ lower: veryLow, upper: low, state: "alert", message: "Battery low - change soon" });
  }
  if (veryLow > 0) {
    zones.push({ lower: 0, upper: veryLow, state: "warn", message: "Battery very low - change now" });
  }
  return zones;
}

// SignalK path/unit conventions reused from bt-sensors-plugin-sk's
// plugin_defaults.json (https://github.com/naugehyde/bt-sensors-plugin-sk) —
// path templates, units and battery-low zones only; the decoding and
// templating code here is our own, written for this plugin's BLE-Manager-only,
// passive-advertisement design.
const FIELD_PATHS = {
  temp: {
    path: "environment.{zone}.temperature",
    unit: "K",
    description: "Zone's current temperature",
  },
  humidity: {
    path: "environment.{zone}.relativeHumidity",
    unit: "ratio",
    description: "Zone's current relative humidity",
  },
  pressure: {
    path: "environment.{zone}.pressure",
    unit: "Pa",
    description: "Zone's current ambient air pressure",
  },
  battVoltage: {
    path: "sensors.{sensorId}.battery.voltage",
    unit: "V",
    description: "Sensor battery voltage",
  },
  battStrength: {
    path: "sensors.{sensorId}.battery.strength",
    unit: "ratio",
    description: "Sensor battery strength",
    zones: batteryZones(DEFAULT_BATTERY_LOW, DEFAULT_BATTERY_VERY_LOW),
  },
  rssi: {
    path: "sensors.{sensorId}.RSSI",
    unit: "dB",
    description: "Sensor signal strength in decibels",
  },
  motionCounter: {
    path: "sensors.{sensorId}.motionCounter",
    description: "Cumulative motion-detection interrupt count from the sensor's accelerometer",
  },
  reachable: {
    path: "sensors.{sensorId}.reachable",
    description: "Whether the sensor is currently in Bluetooth contact",
  },
  leak: {
    path: "sensors.{sensorId}.waterLeak",
    description: "Whether the leak detector currently senses water",
    // Booleans can't trigger meta zones, so a leak also raises a SignalK
    // notification at notifications.<path> — what alarm/notification
    // consumers (KIP, WilhelmSK, push plugins) actually watch.
    notification: { state: "alarm", message: "Water leak detected" },
  },
  tampered: {
    path: "sensors.{sensorId}.tampered",
    description: "Whether the leak detector reports having been moved or tampered with",
  },
};

// Resolves a registered sensor's battery alert settings to the zones to
// publish: { zones, error? }. zones is null when there should be no alerts —
// an explicit null, not an omitted field, is what makes the server stop
// watching the path and clear a notification it already raised. Unusable
// custom thresholds fall back to the defaults, with an error to log.
function resolveBatteryZones({ batteryAlerts, batteryLow, batteryVeryLow } = {}) {
  if (batteryAlerts === "disabled") return { zones: null };
  if (batteryAlerts !== "custom") return { zones: FIELD_PATHS.battStrength.zones };

  const low = batteryLow ?? DEFAULT_BATTERY_LOW;
  const veryLow = batteryVeryLow ?? DEFAULT_BATTERY_VERY_LOW;
  const valid = Number.isFinite(low) && Number.isFinite(veryLow) && veryLow >= 0 && low >= veryLow && low <= 1;
  if (!valid) {
    return {
      zones: FIELD_PATHS.battStrength.zones,
      error: `Invalid battery thresholds (low: ${low}, very low: ${veryLow}) — need 0 <= very low <= low <= 1, using defaults`,
    };
  }
  const zones = batteryZones(low, veryLow);
  return { zones: zones.length > 0 ? zones : null };
}

function notificationValue(notification, active) {
  return active
    ? { state: notification.state, method: ["visual", "sound"], message: notification.message }
    : { state: "normal", method: [], message: notification.message };
}

function sanitize(str) {
  return String(str)
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

function sensorId(name) {
  // A name with no ASCII letters or digits, e.g. "冷蔵庫", sanitizes to nothing
  return sanitize(name || "").toLowerCase() || "sensor";
}

// A zone of "inside.mainCabin" nests into environment.inside.mainCabin.* —
// each dot-separated segment is sanitized independently so a stray invalid
// character in one segment doesn't merge it into its neighbor.
function sanitizeZone(zone) {
  const segments = String(zone || "")
    .split(".")
    .map(sanitize)
    .filter(Boolean);
  return segments.length > 0 ? segments.join(".") : "unknown";
}

function resolvePath(template, { zone, name }) {
  return template.replace("{zone}", sanitizeZone(zone)).replace("{sensorId}", sensorId(name));
}

// Builds a SignalK delta from a decoder's { tag: value } output. Unknown
// tags and null/undefined/NaN values are dropped rather than published —
// callers don't need to filter decoder output themselves.
function buildDelta({ name, zone, values, source }) {
  const deltaValues = [];
  for (const [tag, value] of Object.entries(values)) {
    const meta = FIELD_PATHS[tag];
    if (!meta || value === undefined || value === null || (typeof value === "number" && Number.isNaN(value))) continue;
    const path = resolvePath(meta.path, { zone, name });
    deltaValues.push({ path, value });
    if (meta.notification) {
      deltaValues.push({ path: `notifications.${path}`, value: notificationValue(meta.notification, !!value) });
    }
  }
  if (deltaValues.length === 0) return null;
  return {
    updates: [{ $source: source, timestamp: new Date().toISOString(), values: deltaValues }],
  };
}

// Builds the SignalK meta delta (units, description, alarm zones) for the
// paths a decoder's { tag: value } output maps to. Without this, the server
// has no unit metadata for plugin-defined paths like environment.<zone>.* or
// sensors.<sensorId>.* (unlike the fixed paths in the SignalK spec, e.g.
// environment.outside.temperature), so webapps display raw numbers — e.g. a
// temperature of 287.04 with no indication it's Kelvin — instead of
// converting/labelling them. batteryZones overrides the default low-battery
// zones (null clears them — see resolveBatteryZones).
function buildMetaDelta({ name, zone, values, source, batteryZones: battZones }) {
  const metas = [];
  for (const tag of Object.keys(values)) {
    const meta = FIELD_PATHS[tag];
    if (!meta) continue;
    const metaValue = {};
    if (meta.unit) metaValue.units = meta.unit;
    if (meta.description) metaValue.description = meta.description;
    if (meta.zones) metaValue.zones = meta.zones;
    if (tag === "battStrength" && battZones !== undefined) metaValue.zones = battZones;
    metas.push({ path: resolvePath(meta.path, { zone, name }), value: metaValue });
  }
  if (metas.length === 0) return null;
  return {
    updates: [{ $source: source, timestamp: new Date().toISOString(), meta: metas }],
  };
}

// Builds a meta delta clearing the battery zones of every enabled sensor whose
// settings turn its alerts off, without waiting for an advertisement: a sensor
// with a dead battery never sends another, so its notification would otherwise
// stand until the server restarts. Sensors with no configured name are left
// out, as their path isn't known until they're heard from.
function buildBatteryAlertClearDelta(sensors, source) {
  const metas = sensors
    .filter((s) => s.enabled !== false && s.name && resolveBatteryZones(s).zones === null)
    .flatMap(
      ({ name }) =>
        buildMetaDelta({ name, values: { battStrength: null }, source, batteryZones: null }).updates[0].meta,
    );
  if (metas.length === 0) return null;
  return {
    updates: [{ $source: source, timestamp: new Date().toISOString(), meta: metas }],
  };
}

module.exports = {
  DEFAULT_BATTERY_LOW,
  DEFAULT_BATTERY_VERY_LOW,
  FIELD_PATHS,
  resolvePath,
  sensorId,
  sanitize,
  sanitizeZone,
  resolveBatteryZones,
  buildDelta,
  buildMetaDelta,
  buildBatteryAlertClearDelta,
};
