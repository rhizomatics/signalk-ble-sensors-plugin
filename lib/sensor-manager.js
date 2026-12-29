"use strict";

const { normalizeAdvertisement } = require("./ble-advertisement");
const { identifySensorType, decodeSensor } = require("./sensor-types");
const {
  buildBatteryAlertClearDelta,
  buildDelta,
  buildMetaDelta,
  resolveBatteryZones,
  sanitizeZone,
} = require("./path-mapper");

// The SignalK-spec path other plugins (barometer trend, weather routing,
// etc.) expect for the boat's ambient outside pressure — distinct from this
// plugin's own environment.<zone>.pressure paths, which are keyed by
// whatever zone name the user gave each sensor.
const OUTSIDE_PRESSURE_PATH = "environment.outside.pressure";

// If a registered sensor hasn't been heard from in this long, mark its
// "reachable" path false. Advertisement intervals for these sensors are
// typically a few seconds, so 5 minutes is a generous margin against a
// couple of missed beacons.
const NO_CONTACT_MS = 5 * 60 * 1000;

// How many advertisements in a row must lack (or change) the advertised name
// before a sensor with no name override moves to the path that gives it.
const NAME_CHANGE_ADVERTS = 10;

// Devices to remember the last advertisement of. Phones keep changing their
// address, so without a limit this would grow for as long as the server runs.
const MAX_REMEMBERED = 1000;

function normalizeMac(mac) {
  return String(mac).toLowerCase();
}

// Owns the live BLE Manager API subscription and all runtime state: which
// advertised devices have been recognised as a supported sensor type (for
// the config UI's MAC dropdown) and which of those the user has registered
// (for actually publishing SignalK deltas). Talks to app.bleApi and
// app.handleMessage directly, so — like lib/device.js and lib/scanner.js in
// the sibling signalk-bluetti-plugin — it's BLE/SignalK integration glue,
// exercised via the real server rather than unit-tested here; the decoding
// and path-mapping it calls into are deterministic and covered separately.
class SensorManager {
  constructor(app, pluginId, log) {
    this._app = app;
    this._pluginId = pluginId;
    this._log = log;
    this._recognized = new Map(); // normalized mac -> { mac, name, sensorTypeId, sensorTypeName, providesPressure (actually observed), rssi, lastSeen }
    this._configured = new Map(); // normalized mac -> config entry from options.sensors
    this._noContactTimers = new Map(); // normalized mac -> Timeout
    this._remembered = new Map(); // normalized mac -> last known { name, manufacturerData, serviceData, manufacturerDataAt }, least recent first
    this._defaultNames = new Map(); // normalized mac -> { name, misses }, for sensors with no name override
    this._metaSent = new Set(); // "<normalized mac> <name> <tag>" of each value whose units/description meta has been published
    this._unmatchedLogged = new Set(); // normalized macs already debug-logged as unrecognized
    this._outsidePressureSourceMac = null; // normalized mac whose pressure also publishes to environment.outside.pressure
    this._outsidePressureSourceMacRaw = null; // same, original casing, for the config schema
    this._unsubscribe = null;
  }

  configure(options = {}) {
    const sensors = options.sensors || [];
    this._configured = new Map(sensors.filter((s) => s && s.mac).map((s) => [normalizeMac(s.mac), s]));
    this._outsidePressureSourceMacRaw = options.outsidePressureSource || null;
    this._outsidePressureSourceMac = options.outsidePressureSource ? normalizeMac(options.outsidePressureSource) : null;
  }

  // Devices seen so far that matched a known sensor type — used to populate
  // the config schema's MAC dropdown. Devices with no mappable sensor data
  // never make it into this map (see _onAdvertisement).
  getRecognizedDevices() {
    return [...this._recognized.values()];
  }

  // Sensors registered in the config screen, regardless of whether they've
  // been re-observed since the plugin last started — _recognized resets on
  // every restart (it's runtime-only), so without this a MAC the user
  // already registered could vanish from the config dropdown's options until
  // the sensor happens to broadcast again, making a saved selection look
  // like it "disappeared" even though it's still there in options.sensors.
  getConfiguredDevices() {
    return [...this._configured.values()];
  }

  // Same rationale as getConfiguredDevices(), for the single outsidePressureSource pick.
  getOutsidePressureSourceMac() {
    return this._outsidePressureSourceMacRaw;
  }

