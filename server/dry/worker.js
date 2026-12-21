var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// gtfs-rt.mjs
var StopRelationship = { SCHEDULED: 0, SKIPPED: 1, NO_DATA: 2 };
var TripRelationship = { SCHEDULED: 0, ADDED: 1, UNSCHEDULED: 2, CANCELED: 3 };
var decoder = new TextDecoder();
var Reader = class {
  static {
    __name(this, "Reader");
  }
  constructor(bytes) {
    this.bytes = bytes;
    this.pos = 0;
  }
  // Unsigned varint as a Number. Exact up to 2^53, which covers every field read here (times are ~2^31).
  varint() {
    const bytes = this.bytes;
    let byte = bytes[this.pos++];
    if (byte < 128) return byte;
    let result = byte & 127;
    let factor = 128;
    for (let i = 1; i < 10; i++) {
      if (this.pos >= bytes.length) throw new Error("Varint tronqu\xE9");
      byte = bytes[this.pos++];
      result += (byte & 127) * factor;
      if (byte < 128) return result;
      factor *= 128;
    }
    throw new Error("Varint invalide");
  }
  // int32: negative values are sign-extended to 10 bytes. Only the low 32 bits matter: the first 5 bytes.
  int32() {
    const bytes = this.bytes;
    let low = 0;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= bytes.length) throw new Error("Varint tronqu\xE9");
      const byte = bytes[this.pos++];
      if (i < 5) low |= (byte & 127) << 7 * i;
      if (byte < 128) return low | 0;
    }
    throw new Error("Varint invalide");
  }
  // Returns the end offset of the length-delimited field that starts here.
  end(limit) {
    const length = this.varint();
    const end = this.pos + length;
    if (end > limit) throw new Error("Message tronqu\xE9");
    return end;
  }
  string(limit) {
    const end = this.end(limit);
    const value = decoder.decode(this.bytes.subarray(this.pos, end));
    this.pos = end;
    return value;
  }
  skip(wireType, limit) {
    if (wireType === 0) this.varint();
    else if (wireType === 1) this.pos += 8;
    else if (wireType === 2) this.pos = this.end(limit);
    else if (wireType === 5) this.pos += 4;
    else throw new Error(`Type de champ protobuf non g\xE9r\xE9 : ${wireType}`);
    if (this.pos > limit) throw new Error("Champ tronqu\xE9");
  }
};
function decodeTripUpdates(buffer) {
  const r = new Reader(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));
  const limit = r.bytes.length;
  const feed = { timestamp: null, fullDataset: true, tripUpdates: [] };
  while (r.pos < limit) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 1 && wire === 2) header(r, r.end(limit), feed);
    else if (field === 2 && wire === 2) {
      const update = entity(r, r.end(limit));
      if (update) feed.tripUpdates.push(update);
    } else r.skip(wire, limit);
  }
  return feed;
}
__name(decodeTripUpdates, "decodeTripUpdates");
function header(r, end, feed) {
  while (r.pos < end) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 2 && wire === 0) feed.fullDataset = r.varint() === 0;
    else if (field === 3 && wire === 0) feed.timestamp = r.varint();
    else r.skip(wire, end);
  }
}
__name(header, "header");
function entity(r, end) {
  let deleted = false;
  let update = null;
  while (r.pos < end) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 2 && wire === 0) deleted = r.varint() !== 0;
    else if (field === 3 && wire === 2) update = tripUpdate(r, r.end(end));
    else r.skip(wire, end);
  }
  return deleted ? null : update;
}
__name(entity, "entity");
function tripUpdate(r, end) {
  const update = { trip: null, stops: [], timestamp: null, delay: null };
  while (r.pos < end) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 1 && wire === 2) update.trip = trip(r, r.end(end));
    else if (field === 2 && wire === 2) update.stops.push(stopTimeUpdate(r, r.end(end)));
    else if (field === 4 && wire === 0) update.timestamp = r.varint();
    else if (field === 5 && wire === 0) update.delay = r.int32();
    else r.skip(wire, end);
  }
  update.trip ??= { tripId: "", startTime: "", startDate: "", relationship: 0, routeId: "", directionId: null };
  return update;
}
__name(tripUpdate, "tripUpdate");
function trip(r, end) {
  const result = { tripId: "", startTime: "", startDate: "", relationship: 0, routeId: "", directionId: null };
  while (r.pos < end) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 1 && wire === 2) result.tripId = r.string(end);
    else if (field === 2 && wire === 2) result.startTime = r.string(end);
    else if (field === 3 && wire === 2) result.startDate = r.string(end);
    else if (field === 4 && wire === 0) result.relationship = r.varint();
    else if (field === 5 && wire === 2) result.routeId = r.string(end);
    else if (field === 6 && wire === 0) result.directionId = r.varint();
    else r.skip(wire, end);
  }
  return result;
}
__name(trip, "trip");
function stopTimeUpdate(r, end) {
  const result = { sequence: null, stopId: "", arrival: null, departure: null, relationship: 0 };
  while (r.pos < end) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 1 && wire === 0) result.sequence = r.varint();
    else if (field === 2 && wire === 2) result.arrival = stopTimeEvent(r, r.end(end));
    else if (field === 3 && wire === 2) result.departure = stopTimeEvent(r, r.end(end));
    else if (field === 4 && wire === 2) result.stopId = r.string(end);
    else if (field === 5 && wire === 0) result.relationship = r.varint();
    else r.skip(wire, end);
  }
  return result;
}
__name(stopTimeUpdate, "stopTimeUpdate");
function stopTimeEvent(r, end) {
  let delay = null;
  let time = null;
  while (r.pos < end) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 1 && wire === 0) delay = r.int32();
    else if (field === 2 && wire === 0) time = r.varint();
    else r.skip(wire, end);
  }
  return delay === null && time === null ? null : { delay, time };
}
__name(stopTimeEvent, "stopTimeEvent");

// delay-history.mjs
var TRIP_GONE_SECONDS = 15 * 60;
var STOP_PASSED_SECONDS = 2 * 60;
var MAX_TRIPS_IN_MEMORY = 2e4;
var MAX_HISTORY_DAYS = 14;
var SERVICE_DATE = /^\d{8}$/;
var PAGE_SQL = `SELECT * FROM delay_trips WHERE (service_date, trip_id) > (?, ?)
  ORDER BY service_date, trip_id LIMIT ?`;
