"use strict";

// Registry of supported passive-advertisement sensor decoders. Each decoder
// is a pure { id, name, domain, identify(adv), decode(adv) } module — no BLE
// or SignalK dependencies — so they're trivially unit-testable in isolation.
//
// Order matters only where two decoders could otherwise both claim the same
// advertisement. switchbot-th goes before switchbot-meter-plus: a Meter Plus
// sending 12 bytes of manufacturer data has always been read as a "SwitchBot
// Meter", and the other order would change its $source, and its paths if it
// has no name override.
const decoders = [
  require("./decoders/switchbot-leak"),
  require("./decoders/switchbot-th"),
  require("./decoders/switchbot-meter-plus"),
  require("./decoders/ruuvitag"),
  require("./decoders/xiaomi-atc"),
  require("./decoders/govee"),
];

// Returns the first decoder that claims this advertisement, or null if none
// do — callers should treat null as "no mappable sensor data" and ignore the
// advertisement entirely (e.g. a device only broadcasting RSSI/UUIDs).
function identifySensorType(adv) {
  for (const decoder of decoders) {
    if (decoder.identify(adv)) return decoder;
  }
  return null;
}

const isRatio = (v) => v >= 0 && v <= 1;
const POSSIBLE = { temp: (kelvin) => kelvin > 0, humidity: isRatio, battStrength: isRatio };

// Decodes an advertisement, leaving out any value that can't be true, as a
// corrupt or faulty broadcast can hold anything its bytes have room for.
function decodeSensor(sensorType, adv) {
  const values = sensorType.decode(adv);
  for (const [tag, isPossible] of Object.entries(POSSIBLE)) {
    if (tag === "humidity" && sensorType.humidityOver100) continue;
    if (values[tag] !== undefined && !isPossible(values[tag])) delete values[tag];
  }
  return values;
}

module.exports = { decoders, identifySensorType, decodeSensor };
