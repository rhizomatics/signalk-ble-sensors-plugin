# Architecture

How the plugin works, and why it's built this way.

This plugin passively listens to BLE advertisements for a fixed set of known sensor models and republishes
their readings to SignalK. It never opens a GATT connection and never scans/discovers on its own — all
Bluetooth access goes through the SignalK server's BLE Manager API (`app.bleApi`, server >= 2.31.0,
`@signalk/server-api`'s `bleapi.d.ts`), which multiplexes advertisements from whatever BLE provider(s) the
server has configured. This is a deliberate, permanent scope choice (see "Why BLE-Manager-only" below), not
a placeholder for GATT support.

## Data flow

```
app.bleApi.onAdvertisement()  — merged advertisement stream, all providers
  → lib/ble-advertisement.js   (hex-decode manufacturerData/serviceData into Buffers)
    → lib/sensor-types.js      (identify(): which decoder, if any, claims this advertisement)
      → lib/decoders/*.js      (decode(): typed sensor values from the raw advertisement bytes)
        → lib/path-mapper.js   (resolve SignalK paths, build delta)
          → app.handleMessage()
```

`lib/sensor-manager.js` is the only module that touches `app.bleApi`/`app.handleMessage`; it wires the
above pipeline together and owns three pieces of runtime state:

- **Recognized devices** — every MAC whose advertisement has ever matched a decoder's `identify()`, kept
  in memory so the plugin's config schema can offer them in a dropdown (see "Config screen" below).
  A device that never matches any decoder (e.g. a phone, a fitness tracker, anything only broadcasting
  RSSI/UUIDs with no sensor payload we understand) is never added here and is otherwise ignored entirely —
  this is the "ignore devices with no mappable sensor data" behavior.
- **Configured sensors** — the subset of recognized MACs the user has registered via the config screen.
  Only these get republished to SignalK; recognizing a device doesn't publish anything on its own.

- **Remembered advertisements** — the last known name, manufacturer data and service data of each device (the
  1,000 most recently heard), added to each new advertisement before it's identified. The server's local
  provider passes on only the BlueZ properties that changed (`emitDeviceAdvertisement()` in signalk-server's
  `src/api/ble/localProvider.ts`), so a name arrives once and never again, and service data can arrive apart from
  manufacturer data, while Govee and Xiaomi are identified by name and SwitchBot models by service data. An
  advertisement with no manufacturer or service data of its own (only a new RSSI or name) publishes nothing, and
  manufacturer data from before a gap of `NO_CONTACT_MS` isn't used again.

Each registered sensor also gets a simple no-contact watchdog: if no advertisement arrives for
`NO_CONTACT_MS` (5 minutes — several times the typical multi-second advertisement interval for these
sensors), its `reachable` path is set `false`.

Since server 2.34.0 (signalk-server#3089) the local BLE provider pauses discovery while _any_ plugin sets
up a GATT connection — from `Connect` until services resolve, capped at 60s per pause — so other plugins'
connects (bluetti, einklabel, ...) cause gaps in this plugin's advertisement stream. Normally a few seconds
and well inside `NO_CONTACT_MS`, but a device stuck in a connect/retry loop elsewhere can chain enough pauses
to trip the watchdog on otherwise-healthy sensors. If `reachable` flaps to `false` for every sensor at
once, look at other plugins' GATT connects before suspecting this plugin or the sensors.

A registered sensor whose decoder declares `providesPressure: true` (currently only `ruuvitag`) can
optionally be designated the plugin-level `outsidePressureSource` (a MAC, set via the config screen's
top-level dropdown — see "Config screen"). Its pressure reading is then cross-published to
`environment.outside.pressure` — the SignalK-spec path other plugins (barometer trend, etc.) expect,
which already has server-provided units metadata — in addition to its own `environment.<zone>.pressure`.
This is a plain extra `values` entry appended in `_publish()`, not routed through `path-mapper.js`'s
templating, since the target path is fixed rather than per-sensor; it's skipped when the sensor's own
zone already resolves to `outside`, to avoid publishing the identical path twice in one update.

## Module responsibilities

- **`index.js`** — Plugin lifecycle (`start`/`stop`) and config schema. `plugin.schema` is a function (not
  a static object) so the server re-evaluates it — and picks up newly recognized devices — every time the
  config UI is opened; see "Config screen" below. Errors if `app.bleApi` isn't present (server < 2.31.0 or
  no BLE provider registered) rather than falling back to any direct-hardware path.

