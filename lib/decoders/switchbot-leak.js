"use strict";

// SwitchBot Water Leak Detector. Unlike the Meters, its model is identified
// from the service-data payload (byte 0, top bit masked off: '&' 0x26, or 0x06
// on some firmware) and its readings live in manufacturer data, which is
// prefixed with the device's own MAC (bytes 0-5). Layout per pySwitchbot's
// adv_parsers/leak.py (https://github.com/sblibs/pySwitchbot):
//   manufacturerData[7] bits 0-6: battery %, bit 7: low-battery flag
//   manufacturerData[8] bit 0: water leak detected, bit 1: tampered
// No GATT connection needed.

const MANUFACTURER_ID = 0x0969;
const SERVICE_DATA_UUID = "0000fd3d-0000-1000-8000-00805f9b34fb";
const MODEL_IDS = new Set([0x26, 0x06]);

function identify(adv) {
  const sd = adv.serviceData.get(SERVICE_DATA_UUID);
  const md = adv.manufacturerData.get(MANUFACTURER_ID);
  return !!sd && sd.length >= 1 && MODEL_IDS.has(sd[0] & 0x7f) && !!md && md.length >= 9;
}

function decode(adv) {
  const md = adv.manufacturerData.get(MANUFACTURER_ID);
  return {
    leak: (md[8] & 0x01) !== 0,
    tampered: (md[8] & 0x02) !== 0,
    battStrength: (md[7] & 0x7f) / 100,
  };
}

module.exports = {
  id: "switchbot-leak",
  name: "SwitchBot Water Leak Detector",
  domain: "safety",
  identify,
  decode,
};