  start() {
    if (!this._app.bleApi) {
      throw new Error(
        "BLE Manager API (app.bleApi) is not available on this SignalK server — requires server >= 2.31.0.",
      );
    }
    const clearAlerts = buildBatteryAlertClearDelta(this.getConfiguredDevices(), this._pluginId);
    if (clearAlerts) this._app.handleMessage(this._pluginId, clearAlerts);
    this._unsubscribe = this._app.bleApi.onAdvertisement(this._pluginId, (adv) => this._onAdvertisement(adv));
  }

  stop() {
    if (this._unsubscribe) {
      this._unsubscribe();
      this._unsubscribe = null;
    }
    for (const timer of this._noContactTimers.values()) clearTimeout(timer);
    this._noContactTimers.clear();
  }

  _onAdvertisement(rawAdv) {
    let received;
    try {
      received = normalizeAdvertisement(rawAdv);
    } catch (err) {
      this._log(`Failed to parse advertisement from ${rawAdv && rawAdv.mac}: ${err.message}`);
      return;
    }

    const normMac = normalizeMac(received.mac);
    const adv = this._mergeWithRemembered(normMac, received);
    // Nothing new to publish, e.g. only the RSSI or name changed
    if (received.manufacturerData.size === 0 && received.serviceData.size === 0) return;

    const sensorType = identifySensorType(adv);
    if (!sensorType) {
      this._logUnmatchedOnce(adv);
      // Service data can show that a device isn't the sensor it was taken for
      this._recognized.delete(normMac);
      return; // no mappable sensor data — ignore
    }

    const config = this._configured.get(normMac);
    const isActive = !!config && config.enabled !== false;

    // Decoded for every recognised device (not just registered ones) so the
    // config screen can tell whether this particular device actually reports
    // pressure — the decoder's providesPressure flag is only a model-family
    // capability, and sensor-less variants (e.g. RuuviTag Pro IP68) broadcast
    // the "not available" sentinel instead. Decoding is a few buffer reads.
    let values;
    let decodeError = null;
    try {
      values = decodeSensor(sensorType, adv);
    } catch (err) {
      decodeError = err;
    }

    const previous = this._recognized.get(normMac);
    const reportsPressure =
      !!sensorType.providesPressure &&
      ((previous && previous.providesPressure) ||
        (!!values && typeof values.pressure === "number" && !Number.isNaN(values.pressure)));
    this._recognized.set(normMac, {
      mac: adv.mac,
      name: adv.name,
      sensorTypeId: sensorType.id,
      sensorTypeName: sensorType.name,
      // Sticky once observed, so one odd advertisement can't drop a device
      // from the pressure-source dropdown mid-session.
      providesPressure: reportsPressure,
      rssi: adv.rssi,
      lastSeen: Date.now(),
    });

    if (!isActive) return;

    if (decodeError) {
      this._log(`Failed to decode ${sensorType.name} advertisement from ${adv.mac}: ${decodeError.message}`);
      return;
    }
    values.rssi = adv.rssi;
    values.reachable = true;

    const name = config.name || this._defaultName(normMac, sensorType, received.name, adv.name);
    this._publish(adv, name, config, sensorType, values);
    this._scheduleNoContactCheck(normMac, adv, name, config, sensorType);
  }

  // Adds what earlier advertisements said to what this one leaves out. The
  // server's local provider passes on only the properties that changed, so it
  // gives a name once, and a scan response's service data may come separately
  // from the manufacturer data or be missed. Decoders need them together.
  _mergeWithRemembered(normMac, received) {
    const last = this._remembered.get(normMac);
    const now = Date.now();
    const hasManufacturerData = received.manufacturerData.size > 0;
    // Readings from before a gap in contact are too old to publish again
    const isRecent = !!last && now - last.manufacturerDataAt < NO_CONTACT_MS;
    const merged = {
      ...received,
      name: received.name || (last ? last.name : ""),
      manufacturerData: new Map([...(isRecent ? last.manufacturerData : []), ...received.manufacturerData]),
      serviceData: new Map([...(last ? last.serviceData : []), ...received.serviceData]),
    };
    this._remembered.delete(normMac); // so that it goes to the end
    this._remembered.set(normMac, {
      name: merged.name,
      manufacturerData: merged.manufacturerData,
      serviceData: merged.serviceData,
      manufacturerDataAt: hasManufacturerData || !last ? now : last.manufacturerDataAt,
    });
    if (this._remembered.size > MAX_REMEMBERED) this._remembered.delete(this._remembered.keys().next().value);
    return merged;
  }

