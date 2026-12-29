"use strict";

// SwitchBot Meter Plus: the same advertisement as the Meter (switchbot-th.js),
// under its own model character. Layout in switchbot-common.js. No GATT
// connection needed.

const { manufacturerData, serviceData, model, readingBytes, decodeReadings } = require("./switchbot-common");

const MODELS = new Set(["i", "I"]);
const MODEL_ID = 0x69;

function identify(adv) {
  if (MODELS.has(model(adv))) return readingBytes(adv) !== null;
  // Up to 1.1.1 the model was looked for here instead, where the documented
  // format has the MAC. Kept in case some firmware really does send it.
  const md = manufacturerData(adv);
  const sd = serviceData(adv);
  return !!md && md.length >= 1 && md[0] === MODEL_ID && !!sd && sd.length >= 6;
}

module.exports = {
  id: "switchbot-meter-plus",
  name: "SwitchBot Meter Plus",
  domain: "environmental",
  identify,
  decode: decodeReadings,
};
