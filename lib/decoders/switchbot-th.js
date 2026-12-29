"use strict";

// SwitchBot Meter (WoSensorTH, model "T") and Indoor/Outdoor Thermo-Hygrometer
// (WoSensorTHO, model "w"). Layout in switchbot-common.js. No GATT connection
// needed.

const { manufacturerData, model, readingBytes, decodeReadings } = require("./switchbot-common");

const METER_MODELS = new Set(["T", "t"]);
// Thermometers, including the Meter Plus ("i"), that are recognised by 12 bytes
// of manufacturer data. A Curtain, Keypad and others send that length too.
const TWELVE_BYTE_MODELS = new Set(["w", "W", "T", "t", "i", "I"]);
const MODEL_ID = 0x77; // 'w'

// The outdoor meter's service data, with its model, is in the scan response,
// which may never be heard, so 12 bytes starting with the device's own MAC are
// enough unless the model says otherwise. Don't gate on byte 6, after the MAC:
// it was once taken for a device type, but it's a counter that changes between
// advertisements from the same device (0x74 -> 0x75).
function macBytesMatch(md, mac) {
  if (!mac) return false;
  return md.subarray(0, 6).toString("hex") === String(mac).replace(/:/g, "").toLowerCase();
}

function identify(adv) {
  const modelChar = model(adv);
  if (METER_MODELS.has(modelChar)) return readingBytes(adv) !== null;

  const md = manufacturerData(adv);
  if (!md || md.length !== 12) return false;
  if (modelChar !== null && !TWELVE_BYTE_MODELS.has(modelChar)) return false;
  return md[0] === MODEL_ID || macBytesMatch(md, adv.mac);
}

module.exports = {
  id: "switchbot-th",
  name: "SwitchBot Meter",
  domain: "environmental",
  identify,
  decode: decodeReadings,
};