  // The name in the paths of a sensor with no name override: its advertised
  // name, or its type if its advertisements have none. Judged on what each
  // advertisement holds rather than the remembered name, because sensors that
  // give a name only now and then have always been published under their type.
  // Kept until the other has been the case for a while, so that the odd
  // advertisement with or without a name doesn't move the paths.
  _defaultName(normMac, sensorType, receivedName, rememberedName) {
    if (sensorType.identifiedByName) return rememberedName;
    const name = receivedName || sensorType.name;
    const current = this._defaultNames.get(normMac);
    if (current && current.name !== name && ++current.misses < NAME_CHANGE_ADVERTS) return current.name;
    this._defaultNames.set(normMac, { name, misses: 0 });
    return name;
  }

  // Debug aid for "my sensor isn't showing up in the dropdown": logs the raw
  // manufacturer/service data of a device that broadcasts a payload but
  // doesn't match any decoder's identify(), once per MAC, so a user can
  // enable plugin debug logging and paste the output when filing an issue
  // for an unsupported sensor/firmware variant. Devices with no payload at
  // all (phones, fitness trackers, RSSI-only beacons) are skipped as noise.
  _logUnmatchedOnce(adv) {
    if (adv.manufacturerData.size === 0 && adv.serviceData.size === 0) return;
    const normMac = normalizeMac(adv.mac);
    if (this._unmatchedLogged.has(normMac)) return;
    this._unmatchedLogged.add(normMac);

    const mfg = [...adv.manufacturerData.entries()].map(([id, buf]) => `0x${id.toString(16)}:${buf.toString("hex")}`);
    const svc = [...adv.serviceData.entries()].map(([uuid, buf]) => `${uuid}:${buf.toString("hex")}`);
    this._log(
      `No known sensor type matched ${adv.mac} (name: "${adv.name}"). manufacturerData=[${mfg.join(", ")}] serviceData=[${svc.join(", ")}]`,
    );
  }

  _publish(adv, name, config, sensorType, values) {
    const zone = config.zone;
    const source = `${this._pluginId}.${sensorType.id}`;

    const normMac = normalizeMac(adv.mac);
    // Per value, not per sensor: a sensor's first advertisement may not have
    // them all, e.g. a SwitchBot battery level comes in the scan response
    const metaKey = (tag) => `${normMac} ${name} ${tag}`;
    const newTags = Object.keys(values).filter((tag) => !this._metaSent.has(metaKey(tag)));
    if (newTags.length > 0) {
      const { zones: batteryZones, error } = resolveBatteryZones(config);
      if (error && newTags.includes("battStrength")) this._log(`${name} (${adv.mac}): ${error}`);
      const newValues = Object.fromEntries(newTags.map((tag) => [tag, values[tag]]));
      const meta = buildMetaDelta({ name, zone, values: newValues, source, batteryZones });
      if (meta) this._app.handleMessage(this._pluginId, meta);
      for (const tag of newTags) this._metaSent.add(metaKey(tag));
    }

    const delta = buildDelta({ name, zone, values, source });

    // Optionally cross-publish this sensor's pressure to the SignalK-spec
    // environment.outside.pressure path (which already has server-provided
    // units metadata, unlike our own environment.<zone>.* paths — no meta
    // delta needed here) so other plugins that expect it there — barometer
    // trend, weather routing — can use it without knowing this plugin's zone
    // naming. Skipped when the sensor's own zone already resolves there, to
    // avoid publishing the identical path twice in one update.
    if (
      this._outsidePressureSourceMac === normMac &&
      typeof values.pressure === "number" &&
      !Number.isNaN(values.pressure) &&
      sanitizeZone(zone) !== "outside"
    ) {
      const outsidePressureDelta = {
        updates: [
          {
            $source: source,
            timestamp: new Date().toISOString(),
            values: [{ path: OUTSIDE_PRESSURE_PATH, value: values.pressure }],
          },
        ],
      };
      this._app.handleMessage(this._pluginId, outsidePressureDelta);
    }

    if (delta) this._app.handleMessage(this._pluginId, delta);
  }

  _scheduleNoContactCheck(normMac, adv, name, config, sensorType) {
    const existing = this._noContactTimers.get(normMac);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this._noContactTimers.delete(normMac);
      this._publish(adv, name, config, sensorType, { reachable: false });
    }, NO_CONTACT_MS);
    timer.unref?.();
    this._noContactTimers.set(normMac, timer);
  }
}

module.exports = SensorManager;