var DelayCollector = class {
  static {
    __name(this, "DelayCollector");
  }
  constructor(sql) {
    this.sql = sql;
    this.trips = /* @__PURE__ */ new Map();
    this.written = 0;
    this.lastSnapshot = null;
    sql.exec(`CREATE TABLE IF NOT EXISTS delay_trips (
      service_date TEXT NOT NULL, trip_id TEXT NOT NULL, route_id TEXT NOT NULL, direction_id INTEGER,
      start_time TEXT NOT NULL, cancelled INTEGER NOT NULL, trip_delay INTEGER, stops TEXT NOT NULL,
      first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
      PRIMARY KEY (service_date, trip_id)
    ) WITHOUT ROWID`);
    sql.exec(`CREATE TABLE IF NOT EXISTS delay_days (
      service_date TEXT PRIMARY KEY, trips INTEGER NOT NULL, cancelled INTEGER NOT NULL, stops INTEGER NOT NULL
    ) WITHOUT ROWID`);
    if (!sql.exec("SELECT 1 FROM delay_days LIMIT 1").toArray().length) {
      sql.exec(`INSERT INTO delay_days SELECT service_date, COUNT(*), SUM(cancelled), SUM(json_array_length(stops))
        FROM delay_trips GROUP BY service_date`);
    }
  }
  /** Merges one decoded snapshot (see gtfs-rt.mjs). Snapshots not newer than the previous one are ignored. */
  ingest(feed) {
    const now = feed.timestamp;
    if (!now || !feed.fullDataset || this.lastSnapshot && now <= this.lastSnapshot) return false;
    this.lastSnapshot = now;
    const seen = /* @__PURE__ */ new Set();
    for (const update of feed.tripUpdates) {
      const { tripId, startDate } = update.trip;
      if (!tripId || !SERVICE_DATE.test(startDate)) continue;
      const key = `${startDate}|${tripId}`;
      let trip2 = this.trips.get(key);
      if (!trip2) {
        trip2 = {
          serviceDate: startDate,
          tripId,
          routeId: update.trip.routeId,
          directionId: update.trip.directionId,
          startTime: update.trip.startTime,
          cancelled: false,
          delay: null,
          stops: /* @__PURE__ */ new Map(),
          firstSeen: now
        };
        this.trips.set(key, trip2);
      }
      trip2.lastSeen = now;
      const cancelled = update.trip.relationship === TripRelationship.CANCELED;
      trip2.cancelled = seen.has(key) ? trip2.cancelled && cancelled : cancelled;
      seen.add(key);
      if (update.delay !== null) trip2.delay = update.delay;
      for (const stop of update.stops) mergeStop(trip2.stops, stop, now);
    }
    return true;
  }
  /** Trips in progress as plain data, saved after each snapshot: Cloudflare restarts the object every few minutes. */
  save() {
    return {
      lastSnapshot: this.lastSnapshot,
      trips: [...this.trips.values()].map((trip2) => ({ ...trip2, stops: [...trip2.stops.values()] }))
    };
  }
  /** Takes back what save() returned, in a new instance. Returns how many trips were restored. */
  restore(saved) {
    if (!saved || !Array.isArray(saved.trips)) return 0;
    this.lastSnapshot = saved.lastSnapshot ?? null;
    for (const trip2 of saved.trips) {
      this.trips.set(`${trip2.serviceDate}|${trip2.tripId}`, { ...trip2, stops: new Map(trip2.stops.map((stop) => [stop[0], stop])) });
    }
    return saved.trips.length;
  }
  /** Writes the trips that have left the feed. Returns how many rows were written. */
  flush({ all = false } = {}) {
    let count = 0;
    const overflow = Math.max(0, this.trips.size - MAX_TRIPS_IN_MEMORY);
    const days = /* @__PURE__ */ new Map();
    for (const [key, trip2] of this.trips) {
      if (all || count < overflow || this.lastSnapshot - trip2.lastSeen >= TRIP_GONE_SECONDS) {
        const added = this.write(trip2);
        const day2 = days.get(trip2.serviceDate) || [0, 0, 0];
        days.set(trip2.serviceDate, day2.map((total, i) => total + added[i]));
        this.trips.delete(key);
        count++;
      }
    }
    for (const [date, [trips, cancelled, stops]] of days) {
      this.sql.exec(
        `INSERT INTO delay_days VALUES (?, ?, ?, ?) ON CONFLICT(service_date) DO UPDATE SET
        trips = trips + excluded.trips, cancelled = cancelled + excluded.cancelled, stops = stops + excluded.stops`,
        date,
        trips,
        cancelled,
        stops
      );
    }
    this.written += count;
    return count;
  }
  write(trip2) {
    const stops = new Map(trip2.stops);
    const existing = this.sql.exec(
      "SELECT stops, first_seen FROM delay_trips WHERE service_date = ? AND trip_id = ?",
      trip2.serviceDate,
      trip2.tripId
    ).toArray()[0];
    const before = existing ? JSON.parse(existing.stops) : [];
    for (const stop of before) {
      const current = stops.get(stop[0]);
      if (stop[6] || !current) stops.set(stop[0], stop);
    }
    this.sql.exec(
      `INSERT OR REPLACE INTO delay_trips VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      trip2.serviceDate,
      trip2.tripId,
      trip2.routeId,
      trip2.directionId,
      trip2.startTime,
      trip2.cancelled ? 1 : 0,
      trip2.delay,
      JSON.stringify([...stops.values()]),
      Math.min(trip2.firstSeen, existing?.first_seen ?? Infinity),
      trip2.lastSeen
    );
    return [existing ? 0 : 1, !existing && trip2.cancelled ? 1 : 0, stops.size - before.length];
  }
  /** Deletes the trips older than `days` days before `now` (seconds). */
  purge(now, days) {
    const cutoff = new Date((now - days * 86400) * 1e3).toISOString().slice(0, 10).replaceAll("-", "");
    this.sql.exec("DELETE FROM delay_trips WHERE service_date < ?", cutoff);
    this.sql.exec("DELETE FROM delay_days WHERE service_date < ?", cutoff);
  }
  /** One page of stored trips, ordered by (service_date, trip_id), strictly after `after` ("date|trip"). */
  page({ since = "00000000", after = "", limit = 1e3 } = {}) {
    const [afterDate, afterTrip = ""] = after.split("|");
    const start = afterDate >= since ? [afterDate, afterTrip] : [since, ""];
    return this.sql.exec(PAGE_SQL, ...start, limit).toArray();
  }
  /** Reads only the per-day counters (at most delay_history_days rows). */
  status() {
    const days = this.sql.exec("SELECT * FROM delay_days ORDER BY service_date").toArray();
    return {
      inMemory: this.trips.size,
      writtenSinceStart: this.written,
      lastSnapshot: this.lastSnapshot,
      trips: days.reduce((total, day2) => total + day2.trips, 0),
      days: days.length,
      first: days[0]?.service_date ?? null,
      last: days.at(-1)?.service_date ?? null,
      perDay: days.map((day2) => [day2.service_date, day2.trips, day2.cancelled, day2.stops])
    };
  }
};
function mergeStop(stops, stop, now) {
  const key = stop.sequence ?? (stop.stopId ? `id:${stop.stopId}` : null);
  if (key === null) return;
  const previous = stops.get(key);
  if (previous?.[6]) return;
  if (stop.relationship === StopRelationship.NO_DATA) return;
  if (stop.relationship === StopRelationship.SKIPPED) {
    stops.set(key, [key, stop.stopId, null, null, null, 1, 0]);
    return;
  }
  const kind = stop.arrival ? "a" : stop.departure ? "d" : null;
  if (!kind) return;
  const event = kind === "a" ? stop.arrival : stop.departure;
  const frozen = event.time !== null && event.time < now - STOP_PASSED_SECONDS ? 1 : 0;
  stops.set(key, [key, stop.stopId, kind, event.delay, event.time, 0, frozen]);
}
__name(mergeStop, "mergeStop");

// dashboard.mjs
var metrics = [
  ["upstream_calls", "Appels Belgian Mobility", "#9c2679"],
  ["cache_hits", "R\xE9ponses du cache", "#236a60"],
  ["rate_limited", "R\xE9ponses 429", "#9a5813"],
  ["upstream_errors", "Erreurs fournisseur", "#a32c3d"]
];
var feeds = [
  ["vehicle-position", "Positions"],
  ["trip-update", "Pr\xE9visions"],
  ["alert", "Alertes"]
];
var number = new Intl.NumberFormat("fr-BE");
var shortDate = /* @__PURE__ */ __name((date) => date.slice(8) + "/" + date.slice(5, 7), "shortDate");
function dashboard(settings, dates, rows, nonce, delays = {}) {
  const today = dates.at(-1);
  const totals = metrics.map(([metric]) => rows.reduce((sum, row) => sum + (row.date === today && row.metric === metric ? row.total : 0), 0));
  const fields = [
    ["max_calls_per_minute", "Plafond par minute", 1, 600, "Partag\xE9 entre les trois flux."],
    ["min_interval_seconds", "Intervalle minimal (s)", 0, 86400, "Temps entre deux appels au fournisseur."],
    ["cache_ttl_seconds", "Cache du direct (s)", 0, 86400, "Positions et pr\xE9visions."],
    ["alert_cache_seconds", "Cache des alertes (s)", 0, 86400, "600 secondes par d\xE9faut."]
  ];
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Administration \xB7 Letec+</title>
<style nonce="${nonce}">
:root{color-scheme:light;--ink:#251826;--muted:#645b68;--brand:#852264;--line:#e8dfe7}
*{box-sizing:border-box}body{margin:0;background:#f8f4f7;color:var(--ink);font:15px/1.5 "Inter",system-ui,sans-serif}
header{background:#30152c;color:white;border-bottom:4px solid #e7a3d3}
.wrap{max-width:1160px;margin:auto;padding-inline:clamp(16px,4vw,44px)}
.nav,.section-head,.actions{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.nav{padding-block:16px}.brand{display:flex;align-items:center;gap:12px;font-size:21px;font-weight:800}
.logo{display:grid;place-items:center;width:42px;height:42px;border-radius:12px;background:#f9dc65;color:#30152c;font-size:20px}
a{color:inherit;text-underline-offset:4px}main{padding-block:32px 56px}
h1,h2,p{margin:0}h1{font-size:clamp(28px,5vw,42px);letter-spacing:-.05em;line-height:1.15}
h2{font-size:20px;letter-spacing:-.025em}.muted,small{color:var(--muted)}.intro p{margin-top:7px}
.badge{border-radius:100px;padding:6px 12px;background:#f1e4ed;color:#61204e;font-weight:650}
.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-block:20px}
.panel,.stat{background:white;border:1px solid var(--line);border-radius:17px}
.stat{padding:14px 16px;border-top:3px solid #9c2679}.stat strong{display:block;font-size:30px;font-variant-numeric:tabular-nums}
.stat:nth-child(2){border-top-color:#236a60}.stat:nth-child(3){border-top-color:#9a5813}.stat:nth-child(4){border-top-color:#a32c3d}
.layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(270px,340px);gap:16px;align-items:start}
.panel{padding:clamp(14px,3vw,22px);margin-bottom:16px}.section-head{margin-bottom:14px}
button,select,input{font:inherit}select,input[type=number],input[type=password]{border:1px solid #bfb2bd;border-radius:8px;padding:8px 10px;background:#fff;color:var(--ink)}
label,fieldset{min-width:0}fieldset{border:0;border-top:1px solid var(--line);padding:12px 0 0;margin:18px 0}
legend{font-weight:700;padding-right:8px}.fields{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.field{display:grid;gap:4px;font-weight:600}.field input{width:100%}small{font-weight:400;font-size:12px}
.check{display:flex;gap:8px;align-items:center;margin-block:8px}input[type=checkbox]{accent-color:var(--brand)}
button{border:0;border-radius:9px;padding:9px 13px;background:var(--brand);color:white;font-weight:650;cursor:pointer}
button:disabled{opacity:.55}output{color:#86253f}:focus-visible{outline:2px solid #852264;outline-offset:3px}
.filters{display:flex;gap:8px;flex-wrap:wrap}.filters label{display:grid;gap:3px;font-size:13px}
.chart{height:210px;display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px;margin-top:18px}
.axis{display:flex;flex-direction:column;justify-content:space-between;font-size:11px;color:var(--muted);text-align:right}
.bars{display:flex;align-items:end;gap:clamp(2px,1vw,8px);border-bottom:1px solid #baabb8;background:repeating-linear-gradient(to top,transparent 0,transparent calc(25% - 1px),#eee7ed calc(25% - 1px),#eee7ed 25%)}
.bar{flex:1;min-width:0;background:var(--series,#9c2679);border-radius:4px 4px 0 0}
.dates{display:flex;justify-content:space-between;font-size:12px;color:var(--muted);margin:6px 0 0 28px}
.table-wrap{overflow:auto}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;white-space:nowrap}
th,td{padding:8px;border-bottom:1px solid var(--line);text-align:right}th:first-child,td:first-child{text-align:left}thead th{font-size:12px;color:var(--muted)}
@media(max-width:820px){.layout{grid-template-columns:1fr}.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}}
</style></head><body>
<header><div class="wrap nav"><div class="brand"><span class="logo" aria-hidden="true">L+</span> Letec+</div><a href="/admin">Actualiser</a></div></header>
<main class="wrap">
<div class="section-head intro"><div><h1>Administration du relais</h1><p class="muted">Belgian Mobility \xB7 Activit\xE9 du ${shortDate(today)} (UTC)</p></div>
<span class="badge">${settings.enabled ? settings.api_key ? "Cl\xE9 configur\xE9e" : "Acc\xE8s public" : "Flux suspendus"}</span></div>
<div class="metrics">${metrics.map(([, label], i) => `<div class="stat"><span>${label}</span><strong>${number.format(totals[i])}</strong></div>`).join("")}</div>
<div class="layout"><div>
<section class="panel"><div class="section-head"><h2>Activit\xE9 par jour</h2><div class="filters">
<label>Flux<select id="feed"><option value="">Tous les flux</option>${feeds.map(([id, label]) => `<option value="${id}">${label}</option>`).join("")}</select></label>
<label>P\xE9riode<select id="period"><option value="7">7 jours</option><option value="30">30 jours</option></select></label>
<label>Indicateur<select id="metric">${metrics.map(([id, label]) => `<option value="${id}">${label}</option>`).join("")}</select></label>
</div></div><div class="chart" id="chart" aria-hidden="true"><div class="axis"></div><div class="bars"></div></div>
<div class="dates" aria-hidden="true"></div><p id="empty" class="muted" hidden>Aucune activit\xE9 enregistr\xE9e pour cette s\xE9lection.</p></section>
<section class="panel"><div class="section-head"><h2>Historique d\u2019utilisation</h2><span class="muted">Dates UTC</span></div>
<div class="table-wrap"><table><thead><tr><th scope="col">Date</th><th scope="col">Appels</th><th scope="col">Cache</th><th scope="col">Limites</th><th scope="col">Erreurs</th></tr></thead><tbody id="history"></tbody></table></div></section>
</div><section class="panel"><h2>Param\xE8tres</h2>
<form method="post" action="/admin/settings">
<label class="check"><input type="checkbox" name="enabled" ${settings.enabled ? "checked" : ""}> Activer les flux TEC</label>
<fieldset><legend>Fr\xE9quence et cache</legend><div class="fields">
${fields.map(([id, label, min, max, hint]) => `<label class="field">${label}<input name="${id}" type="number" value="${settings[id]}" min="${min}" max="${max}" required><small>${hint}</small></label>`).join("")}
</div></fieldset>
<fieldset><legend>Historique des retards</legend>
<label class="check"><input type="checkbox" name="collect_delays" ${settings.collect_delays ? "checked" : ""}> Collecter les retards</label>
<small>Demande une cl\xE9 Belgian Mobility. ${delays.trips ? `${number.format(delays.trips)} courses sur ${delays.days} jour(s) (${delays.first} \u2192 ${delays.last}), ${number.format(delays.inMemory ?? 0)} en cours.` : "Aucune course enregistr\xE9e."}</small>
<div class="fields"><label class="field">Intervalle (secondes)<input name="delay_collect_seconds" type="number" value="${settings.delay_collect_seconds}" min="60" max="1800" required><small>TEC garde chaque course environ une heure apr\xE8s son dernier arr\xEAt : 5 min suffisent.</small></label>
<label class="field">Conservation (jours)<input name="delay_history_days" type="number" value="${settings.delay_history_days}" min="1" max="${MAX_HISTORY_DAYS}" required><small>Les courses plus anciennes sont effac\xE9es ; l\u2019export du lundi garde la suite.</small></label></div>
${delays.lastSnapshot ? `<small>Dernier instantan\xE9 : ${new Date(delays.lastSnapshot * 1e3).toISOString().slice(0, 16).replace("T", " ")} UTC. Export : <code>GET /history/trips</code>, \xE9tat public : <a href="/history/status">/history/status</a>.</small>` : ""}</fieldset>
<fieldset><legend>Cl\xE9 Belgian Mobility</legend><label class="field">Nouvelle cl\xE9<input name="api_key" type="password" autocomplete="new-password" maxlength="512"><small>Laisse vide pour conserver la cl\xE9 actuelle. Un nouveau secret BMC_API_KEY remplace la cl\xE9 saisie ici.</small></label>
<label class="check"><input name="remove_key" type="checkbox"> Retirer la cl\xE9</label></fieldset>
<div class="actions"><button>Enregistrer</button><output role="status"></output></div>
</form></section></div></main>
<script nonce="${nonce}">
const dates = ${JSON.stringify(dates)};
const rows = ${JSON.stringify(rows).replaceAll("<", "\\u003c")};
const metrics = ${JSON.stringify(metrics)};
const feed = document.querySelector("#feed");
const period = document.querySelector("#period");
const metric = document.querySelector("#metric");
const format = new Intl.NumberFormat("fr-BE");
const chart = document.querySelector("#chart");
function render() {
  const days = dates.slice(-Number(period.value));
  const summaries = days.map(date => {
    const values = Object.fromEntries(metrics.map(([id]) => [id, 0]));
    for (const row of rows) {
      if (row.date === date && (!feed.value || row.feed === feed.value)) values[row.metric] += row.total;
    }
    return { date, values };
  });
  const peak = Math.max(0, ...summaries.map(item => item.values[metric.value]));
  const scale = Math.max(4, Math.ceil(peak / 4) * 4);
  const axis = chart.querySelector(".axis");
  const bars = chart.querySelector(".bars");
  bars.style.setProperty("--series", metrics.find(([id]) => id === metric.value)[2]);
  axis.replaceChildren(...[4, 3, 2, 1, 0].map(step => {
    const tick = document.createElement("span");
    tick.textContent = format.format(scale * step / 4);
    return tick;
  }));
  bars.replaceChildren(...summaries.map(({ date, values }) => {
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.style.height = (100 * values[metric.value] / scale) + "%";
    bar.title = date + " \xB7 " + format.format(values[metric.value]);
    return bar;
  }));
  document.querySelector(".dates").textContent = days[0] + " \u2014 " + days.at(-1);
  document.querySelector("#empty").hidden = peak > 0;
  document.querySelector("#history").replaceChildren(...summaries.reverse().map(({ date, values }) => {
    const row = document.createElement("tr");
    for (const value of [date, ...metrics.map(([id]) => format.format(values[id]))]) row.insertCell().textContent = value;
    return row;
  }));
}
for (const control of [feed, period, metric]) control.addEventListener("change", render);
render();
const form = document.querySelector("form");
form.elements.remove_key.addEventListener("change", () => {
  form.elements.api_key.disabled = form.elements.remove_key.checked;
});
form.addEventListener("submit", async event => {
  event.preventDefault();
  const button = form.querySelector("button");
  const output = form.querySelector("output");
  const changes = { enabled: form.elements.enabled.checked, collect_delays: form.elements.collect_delays.checked };
  for (const field of form.querySelectorAll("input[type=number]")) changes[field.name] = field.valueAsNumber;
  if (form.elements.remove_key.checked) changes.api_key = "";
  else if (form.elements.api_key.value.trim()) changes.api_key = form.elements.api_key.value.trim();
  button.disabled = true;
  output.textContent = "";
  try {
    const response = await fetch("/admin/settings", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Letec-Admin": "1" },
      body: JSON.stringify({ provider: "bmc", changes }),
    });
    if (!response.ok) throw new Error();
    form.elements.api_key.value = "";
    location.reload();
  } catch {
    output.textContent = "Enregistrement impossible.";
    button.disabled = false;
  }
});
<\/script></body></html>`;
}
__name(dashboard, "dashboard");

// github-oidc.mjs
var ISSUER = "https://token.actions.githubusercontent.com";
var JWKS_URL = `${ISSUER}/.well-known/jwks`;
var JWKS_TTL_MS = 60 * 60 * 1e3;
var CLOCK_SKEW_SECONDS = 60;
var JWKS_MIN_REFETCH_MS = 60 * 1e3;
var jwks = { at: 0, keys: [] };
function base64url(text) {
  const base64 = text.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}
__name(base64url, "base64url");
var json = /* @__PURE__ */ __name((part) => JSON.parse(new TextDecoder().decode(base64url(part))), "json");
async function signingKey(kid) {
  let jwk = Date.now() - jwks.at < JWKS_TTL_MS ? jwks.keys.find((key) => key.kid === kid) : null;
  if (!jwk && Date.now() - jwks.at >= JWKS_MIN_REFETCH_MS) {
    const response = await fetch(JWKS_URL, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`Cl\xE9s GitHub indisponibles (${response.status})`);
    jwks = { at: Date.now(), keys: (await response.json()).keys || [] };
    jwk = jwks.keys.find((key) => key.kid === kid);
  }
  if (!jwk || jwk.kty !== "RSA") throw new Error("Cl\xE9 de signature inconnue");
  return crypto.subtle.importKey(
    "jwk",
    { kty: "RSA", n: jwk.n, e: jwk.e },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
}
__name(signingKey, "signingKey");
async function verifyGitHubToken(token, expected, now = Date.now() / 1e3) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Jeton mal form\xE9");
  const header2 = json(parts[0]);
  if (header2.alg !== "RS256" || typeof header2.kid !== "string") throw new Error("Algorithme refus\xE9");
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    await signingKey(header2.kid),
    base64url(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  );
  if (!valid) throw new Error("Signature invalide");
  const claims = json(parts[1]);
  if (claims.iss !== ISSUER) throw new Error("\xC9metteur refus\xE9");
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(expected.audience)) throw new Error("Audience refus\xE9e");
  if (!(claims.exp > now - CLOCK_SKEW_SECONDS) || claims.nbf && claims.nbf > now + CLOCK_SKEW_SECONDS) {
    throw new Error("Jeton expir\xE9");
  }
  if (claims.repository !== expected.repository) throw new Error("D\xE9p\xF4t refus\xE9");
  if (expected.ref && claims.ref !== expected.ref) throw new Error("Branche refus\xE9e");
  return claims;
}
__name(verifyGitHubToken, "verifyGitHubToken");

// worker.mjs
var defaults = {
  enabled: true,
  min_interval_seconds: 5,
  cache_ttl_seconds: 30,
  alert_cache_seconds: 600,
  max_calls_per_minute: 4,
  api_key: "",
  // Delay history (docs/prevision-retards.md). On by default, switched off in /admin; only runs with a Belgian Mobility key.
  collect_delays: true,
  delay_collect_seconds: 300,
  delay_history_days: MAX_HISTORY_DAYS
};
var booleanSettings = /* @__PURE__ */ new Set(["enabled", "collect_delays"]);
var LIVE_KEY = "delay_live";
var LIVE_MAX_BYTES = 19e5;
var feeds2 = /* @__PURE__ */ new Map([
  ["/v1/tec/vehicle-position", 2 * 1024 ** 2],
  ["/v1/tec/trip-update", 8 * 1024 ** 2],
  ["/v1/tec/alert", 8 * 1024 ** 2]
]);
var minute = 6e4;
var day = 24 * 60 * minute;
var historyDays = 30;
var dateKey = /* @__PURE__ */ __name((time) => new Date(time).toISOString().slice(0, 10), "dateKey");
var cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "ETag, Retry-After, X-Letec-Source" };
var isBrowser = /* @__PURE__ */ __name((request) => request.headers.has("Origin"), "isBrowser");
var corsFor = /* @__PURE__ */ __name((request) => isBrowser(request) ? cors : {}, "corsFor");
var unavailable = /* @__PURE__ */ __name((request, status, seconds) => new Response("Flux TEC indisponible\n", {
  status,
  headers: { ...corsFor(request), "Retry-After": String(seconds), "Cache-Control": "no-store" }
}), "unavailable");
var worker_default = {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/healthz" && request.method === "GET") return new Response("ok\n");
    if (feeds2.has(path) && request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: {
        ...cors,
        "Access-Control-Allow-Methods": "GET",
        "Access-Control-Allow-Headers": "If-None-Match",
        "Access-Control-Max-Age": "86400"
      } });
    }
    if (feeds2.has(path) && request.method === "GET" || path === "/admin" || path === "/admin/settings" || (path === "/history/trips" || path === "/history/status") && request.method === "GET") {
      return env.RELAY.get(env.RELAY.idFromName("tec")).fetch(request);
    }
    return new Response("Introuvable", { status: 404 });
  },
  // Cron trigger (wrangler.toml): wakes the relay even when no app uses it. Cloudflare gives up on an alarm after
  // 6 failures, so after an outage of its storage nothing else would start the collection again.
  async scheduled(_controller, env) {
    const response = await env.RELAY.get(env.RELAY.idFromName("tec")).fetch(new Request("https://relay/history/status"));
    await response.body?.cancel();
  }
};
var TecRelay = class {
  static {
    __name(this, "TecRelay");
  }
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.cache = /* @__PURE__ */ new Map();
    this.pending = /* @__PURE__ */ new Map();
    this.feedRetry = /* @__PURE__ */ new Map();
    this.generation = 0;
    this.startedAt = Math.floor(Date.now() / 1e3);
    this.alarms = 0;
    this.sql = state.storage.sql;
    this.settings = { ...defaults, api_key: env.BMC_API_KEY || "" };
    this.key = null;
    this.budget = { calls: [], publicCalls: [], last: 0, publicRetry: 0, subscribedRetry: 0 };
    this.delays = null;
    this.restored = 0;
    this.loaded = false;
    this.degraded = false;
    this.lastAlarm = Date.now();
    this.healAt = 0;
    state.blockConcurrencyWhile(() => this.open());
  }
  // Reads the stored state. Never throws: on 21 December 2026 the daily quota of rows read was used up, this failed
  // in the constructor, and every request was refused until 00:00 UTC, live feeds included.
  async open() {
    this.healAt = Date.now() + minute;
    try {
      if (!this.loaded) await this.readStorage();
      this.degraded = false;
      await this.armCollector();
    } catch (error) {
      this.degraded = true;
      console.error("Stockage indisponible : temps r\xE9el servi sans lui", error);
    }
  }
  async readStorage() {
    const { storage } = this.state;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS usage_daily (
      date TEXT NOT NULL, feed TEXT NOT NULL, metric TEXT NOT NULL, total INTEGER NOT NULL,
      PRIMARY KEY (date, feed, metric)
    ) WITHOUT ROWID`);
    const values = await storage.get(["settings", "budget", "key", LIVE_KEY]);
    const secret = this.env.BMC_API_KEY || "";
    const { api_key: legacyKey, ...stored } = values.get("settings") || {};
    let key = values.get("key");
    if (!key && legacyKey !== void 0) {
      key = legacyKey === secret ? null : { value: legacyKey, secret };
      await storage.put({ settings: stored, ...key ? { key } : {} });
    }
    const delays = new DelayCollector(this.sql);
    let restored = 0;
    if (values.get(LIVE_KEY)) {
      try {
        restored = delays.restore(await gunzipJson(values.get(LIVE_KEY)));
      } catch (error) {
        console.error("Courses en cours illisibles", error);
      }
    }
    this.key = key && key.secret === secret ? key : null;
    this.settings = { ...defaults, ...stored, api_key: this.key ? this.key.value : secret };
    this.settings.delay_history_days = Math.min(this.settings.delay_history_days, MAX_HISTORY_DAYS);
    const budget = values.get("budget");
    if (budget && budget.last >= this.budget.last) this.budget = budget;
    this.delays = delays;
    this.restored = restored;
    this.loaded = true;
  }
  // Called by every request, acts at most once a minute: reads the storage again after a failure, and arms the
  // collection again when its alarm is long overdue.
  async heal() {
    if (Date.now() < this.healAt) return;
    const late = this.collecting() && Date.now() - this.lastAlarm > (2 * this.settings.delay_collect_seconds + 60) * 1e3;
    if (this.degraded || late) await this.open();
  }
  async fetch(request) {
    const path = new URL(request.url).pathname;
    await this.heal();
    if (!this.loaded && !feeds2.has(path)) {
      return new Response("Stockage du relais indisponible\n", { status: 503, headers: { "Retry-After": "60", "Cache-Control": "no-store" } });
    }
    if (path.startsWith("/admin")) return this.admin(request, path);
    if (path === "/history/trips") return this.history(request);
    if (path === "/history/status") return this.historyStatus();
    if (!this.settings.enabled || !this.loaded && !this.settings.api_key) return unavailable(request, 503, 60);
    const result = await this.load(path, true);
    if (!result.body) {
      if (result.status === 429) this.record(path, "rate_limited");
      return unavailable(request, result.status, result.retry);
    }
    const validators = (request.headers.get("If-None-Match") || "").split(",");
    const unchanged = validators.some((tag) => ["*", result.etag, gzipEtag(result.etag)].includes(tag.trim().replace(/^W\//, "")));
    const browser = isBrowser(request);
    const gzip = browser && !unchanged && acceptsGzip(request.headers.get("Accept-Encoding")) ? await gzipOf(result) : null;
    return new Response(unchanged ? null : gzip || result.body, {
      status: unchanged ? 304 : 200,
      ...gzip ? { encodeBody: "manual" } : {},
      headers: {
        ...corsFor(request),
        "Content-Type": "application/protobuf",
        "Cache-Control": "no-cache",
        "X-Letec-Source": result.source,
        ETag: gzip ? gzipEtag(result.etag) : result.etag,
        ...browser ? { Vary: "Origin, Accept-Encoding", "X-Content-Type-Options": "nosniff" } : {},
        ...gzip ? { "Content-Encoding": "gzip" } : {}
      }
    });
  }
  // Cached feed, or one upstream call shared by every caller waiting for the same feed.
  async load(path, countHit) {
    const cached = this.cache.get(path);
    const ttl = path === "/v1/tec/alert" ? this.settings.alert_cache_seconds : this.settings.cache_ttl_seconds;
    if (cached && Date.now() - cached.at < ttl * 1e3) {
      if (countHit) this.record(path, "cache_hits");
      return cached;
    }
    const generation = this.generation;
    let pending = this.pending.get(path);
    if (!pending) {
      pending = this.refresh(path, generation);
      this.pending.set(path, pending);
    }
    let result;
    try {
      result = await pending;
    } finally {
      if (this.pending.get(path) === pending) this.pending.delete(path);
    }
    return generation === this.generation ? result : { status: 503, retry: 1 };
  }
  collecting() {
    return this.settings.collect_delays && this.settings.enabled && Boolean(this.settings.api_key);
  }
  // Called at start and after each settings change: a new key, or the collection switched on, starts it.
  async armCollector() {
    if (this.collecting() && !await this.state.storage.getAlarm()) {
      await this.state.storage.setAlarm(Date.now() + 1e3);
    }
  }
  // Every delay_collect_seconds while collecting: reads trip-update (through the shared cache and budget) and keeps
  // the delays. Needs a Belgian Mobility key: the public access allows about 80 calls a day.
  //
  // A trip is written once it has been missing from the snapshots for 15 min, so the trips in progress must outlive
  // the instance: Cloudflare drops an idle Durable Object from memory after 10 s, and restarts it every few minutes
  // even when busy. They are saved after each snapshot (saveDelays) and restored by the constructor.
  async alarm() {
    this.lastAlarm = Date.now();
    await this.heal();
    if (!this.loaded || !this.collecting()) return;
    const started = Date.now();
    this.alarms++;
    let wait = this.settings.delay_collect_seconds;
    try {
      const now = Math.floor(Date.now() / 1e3);
      const today = dateKey(now * 1e3);
      if (this.delayPurgeDate !== today) {
        this.delays.purge(now, this.settings.delay_history_days);
        this.delayPurgeDate = today;
      }
      const cached = this.cache.get("/v1/tec/trip-update");
      const fresh = cached && cached !== this.lastCollected && Date.now() - cached.at < wait * 1e3;
      const result = fresh ? cached : await this.load("/v1/tec/trip-update", false);
      this.lastAttempt = {
        at: Math.floor(Date.now() / 1e3),
        status: result.body ? 200 : result.status,
        ms: Date.now() - started,
        cached: Boolean(fresh)
      };
      if (!result.body) {
        this.record("/v1/tec/delay-history", "rate_limited");
        wait = Math.min(wait, Math.max(15, Math.min(60, result.retry || 30)));
      } else if (result !== this.lastCollected) {
        this.lastCollected = result;
        if (this.delays.ingest(decodeTripUpdates(result.body))) {
          this.record("/v1/tec/delay-history", "snapshots");
          if (this.delays.flush()) this.record("/v1/tec/delay-history", "writes");
          await this.saveDelays();
        }
      }
    } catch (error) {
      this.record("/v1/tec/delay-history", "errors");
      this.lastAttempt = { at: Math.floor(Date.now() / 1e3), error: true };
      console.error("Collecte des retards", error);
    } finally {
      try {
        await this.state.storage.setAlarm(Date.now() + wait * 1e3);
      } catch (error) {
        this.degraded = true;
        console.error("Alarme refus\xE9e", error);
      }
    }
  }
  // One storage row per snapshot (gzipped JSON, ~0.2 MB), instead of one row per trip in progress.
  async saveDelays() {
    const bytes = await gzipJson(this.delays.save());
    this.savedBytes = bytes.byteLength;
    if (bytes.byteLength > LIVE_MAX_BYTES) {
      console.warn("Courses en cours trop volumineuses pour \xEAtre sauvegard\xE9es", bytes.byteLength);
      return;
    }
    await this.state.storage.put(LIVE_KEY, bytes);
  }
  // GET /history/status — public counters only (no trip data), to check the collection from anywhere.
  historyStatus() {
    const { perDay, ...status } = this.delays.status();
    return Response.json(
      {
        collecting: this.collecting(),
        interval_seconds: this.settings.delay_collect_seconds,
        keep_days: this.settings.delay_history_days,
        instance_since: this.startedAt,
        alarms: this.alarms,
        restored: this.restored,
        saved_bytes: this.savedBytes ?? null,
        storage_bytes: this.sql.databaseSize ?? null,
        last_attempt: this.lastAttempt ?? null,
        ...status,
        per_day: perDay.slice(-14)
      },
      { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } }
    );
  }
  // Who may read the history: the LETEC_HISTORY_TOKEN secret (manual runs), or a GitHub Actions OIDC token from
  // the main branch of LETEC_HISTORY_REPOSITORY (the scheduled workflow: no secret to copy anywhere).
  async historyAllowed(request) {
    const supplied = request.headers.get("Authorization") || "";
    const token = this.env.LETEC_HISTORY_TOKEN;
    if (token && token.length >= 32) {
      const expected = new TextEncoder().encode(`Bearer ${token}`);
      const actual = new TextEncoder().encode(supplied);
      if (actual.length === expected.length && crypto.subtle.timingSafeEqual(actual, expected)) return true;
    }
    const repository = this.env.LETEC_HISTORY_REPOSITORY;
    if (!repository || !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(supplied)) return false;
    try {
      await verifyGitHubToken(supplied.slice(7), { repository, audience: "letec-relay", ref: "refs/heads/main" });
      return true;
    } catch (error) {
      console.warn("Jeton GitHub refus\xE9", error.message);
      return false;
    }
  }
  // GET /history/trips?since=YYYYMMDD&after=date|trip — NDJSON pages for server/delay_stats.py.
  // The next page starts after the X-Letec-Next header.
  async history(request) {
    const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (!this.env.LETEC_HISTORY_REPOSITORY && (this.env.LETEC_HISTORY_TOKEN || "").length < 32) {
      return new Response("Historique indisponible", { status: 503, headers });
    }
    if (!await this.historyAllowed(request)) return new Response("Jeton requis", { status: 401, headers });
    const params = new URL(request.url).searchParams;
    const since = params.get("since") || "00000000";
    const after = params.get("after") || "";
    if (!/^\d{8}$/.test(since) || after.length > 300) return new Response("Param\xE8tres invalides", { status: 400, headers });
    const rows = this.delays.page({ since, after, limit: 1e3 });
    const last = rows.at(-1);
    if (last) headers["X-Letec-Next"] = `${last.service_date}|${last.trip_id}`;
    return new Response(rows.map((row) => JSON.stringify(row)).join("\n"), {
      headers: { ...headers, "Content-Type": "application/x-ndjson; charset=utf-8" }
    });
  }
  async refresh(path, generation) {
    const now = Date.now();
    const settings = this.settings;
    const budget = this.budget;
    const key = now >= budget.subscribedRetry ? settings.api_key : "";
    budget.calls = budget.calls.filter((at) => at > now - minute);
    budget.publicCalls = budget.publicCalls.filter((at) => at > now - day);
    let next = budget.last + settings.min_interval_seconds * 1e3;
    if (budget.calls.length >= settings.max_calls_per_minute) {
      next = Math.max(next, budget.calls.at(-settings.max_calls_per_minute) + minute);
    }
    if (!key) {
      let publicNext = budget.publicRetry;
      if (budget.publicCalls.length >= 80) publicNext = Math.max(publicNext, budget.publicCalls[0] + day);
      if (settings.api_key) publicNext = Math.min(publicNext, budget.subscribedRetry);
      next = Math.max(next, publicNext);
    }
    if (next > now) {
      return { status: 429, retry: Math.ceil((next - now) / 1e3) };
    }
    const retryAt = this.feedRetry.get(path) || 0;
    if (retryAt > now) return { status: 503, retry: Math.ceil((retryAt - now) / 1e3) };
    budget.last = now;
    budget.calls.push(now);
    if (!key) budget.publicCalls.push(now);
    await this.saveBudget();
    if (generation !== this.generation) return { status: 503, retry: 1 };
    const host = key ? "api-management-opendata-production" : "api-management-discovery-production";
    const endpoint = path.split("/").at(-1);
    this.record(path, "upstream_calls");
    try {
      const headers = { Accept: "application/protobuf" };
      if (key) headers["bmc-partner-key"] = key;
      const response = await fetch(`https://${host}.azure-api.net/api/gtfs/feed/tec/rt/${endpoint}?format=protobuf`, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(8e3)
      });
      if (response.status === 200) {
        const body = await readFeed(response, feeds2.get(path));
        const result = { body, at: Date.now(), etag: `"${crypto.randomUUID()}"`, source: key ? "subscription" : "public" };
        if (generation === this.generation) this.cache.set(path, result);
        return result;
      }
      await response.body?.cancel();
      if (generation !== this.generation) return { status: 503, retry: 1 };
      const retry = retrySeconds(response.headers.get("Retry-After"));
      if (response.status === 429 || response.status === 403 && (!key || retry)) {
        this.record(path, "upstream_errors");
        const until = Date.now() + (retry || 900) * 1e3;
        if (key) budget.subscribedRetry = Math.max(budget.subscribedRetry, until);
        else budget.publicRetry = Math.max(budget.publicRetry, until);
        await this.saveBudget();
        return { status: 429, retry: key ? Math.max(1, settings.min_interval_seconds) : retry || 900 };
      }
      return this.failed(path, generation, retry || 15);
    } catch {
      return this.failed(path, generation, 15);
    }
  }
  // The budget also stays in memory: a storage that refuses writes must not stop the live feeds.
  async saveBudget() {
    try {
      await this.state.storage.put("budget", this.budget);
    } catch (error) {
      this.degraded = true;
      console.error("Budget non enregistr\xE9", error);
    }
  }
  failed(path, generation, retry) {
    if (generation === this.generation) {
      this.record(path, "upstream_errors");
      this.feedRetry.set(path, Date.now() + retry * 1e3);
    }
    return { status: 503, retry };
  }
  record(path, metric) {
    try {
      const now = Date.now();
      const today = dateKey(now);
      if (this.usageDate !== today) {
        this.sql.exec("DELETE FROM usage_daily WHERE date < ?", dateKey(now - (historyDays - 1) * day));
        this.usageDate = today;
      }
      this.sql.exec(
        `INSERT INTO usage_daily VALUES (?, ?, ?, 1)
        ON CONFLICT(date, feed, metric) DO UPDATE SET total = total + 1`,
        today,
        path.split("/").at(-1),
        metric
      );
    } catch {
    }
  }
  async admin(request, path) {
    const password = this.env.LETEC_ADMIN_PASSWORD;
    const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
    if (!password || password.length < 16) return new Response("Administration indisponible", { status: 503, headers });
    const supplied = request.headers.get("Authorization") || "";
    const expected = new TextEncoder().encode(`admin:${password}`);
    let actual = new Uint8Array();
    try {
      if (/^Basic /i.test(supplied)) actual = Uint8Array.from(atob(supplied.slice(6)), (char) => char.charCodeAt(0));
    } catch {
    }
    if (actual.length !== expected.length || !crypto.subtle.timingSafeEqual(actual, expected)) {
      return new Response("Identifiants requis", { status: 401, headers: {
        ...headers,
        "WWW-Authenticate": 'Basic realm="Letec+", charset="UTF-8"'
      } });
    }
    if (path === "/admin" && request.method === "GET") {
      const nonce = crypto.randomUUID();
      const now = Date.now();
      const dates = Array.from({ length: historyDays }, (_, i) => dateKey(now - (historyDays - 1 - i) * day));
      const rows = this.sql.exec("SELECT date, feed, metric, total FROM usage_daily WHERE date >= ?", dates[0]).toArray();
      return new Response(dashboard(this.settings, dates, rows, nonce, this.delays.status()), { headers: {
        ...headers,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'`
      } });
    }
    if (path !== "/admin/settings" || request.method !== "POST") return new Response(null, { status: 405, headers });
    if (request.headers.get("X-Letec-Admin") !== "1" || request.headers.get("Content-Type")?.split(";")[0] !== "application/json") {
      return new Response(null, { status: 403, headers });
    }
    let changes;
    try {
      const { provider, changes: input } = JSON.parse(new TextDecoder().decode(await readFeed(request, 8192)));
      if (provider !== "bmc" || !validSettings(input)) throw new Error();
      changes = input;
    } catch {
      return Response.json({ error: "R\xE9glages invalides" }, { status: 400, headers });
    }
    await this.state.blockConcurrencyWhile(async () => {
      const settings = { ...this.settings, ...changes };
      const keyChanged = settings.api_key !== this.settings.api_key;
      if (keyChanged) this.budget.subscribedRetry = 0;
      if (Object.hasOwn(changes, "api_key")) this.key = { value: changes.api_key, secret: this.env.BMC_API_KEY || "" };
      const { api_key: _, ...stored } = settings;
      await this.state.storage.put({ settings: stored, budget: this.budget, ...this.key ? { key: this.key } : {} });
      if (keyChanged || settings.enabled !== this.settings.enabled) {
        this.generation++;
        this.cache.clear();
        this.pending.clear();
        this.feedRetry.clear();
      }
      this.settings = settings;
      await this.armCollector();
    });
    return Response.json({ ok: true }, { headers });
  }
};
async function gzipJson(value) {
  const stream = new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
__name(gzipJson, "gzipJson");
async function gunzipJson(bytes) {
  return JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text());
}
__name(gunzipJson, "gunzipJson");
async function readFeed(message, limit) {
  const reader = message.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("Taille maximale d\xE9pass\xE9e");
      chunks.push(value);
    }
    if (!size) throw new Error("R\xE9ponse vide");
    return await new Blob(chunks).arrayBuffer();
  } finally {
    await reader.cancel();
  }
}
__name(readFeed, "readFeed");
function gzipOf(result) {
  result.gzip ??= new Response(new Blob([result.body]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer().then((packed) => packed.byteLength < result.body.byteLength ? packed : null, () => null);
  return result.gzip;
}
__name(gzipOf, "gzipOf");
var gzipEtag = /* @__PURE__ */ __name((etag) => etag?.replace(/"$/, '-gz"'), "gzipEtag");
function acceptsGzip(header2) {
  return (header2 || "").split(",").some((part) => {
    const [coding, ...params] = part.trim().toLowerCase().split(";").map((x) => x.trim());
    return (coding === "gzip" || coding === "*") && !params.some((p) => /^q=0(\.0*)?$/.test(p));
  });
}
__name(acceptsGzip, "acceptsGzip");
function retrySeconds(value) {
  if (!value) return null;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1e3);
  return Number.isNaN(seconds) ? null : Math.min(86400, Math.max(1, seconds));
}
__name(retrySeconds, "retrySeconds");
function validSettings(values) {
  return values && typeof values === "object" && !Array.isArray(values) && Object.entries(values).every(([name, value]) => {
    if (!Object.hasOwn(defaults, name)) return false;
    if (booleanSettings.has(name)) return typeof value === "boolean";
    if (name === "api_key") return typeof value === "string" && /^[!-~]{0,512}$/.test(value) && value.trim() === value;
    if (!Number.isInteger(value)) return false;
    if (name === "max_calls_per_minute") return value >= 1 && value <= 600;
    if (name === "delay_history_days") return value >= 1 && value <= MAX_HISTORY_DAYS;
    if (name === "delay_collect_seconds") return value >= 60 && value <= 1800;
    return value >= 0 && value <= 86400;
  });
}
__name(validSettings, "validSettings");
export {
  TecRelay,
  worker_default as default
};
//# sourceMappingURL=worker.js.map
