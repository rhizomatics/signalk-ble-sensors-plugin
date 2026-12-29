"use strict";

// Govee H5074/H5075 thermo-hygrometers advertise manufacturer data under
// Govee's ID (0xEC88); the two models pack it differently, distinguished by
// each device's advertised name. No GATT connection needed. Names, layouts and
// the H5075's error flag and range as in Home Assistant's govee-ble
// (https://github.com/Bluetooth-Devices/govee-ble), checked with its captured
// advertisements.

const MANUFACTURER_ID = 0xec88;
const H5075_NAME = /^(GVH|Govee_H)5075_[0-9A-Fa-f]{4}$/;
const H5074_NAME = /^Govee_H5074_[0-9A-Fa-f]{4}$/;
const H5075_MIN_TENTHS = -400;
const H5075_MAX_TENTHS = 1000;

function identify(adv) {
  const md = adv.manufacturerData.get(MANUFACTURER_ID);
  if (!md) return false;
  return (H5075_NAME.test(adv.name) && md.length >= 6) || (H5074_NAME.test(adv.name) && md.length >= 6);
}

function decodeH5075(md) {
  // 3-byte big-endian packed value: sign bit on the top byte, then
  // temp-in-tenths-of-a-degree * 1000 + humidity-in-hundredths-of-a-percent.
  const negative = (md[1] & 0x80) !== 0;
  const packed = (md.readUIntBE(1, 3) & 0xffffff) ^ (negative ? 0x800000 : 0);
  const tempTenths = Math.trunc(packed / 1000) * (negative ? -1 : 1);
  // Battery bit 7 is set when the sensor has failed, and a corrupt reading can
  // also be far outside what it measures. Temperature and humidity are packed
  // together, so neither can be trusted then.
  const battStrength = (md[4] & 0x7f) / 100;
  const failed = (md[4] & 0x80) !== 0 || tempTenths < H5075_MIN_TENTHS || tempTenths > H5075_MAX_TENTHS;
  if (failed) return { battStrength };
  return { temp: 273.15 + tempTenths / 10, humidity: (packed % 1000) / 1000, battStrength };
}

function decodeH5074(md) {
  const temp = 273.15 + md.readInt16LE(1) / 100;
  const humidity = md.readUInt16LE(3) / 10000;
  const battStrength = md.readUInt8(5) / 100;
  return { temp, humidity, battStrength };
}

function decode(adv) {
  const md = adv.manufacturerData.get(MANUFACTURER_ID);
  return H5075_NAME.test(adv.name) ? decodeH5075(md) : decodeH5074(md);
}

module.exports = {
  id: "govee",
  name: "Govee H5074/H5075",
  domain: "environmental",
  identifiedByName: true,
  identify,
  decode,
};