- **`lib/ble-advertisement.js`** — Normalizes a raw `BLEAdvertisement` from the BLE Manager API into the
  shape decoders expect. The API's `manufacturerData`/`serviceData` arrive as hex-encoded strings keyed by
  manufacturer ID / service UUID (not Buffers) — this is the one place that hex-decodes them.

- **`lib/decoders/*.js`** — One module per sensor model/family, each a pure `{ id, name, domain, identify(adv),
  decode(adv) }` with no BLE or SignalK dependencies (trivially unit-testable against synthetic buffers).
  Currently: `switchbot-th` (SwitchBot Meter / WoSensorTH, and Indoor/Outdoor Thermo-Hygrometer / WoSensorTHO),
  `switchbot-meter-plus` (SwitchBot Meter Plus; both use `switchbot-common.js`, which isn't a decoder),
  `ruuvitag` (RuuviTag data format 5), `xiaomi-atc` (Xiaomi LYWSD03MMC running the pvvx/atc1441 custom
  firmware), `govee` (Govee H5074/H5075), `switchbot-leak` (SwitchBot Water Leak Detector — identified by
  service-data model byte `&`/0x06, readings in MAC-prefixed manufacturer data). `switchbot-th` accepts 12 bytes of
  MAC-prefixed manufacturer data without service data, since the outdoor meter's model is only in its scan response;
  a Curtain or Keypad looks the same until its service data is heard. The outdoor SwitchBot meter and RuuviTag are
  the actively-used/best-tested pair;
  the rest are best-effort community coverage. A decoder may also declare `providesPressure: true` (a
  model-family capability flag — some RuuviTag hardware variants, e.g. the Pro IP68, never emit a pressure
  value at all, so `sensor-manager` decodes every recognized device's advertisements and only marks a device
  `providesPressure` (sticky for the session) once it has actually decoded a pressure value) — see
  `outsidePressureSource` above. `identifiedByName: true` says that `identify()` needs the advertised name, and
  `humidityOver100: true` that the format documents humidity over 100% (RuuviTag).

- **`lib/sensor-types.js`** — `identifySensorType()` picks the decoder, and `decodeSensor()` runs it and leaves out
  physically impossible values (temperature at or below 0 K, ratios outside 0-1), so decoders needn't each check.

- **`lib/path-mapper.js`** — SignalK path templates, units, and battery-low zones, plus the `{zone}`/
  `{sensorId}` substitution and delta-building logic. The path/unit conventions themselves (e.g.
  `environment.{zone}.temperature` in Kelvin, `sensors.{sensorId}.battery.strength` as a 0-1 ratio with
  low-battery zones) are reused from
  [bt-sensors-plugin-sk](https://github.com/naugehyde/bt-sensors-plugin-sk)'s `plugin_defaults.json` so
  this plugin's output lines up with dashboards/alarms built against that plugin's conventions — but none
  of its code, dependencies, or GATT/connection-based sensor support were carried over. `{sensorId}` is
  just the sensor's `name`, sanitized and lowercased (no MAC) — `buildMetaDelta()` builds the
  SignalK `meta` update published once per value of a sensor, when first heard (units/description/zones from `FIELD_PATHS`) just before its
  first `values` delta, since plugin-defined paths like these have no built-in SignalK-spec metadata and
  without it webapps show raw numbers (e.g. a temperature of `287.04` with no indication it's Kelvin)
  instead of converting/labelling them. A `FIELD_PATHS` entry with a `notification` (currently only `leak`)
  also emits `notifications.<path>` — `alarm` while true, `normal` while false — since booleans can't
  trigger meta zones. `resolveBatteryZones()` turns a sensor's `batteryAlerts` setting (`default`/`custom`/`disabled`)
  into the battery zones for its meta; disabled publishes an explicit `zones: null`, because the server only stops
  watching a path and clears its standing notification on null, not when `zones` is omitted.
  `buildBatteryAlertClearDelta()` sends that null at plugin start too, for named sensors, since one with a dead
  battery never sends the advertisement that would otherwise trigger its meta.

## Config screen

The config UI is a single array field (`sensors`), so the standard SignalK plugin-config form's native
"+ Add Item" button is how a sensor gets registered — there's no custom webapp/React panel here. Each
array item's `mac` field is a `enum`/`enumNames` dropdown built from `sensor-manager`'s recognized-devices
map (label: `<name> — <sensor type> (<mac>)`); it's populated live because `plugin.schema` is a function,
not a static object, so every time the admin UI fetches the schema it reflects whatever the plugin has
seen since it started. This means a sensor must actually be observed at least once (plugin running, sensor
in Bluetooth range) before it can be selected — the schema's `description` says so, and if nothing's been
seen yet the dropdown falls back to a single disabled-looking placeholder entry (an empty `enum` array is
invalid JSON Schema).

`getRecognizedDevices()` is runtime-only and resets on every plugin restart, while a MAC already saved in
`options.sensors` persists across restarts — so without help, a registered sensor's MAC would vanish from
the dropdown's `enum` (and look like data loss) until it happened to broadcast again post-restart.
`index.js`'s `mergeKnownWithConfigured()` merges `getConfiguredDevices()`/`getOutsidePressureSourceMac()`
(sensor-manager's view of `options.sensors` / `options.outsidePressureSource`) into the known-devices list
for any MAC not already recognized this session, so a saved selection always stays selectable. Merged-in
entries have no `sensorTypeName` (only learned by decoding an actual advertisement) — `formatDeviceLabel()`
falls back to "not seen since restart" — and default `providesPressure: false`, so they can't wrongly
appear in the pressure-source dropdown until re-observed confirms what they actually are.

A registered sensor's `zone` (used in `environment.<zone>.*` paths) and `name` (used, sanitized/lowercased, in `sensors.<name>.*` paths; `$source` is
`<plugin id>.<sensor type id>` — so two registered sensors sharing a name will collide
on these paths) are free-text fields the user fills in after picking the MAC — the plugin
doesn't try to infer either. With no `name`, `sensor-manager`'s `_defaultName()` uses the advertised name if
the sensor's advertisements carry one, otherwise its type. It goes by what each advertisement holds, not the
remembered name, and changes only after 10 in a row that disagree. The local provider gives a name just once, so
sensors there have always been published under their type; using the remembered name would move their paths.
Sensors identified by name always use it.

Above the `sensors` array sits one plugin-level field, `outsidePressureSource`: an optional `enum`/`enumNames`
dropdown built the same way as the per-item `mac` field, but filtered to recognized devices whose decoder
declares `providesPressure` _and_ that have actually reported a pressure value this session. Picking a MAC here doesn't register it — it still needs its own `sensors` array
entry — so the schema description says so explicitly.

## Why BLE-Manager-only

Unlike `signalk-bluetti-plugin` (this repo's sibling, which keeps a direct BlueZ D-Bus connection as a
fallback because it needs a stateful GATT session per device), this plugin only ever reads advertisement
broadcasts, which the BLE Manager API already merges from every registered provider. There's no reason to
duplicate that with a second, direct BlueZ scan path — it would just mean two things racing to open the
adapter. The bluetti plugin's `useBleManagerApi` option (default on since its 2.2.0, with the direct path
kept for servers without the BLE Manager or for a known-but-disputed `WriteValue` GATT error) is a GATT
concern, and this plugin never opens a GATT connection at all — so the server's GATT-side BLE fixes (2.34.0:
bounded `connectGATT()`, releasable pending and auto-released claims; 2.35.0: clean plugin shutdown) don't touch it.

## Relationship to bt-sensors-plugin-sk

[bt-sensors-plugin-sk](https://github.com/naugehyde/bt-sensors-plugin-sk) already supports a much larger
set of sensors (including GATT-connected ones like Victron and various BMS chips) and is adding BLE Manager
API support of its own (see its issue #190). This plugin exists because that support isn't there yet and a
narrower, passive-only, BLE-Manager-only plugin was needed sooner; it's expected to be superseded once
upstream lands BLE Manager support, at which point maintaining a separate plugin stops making sense.
