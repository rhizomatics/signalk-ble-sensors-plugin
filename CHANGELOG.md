# [1.2.0]

## ✨ Enhancements

- Disabling a sensor's low-battery alerts now clears a notification it already raised as soon as the settings are saved, even if the sensor's battery has died.
  - This needs the sensor to have a **Name override**; otherwise it clears when the sensor is next heard from
  - Config screen and README now say that the low threshold alerts at or below its value, which is how SignalK has always treated it
- **SwitchBot Meter** and **Meter Plus** are now recognised by the format SwitchBot documents.
  - Until now only the Indoor/Outdoor Thermo-Hygrometer was, shown as "SwitchBot Meter", which it still is

## 🐛 Bug fixes

- SwitchBot Meter Plus battery strength could be published as over 100%
- SwitchBot Curtains, Keypads and other devices are no longer offered or read as a thermometer, once they've sent their model
- **Govee H5075** is now recognised by the name it really advertises, `GVH5075_XXXX`. When its sensor has failed or its reading is far out of range, only the battery strength is published, instead of a false temperature and a battery over 100%
- Govee and Xiaomi sensors no longer go unreachable soon after being found, on servers using their own Bluetooth adapter. The server gives a sensor's name only when it changes, and these can't be recognised without it, so it's now remembered. In the same way, readings are no longer missed when a sensor's data arrives in separate parts
- Units, descriptions and low-battery alerts were missing for a value that wasn't in the sensor's first advertisement, such as a SwitchBot battery level
- A sensor with no **Name override** no longer switches between `sensors.<advertised name>` and `sensors.<sensor type>` paths when only some of its advertisements include its name. It keeps the one it has, and moves only if ten advertisements in a row say otherwise
- A name with no unaccented Latin letters or digits, such as `冷蔵庫`, gave broken paths like `sensors..RSSI`. It's now published as `sensors.sensor`, so use a name with some to tell several sensors apart
- Impossible values from a corrupt or faulty broadcast are left out: temperature at or below absolute zero, and humidity or battery strength over 100%. RuuviTag humidity over 100% is still published, as Ruuvi documents that a faulty or miscalibrated tag can send it

# [1.1.1]

- First npm release of the 1.1.0 changes below, with no change to the plugin itself. 1.1.0 was released on GitHub but never published to npm

# [1.1.0]

- Low-battery alerts can now be customized or disabled per sensor (#30). Existing sensors keep the current thresholds
- README now has an FAQ, covering repeated battery alerts and reducing deltas with `signalk-delta-squelch-plugin`

# [1.0.3]

- Add support for **SwitchBot Water Leak Detector** on BLE

# [1.0.2]

- SwitchBot Meter Plus: temperature was wrong when the meter's display was set to Fahrenheit (e.g. 22.7°C published as -5.2°C). The broadcast value is always Celsius; the flag only says which unit the display shows
- Xiaomi ATC: sensors using the `atc1441` advertising format were decoded with the pvvx layout and published nonsense temperatures. Both formats are now decoded, and BTHome payloads (not supported yet) are no longer misread as either
- **Path change:** humidity is now published to `environment.<zone>.relativeHumidity`, the SignalK spec path (`humidity` is deprecated in the spec). Update any dashboard or alarm that reads `environment.<zone>.humidity`
- Zone examples in the config screen and README now follow the spec's `inside.<zone>` / `outside` layout. Existing zones are unchanged

# [1.0.1]

No code change, re-release only for automated build.

# [1.0.0]

- Package moved to [Rhizomatics](https://www.rhizomatics.org.uk/sailing/)
- Choice of outdoor pressure sensors now limited to ones that have pressure (RuuviTags all have pressure in data structure, however the waterproof Pro tags send a placeholder only).

# [0.1.4]

Improved handling of Switchbot (Woan) thermometers with rolling codes in payload
Fix missing devices in registration dropdown

# [0.1.3]

Optionally re-publish a pressure value as `environment.outside.pressure` to cope with IP68 RuuviTag Pro that doesn't capture pressure, and reuse near enough value from an indoor standard RuuviTag.

# [0.1.2]

Improve RuuviTag support, adding motion sensor and removing humidity/pressure where not supported, e.g. the 3in1 or 2in1 RuuviTag Pro models
Fix for SwitchBot (Woan) thermometers that publish payloads with MAC address prefixes
The device RSSI is added to the drop-down list, to help work out which device is which ( e.g. saloon vs deck thermometers ) or even on another boat

# [0.1.1]

Simplify sensor names, and make sure values published with SignalK units.

# [0.1.0]

First alpha release
