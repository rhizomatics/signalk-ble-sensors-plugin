"use strict";

// What the SwitchBot thermometers share. Not a decoder itself. Layout per
// https://github.com/OpenWonderLabs/SwitchBotAPI-BLE (devicetypes/meter.md) and
// pySwitchbot's adv_parsers/meter.py:
//   service data:      model, status, battery, then the 3 reading bytes (Meter and Meter Plus only)
//   manufacturer data: MAC (6), counter, status, then the same 3 reading bytes

const MANUFACTURER_ID = 0x0969;
const SERVICE_DATA_UUID = "0000fd3d-0000-1000-8000-00805f9b34fb";

function manufacturerData(adv) {
  return adv.manufacturerData.get(MANUFACTURER_ID);
}

function serviceData(adv) {
  return adv.serviceData && adv.serviceData.get(SERVICE_DATA_UUID);
}

// The model character, e.g. "T", or null when there's no service data to say.
// Bit 7 of the byte is a flag.
function model(adv) {
  const sd = serviceData(adv);
  return sd && sd.length > 0 ? String.fromCharCode(sd[0] & 0x7f) : null;
}

// Manufacturer data first, as pySwitchbot does: it's in every advertisement,
// where service data can be missing from some.
function readingBytes(adv) {
  const md = manufacturerData(adv);
  if (md && md.length >= 11) return md.subarray(8, 11);
  const sd = serviceData(adv);
  return sd && sd.length >= 6 ? sd.subarray(3, 6) : null;
}

function decodeReadings(adv) {
  const bytes = readingBytes(adv);

  // Byte 1 bit 7: sign (1 = positive). Byte 1 bits 0-6: integer part (degC).
  // Byte 0 bits 0-3: fractional decimal digit; its top bits are alert flags.
  // Byte 2 bit 7 is the meter's display-unit setting (1 = shows Fahrenheit);
  // the broadcast value is always Celsius whatever the display shows.
  const sign = (bytes[1] & 0x80) !== 0 ? 1 : -1;
  const tempC = sign * ((bytes[1] & 0x7f) + (bytes[0] & 0x0f) / 10);
  const humidity = (bytes[2] & 0x7f) / 100;

  // Zeros mean no reading yet, as in pySwitchbot
  const hasReading = tempC !== 0 || humidity !== 0;
  const result = hasReading ? { temp: 273.15 + tempC, humidity } : {};

  // Bit 7 is an "update UTC" flag, not part of the value
  const sd = serviceData(adv);
  const battery = sd && sd.length >= 3 ? sd[2] & 0x7f : undefined;
  if (battery || (battery === 0 && hasReading)) result.battStrength = battery / 100;
  return result;
}

module.exports = { manufacturerData, serviceData, model, readingBytes, decodeReadings };
