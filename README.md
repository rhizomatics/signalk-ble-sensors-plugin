# signalk-ble-sensors-plugin

[![npm version](https://img.shields.io/npm/v/@rhizomatics/signalk-ble-sensors-plugin.svg)](https://www.npmjs.com/package/@rhizomatics/signalk-ble-sensors-plugin)
[![npm downloads](https://img.shields.io/npm/dm/@rhizomatics/signalk-ble-sensors-plugin.svg)](https://www.npmjs.com/package/@rhizomatics/signalk-ble-sensors-plugin)
[![code style: oxfmt](https://img.shields.io/badge/code_style-oxfmt-blue.svg)](https://github.com)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](https://github.com/rhizomatics/signalk-ble-sensors-plugin./blob/main/LICENSE)
[![boat tech directory](https://boat-tech-directory.rhizomatics.org.uk/images/badge.svg)](https://boat-tech-directory.rhizomatics.org.uk) [![managed by hq](https://raw.githubusercontent.com/rhizomatics/hq/main/assets/badge-managed-by-hq.svg)](https://hq.rhizomatics.org.uk/)

This is a limited replacement for `bt-sensors-plugin-sk` that has SignalK BLE Manager support, with only a few sensors known to work and passive only BLE integration. It may work for other sensors not listed here, and PRs welcome to add or correct support.

Passive BLE sensor listening for [SignalK](https://signalk.org/) — reads temperature, humidity and battery data broadcast by cheap, popular BLE sensors and republishes it to SignalK paths, without ever opening a Bluetooth connection to the device. Relies only on _BLE Manager_, so requires SignalK v2.31 or above with v2.34+ recommended.

![Example Data](docs/assets/ble_data.png)

## How it works

Sensors like these broadcast their readings in plain BLE advertisement packets a few times a second. This plugin listens to that broadcast stream through the SignalK server's **BLE Manager API** and decodes it — there's no pairing, no GATT connection, and no battery drain on the sensor from being connected to.

Devices the plugin doesn't recognise (anything not in the supported list below — a phone, a fitness tracker, or a sensor type not yet supported) are ignored entirely; only useful advertisements from a recognised sensor type are ever surfaced, so there's noise from unknown devices reporting their Bluetooth signal strength.

### Air Pressure Override

For boats that have IP68 RuuviTag Pro outside and RuuviTag inside, it can be handy to republish the inside pressure value as if it were outside, for example when using the _Barometer Trend_ plugin, so there's an option now to pick a device to publish the pressure also to `environment.outside.pressure`.

## Requirements

- SignalK server **>= 2.31.0** with the BLE Manager enabled (Server → Bluetooth in the admin UI) and at least one BLE provider available — the server's own local Bluetooth adapter support is enough, or a BLE proxy.
- No other dependencies. This plugin never talks to Bluetooth hardware directly.

## Supported sensors

| Sensor                                           | Notes                                                  |
| ------------------------------------------------ | ------------------------------------------------------ |
| SwitchBot Indoor/Outdoor Thermo-Hygrometer       | Actively used, listed as "SwitchBot Meter"             |
| SwitchBot Meter (WoSensorTH)                     | By its documented format and captured broadcasts       |
| SwitchBot Meter Plus                             | By its documented format, not yet tried on a real one  |
| SwitchBot Water Leak Detector                    | Actively used — leak, tamper and battery               |
| RuuviTag (data format 5)                         | Actively used, well tested                             |
| Xiaomi LYWSD03MMC (pvvx/atc1441 custom firmware) | Best-effort — not actively used, contributions welcome |
| Govee H5074 / H5075                              | Best-effort — not actively used, contributions welcome |

Stock Xiaomi firmware (encrypted, not the ATC/pvvx custom firmware above) isn't supported. On the custom firmware, choose the `custom` (pvvx) or `atc1441` advertising format; `BTHome` isn't decoded yet. Sensors that need a GATT connection to read (Victron, Renogy, most BMS chips, etc.) are out of scope for this plugin. Many of these already have plugins, such as [signalk-bluetti-plugin](https://github.com/rhizomatics/signalk-bluetti-plugin) or [signalk-victron-ble](https://github.com/stefanor/signalk-victron-ble).

## Configuring a sensor

1. Install and enable the plugin, then restart (or just start) the SignalK server.
2. Make sure the sensor is powered on and within Bluetooth range for a minute or two.
3. Open the plugin's configuration page and click **+ Add Item** under "Registered sensors".
4. Pick the sensor from the **Device** dropdown — it lists every recognised sensor the plugin has seen, labelled with its advertised name, sensor type, and MAC address. If it's not there yet, close the page, wait a bit longer, and reopen it.
5. Fill in a **Zone / location** — this becomes part of the SignalK path (`environment.<zone>.temperature`, etc.). The SignalK spec puts indoor zones under `inside`, so use e.g. `inside.mainCabin`, `inside.refrigerator` or `inside.engineRoom` (giving `environment.inside.mainCabin.temperature`), and `outside` for the outside air — and optionally a **Name override**.
6. Save. Readings should start appearing within a few seconds.

If a sensor measures pressure (currently RuuviTag only), it can optionally also be picked as the **Outside pressure source**
(a plugin-level setting, above "Registered sensors") to additionally publish its reading to `environment.outside.pressure` —
the SignalK-standard path other plugins (e.g. barometer trend) expect — alongside its own `environment.<zone>.pressure`. The
sensor still needs to be added under "Registered sensors" as usual; picking it here doesn't register it on its own.

### Low-battery alerts

By default, SignalK raises a notification when a sensor's battery strength falls to 0.5 or lower (`alert`) and again below 0.3 (`warn`).
Each registered sensor has a **Low-battery alerts** setting to change this:

- **Default** — the thresholds above.
- **Custom thresholds** — uses the sensor's own **Battery low** and **Battery very low** values, as a 0-1 ratio like the published
  battery strength. Set very low to 0 to turn that level off. If very low is above low, the defaults are used.
- **Disabled** — no low-battery notifications. Battery strength, voltage and all other readings are still published.

See the [FAQ](#faq) if a sensor keeps raising and clearing battery alerts.

## Published paths

| Value            | Path                                     | Unit                                 |
| ---------------- | ---------------------------------------- | ------------------------------------ |
| Temperature      | `environment.<zone>.temperature`         | K                                    |
| Humidity         | `environment.<zone>.relativeHumidity`    | ratio (0-1)                          |
| Pressure         | `environment.<zone>.pressure`            | Pa                                   |
| Battery strength | `sensors.<name>.battery.strength`        | ratio (0-1), with low-battery zones  |
| Battery voltage  | `sensors.<name>.battery.voltage`         | V                                    |
| Signal strength  | `sensors.<name>.RSSI`                    | dB                                   |
| Reachable        | `sensors.<name>.reachable`               | boolean                              |
| Motion counter   | `sensors.<name>.motionCounter`           | count                                |
| Water leak       | `sensors.<name>.waterLeak`               | boolean                              |
| Leak alarm       | `notifications.sensors.<name>.waterLeak` | `alarm` while wet, `normal` when dry |
| Tampered         | `sensors.<name>.tampered`                | boolean                              |

`<name>` is the sensor's name, lowercased and sanitized: its **Name override**, or without one the name it advertises, or its
sensor type if it doesn't regularly advertise a name. Only unaccented Latin letters, digits, `-` and `_` are kept, and a name with none
of those becomes `sensor`. Setting a name override is the only way to be sure of the path, so give each registered sensor a distinct name, since
two sensors with the same name will collide on these paths. Not every sensor publishes every path above — only the values its
decoder actually supports (e.g. only RuuviTag currently reports pressure and a motion counter).

These path and unit conventions are reused from
[bt-sensors-plugin-sk](https://github.com/naugehyde/bt-sensors-plugin-sk) so this plugin's output lines up with dashboards or alarms already built against that plugin's paths.

## FAQ

### Why does a sensor keep raising and clearing low-battery alerts?

Its battery strength is hovering around a threshold, and SignalK raises or clears the notification each time the value crosses it. Cold
also lowers a coin cell's voltage, so a sensor in a fridge or freezer can dip below a threshold and recover.

Set **Low-battery alerts** for that sensor to **Custom thresholds** with lower values, or to **Disabled** if you don't want battery
notifications from it at all — see [Low-battery alerts](#low-battery-alerts). Custom thresholds move the point where alerts start, so a
reading that hovers around the new threshold can still switch back and forth; disabling is the only certain way to stop it.

### Why do my battery zone edits in the Data Browser disappear?

This plugin publishes its own battery zones each time it starts, which replaces any set in the SignalK Data Browser. Use the sensor's
**Low-battery alerts** setting instead.

### How can I reduce the number of deltas from my sensors?

These sensors broadcast often, and tiny changes in a reading are usually noise. The
[signalk-delta-squelch-plugin](https://github.com/rhizomatics/signalk-delta-squelch-plugin) rounds values to a sensible resolution and
drops updates that haven't really changed, for any SignalK source, which cuts processing and stored data.

From version 0.5.2 it recognises temperature, humidity, pressure, voltage and battery strength paths by itself. Others, such as
`sensors.<name>.RSSI`, need a path-specific override with a resolution.

It can also steady battery alerts, as small changes around a threshold are no longer passed on. Battery strength is rounded to `0.01` by
default. If a noisy sensor still switches its alerts on and off, add an override for its `sensors.<name>.battery.strength` path with a
coarser resolution, such as `0.05`.

## Relationship to bt-sensors-plugin-sk

[bt-sensors-plugin-sk](https://github.com/naugehyde/bt-sensors-plugin-sk) is the more complete, actively maintained BLE sensor plugin for SignalK, supporting many more sensors including ones that need a GATT connection. It doesn't yet have support for the BLE Manager, so can suffer the same issues as other dedicated Bluetooth plugins. This plugin exists to cover the gap in the meantime for a narrower set of passive, advertisement-only sensors, and is expected to be retired once that support lands upstream.

### Bluetooth Issues

There's a long list of advice and fixes for Bluetooth Low Energy on SignalK at the [eInk Label Bluetooth](https://signalk-einklabel.rhizomatics.org.uk/bluetooth/#ble-manager-readiness) page. Much of it is about connecting to devices, which this plugin never does, but the BLE Manager setup and adapter advice applies here too.

#### All sensors go unreachable at once

From SignalK server 2.34.0, the BLE Manager pauses scanning for advertisements while any plugin is connecting to a Bluetooth device (for example signalk-bluetti-plugin or signalk-einklabel-plugin), for up to 60 seconds each time. Normally that's a few seconds and goes unnoticed. But if another plugin keeps failing and retrying a connection, the pauses can add up to more than the 5 minutes this plugin waits before marking a sensor's `sensors.<name>.reachable` as `false`.

So if every sensor shows as unreachable at the same time, check the other Bluetooth plugins' logs and the **Data -> BLE Manager** page for a device stuck reconnecting before you look at the sensors themselves.
