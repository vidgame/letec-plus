// The live feeds of the STIB and De Lijn, cut down to what the app shows (web/src/live.ts reads the result).
// Pure functions: (bytes received, now in seconds, …) => what is sent as JSON.
import { decodeTripUpdates, StopRelationship, TripRelationship } from "../cloudflare/gtfs-rt.mjs";

const json = bytes => JSON.parse(new TextDecoder().decode(bytes));
/** The STIB writes JSON inside its JSON. */
const inner = value => typeof value === "string" ? JSON.parse(value) : value ?? [];
/** "0470F" and "470" are the same stop: the live data and the timetable do not agree on the letter nor on the zeros. */
export const stopNumber = id => String(id).replace(/^0+|[A-Z]+$/g, "");

// ---------- STIB ----------
/** {line: [[[stop number, lat, lon], …] for each way]}, from stopsByLine and StopDetails. */
export function stibPaths(lineBytes, stopBytes) {
  const at = new Map(json(stopBytes).results.map(s => {
    const { latitude, longitude } = inner(s.gpscoordinates);
    return [stopNumber(s.id), [+latitude, +longitude]];
  }));
  const lines = {};
  for (const { lineid, points } of json(lineBytes).results) {
    const path = inner(points).sort((a, b) => a.order - b.order).map(p => stopNumber(p.id))
      .flatMap(id => at.has(id) ? [[id, ...at.get(id)]] : []);
    if (path.length > 1) (lines[lineid] ??= []).push(path);
  }
  return lines;
}

const meters = ([, lat1, lon1], [, lat2, lon2]) =>
  Math.hypot((lat2 - lat1) * 111_195, (lon2 - lon1) * 111_195 * Math.cos((lat1 + lat2) * Math.PI / 360));

/** {t, v: [[line, lat, lon, stop number last served, terminus], …]}. The STIB gives the last stop and the metres run since. */
export function stibVehicles(bytes, now, paths) {
  const everywhere = new Map(Object.values(paths).flat(2).map(stop => [stop[0], stop]));
  const v = [];
  for (const { lineid, vehiclepositions } of json(bytes).results) {
    for (const { pointId, directionId, distanceFromPoint } of inner(vehiclepositions)) {
      const point = stopNumber(pointId), end = stopNumber(directionId);
      const ways = (paths[lineid] ?? []).map(path => ({ path, i: path.findIndex(s => s[0] === point) })).filter(w => w.i >= 0);
      // The way that goes on to the terminus announced or, when it names another platform of it, the only possible one.
      const way = ways.find(({ path, i }) => path.findLastIndex(s => s[0] === end) >= i) ?? (ways.length === 1 ? ways[0] : undefined);
      let at = everywhere.get(point);
      if (!at) continue;
      const next = way?.path[way.i + 1], run = Math.max(0, +distanceFromPoint || 0);
      if (next && run) {
        // Metres along the street, longer than the straight line drawn here: never past the next stop.
        const f = Math.min(1, run / Math.max(1, meters(at, next)));
        at = [point, at[1] + f * (next[1] - at[1]), at[2] + f * (next[2] - at[2])];
      }
      v.push([String(lineid), +at[1].toFixed(5), +at[2].toFixed(5), point, end]);
    }
  }
  return { t: now, v };
}

/** {t, p: {stop number: [[line, [seconds after t, …], destination], …]}}: next real passages, those only scheduled left out. */
export function stibWaiting(bytes, now) {
  const p = {};
  for (const { pointid, lineid, passingtimes } of json(bytes).results) {
    const towards = new Map();
    for (const { expectedArrivalTime, destination, message } of inner(passingtimes)) {
      // "Temps théorique" is the timetable again; "Ne pas embarquer" is not for passengers.
      const said = message?.fr ?? "";
      if (/th[ée]orique|embarquer/i.test(said)) continue;
      const at = Math.round(Date.parse(expectedArrivalTime) / 1000) - now;
      if (!Number.isFinite(at)) continue;
      const name = destination?.fr ?? "";
      towards.set(name, [...towards.get(name) ?? [], at]);
    }
    for (const [name, times] of towards) (p[stopNumber(pointid)] ??= []).push([String(lineid), times.sort((a, b) => a - b), name]);
  }
  return { t: now, p };
}

/** {t, a: [{h: {fr, nl, en}, d, l: lines, s: stop numbers}]}: the STIB has no titles, the first sentence is one. */
export function stibAlerts(bytes, now) {
  const found = new Map();
  for (const { content, lines, points } of json(bytes).results) {
    const text = inner(content).flatMap(c => c.text ?? [])[0];
    if (!text?.fr) continue;
    const key = text.fr;
    const known = found.get(key) ?? { text, l: new Set(), s: new Set() };
    for (const { id } of inner(lines)) known.l.add(String(id));
    for (const { id } of inner(points)) known.s.add(stopNumber(id));
    found.set(key, known);
  }
  const each = (text, cut) => Object.fromEntries(["fr", "nl", "en"].flatMap(lang => text[lang] ? [[lang, cut(text[lang].trim())]] : []));
  const title = text => { const first = /^.{8,}?[.!?](?=\s|$)/.exec(text)?.[0] ?? text; return first.length > 90 ? `${first.slice(0, 88).trimEnd()}…` : first; };
  return { t: now, a: [...found.values()].map(({ text, l, s }) => ({ h: each(text, title), d: each(text, x => x), l: [...l], s: [...s] })) };
}

// ---------- De Lijn ----------
const PREFIX = "gt:delijn:", STOP = "gs:delijn:", ROUTE = "gr:delijn:";
/** "gt:delijn:1975_116_34_…", or the same without its prefix from De Lijn itself → "1975_116": the line and the trip, enough with the day (web/tools/build_data.py). */
export const shortTrip = id => /^(?:gt:delijn:)?(\d+_\d+)_/.exec(id)?.[1] ?? id.replace(PREFIX, "");

/**
 * {t, u: [[trip, YYYYMMDD, 1 if cancelled, [[sequence, stop, seconds after t, delay], …]], …]}. The stops without data
 * are left out; a stop not served is [sequence, stop].
 */
export function compactTrips(bytes, now) {
  const feed = decodeTripUpdates(bytes), t = feed.timestamp ?? now, u = [];
  for (const { trip, stops } of feed.tripUpdates) {
    const cancelled = trip.relationship === TripRelationship.CANCELED;
    const events = cancelled ? [] : stops.flatMap(s => {
      const stop = s.stopId.replace(STOP, "");
      if (s.relationship === StopRelationship.SKIPPED) return [[s.sequence, stop]];
      const event = s.departure ?? s.arrival;
      return s.relationship === StopRelationship.NO_DATA || event?.time == null ? [] : [[s.sequence, stop, event.time - t, event.delay ?? 0]];
    });
    // Waiting at its first stop, on time, for more than ten minutes: the timetable says as much. Half of the feed.
    if (events.length === 1 && events[0][0] === 1 && !events[0][3] && events[0][2] > 600) continue;
    if (cancelled || events.length) u.push([shortTrip(trip.tripId), trip.startDate, cancelled ? 1 : 0, events]);
  }
  return { t, u };
}

/** A position older than this, in seconds, no longer says where the vehicle is. */
const OLD = 120;

/**
 * De Lijn's own feed, trips and vehicles together: `trips` as compactTrips makes them, and `vehicles`:
 * [[trip, YYYYMMDD, lat, lon, seconds since it was there], …]. Throws when the app could not use it: no trip,
 * trips named otherwise than in the timetable or without their day, or no time at the stops.
 */
export function direct(bytes, now) {
  const { t, u } = compactTrips(bytes, now);
  const known = u.filter(([trip, day]) => /^\d+_\d+$/.test(trip) && /^\d{8}$/.test(day));
  if (known.length * 2 <= u.length) throw new Error(`unusable: ${known.length} of ${u.length} trips`);
  if (now - t > 600) throw new Error("unusable: too old");
  const all = decodeVehicles(bytes), byTrip = new Map(known.map(x => [`${x[0]}|${x[1]}`, x])), days = new Map(known.map(x => [x[0], x[1]])), byVehicle = new Map();
  const running = key => { const events = byTrip.get(key)?.[3]; return !!events?.length && events[0][2] <= 0; };
  for (const { trip, day: said, vehicle, lat, lon, at } of all) {
    const id = shortTrip(trip), day = said || days.get(id) || "", key = `${id}|${day}`, age = Math.max(0, t - (at || t));
    if (!/^\d+_\d+$/.test(id) || !/^\d{8}$/.test(day) || !(lat > 50 && lat < 52 && lon > 2 && lon < 7) || age > OLD || byTrip.get(key)?.[2]) continue;
    // One place for each vehicle: with its next trip announced already, the one under way.
    const name = vehicle || key, other = byVehicle.get(name);
    if (other && (running(other.key) && !running(key) || running(other.key) === running(key) && other.v[4] <= age)) continue;
    byVehicle.set(name, { key, v: [id, day, +lat.toFixed(5), +lon.toFixed(5), age] });
  }
  // And one vehicle for each trip.
  const placed = new Map();
  for (const { key, v } of byVehicle.values()) if (!placed.has(key) || placed.get(key)[4] > v[4]) placed.set(key, v);
  return { trips: { t, u: known }, vehicles: [...placed.values()], positions: all.length,
    age: all.map(x => t - x.at).sort((a, b) => a - b)[all.length >> 1] };
}

// What the map shows of De Lijn, 1,750 vehicles asked for again every 20 s: made to weigh as little as possible. Whole,
// it goes column by column, as differences between small numbers (12 KB once compressed, against 24 as a list); to an app
// that has a recent one, only what changed since. web/src/live.ts (lijnPlaces) reads it.
const order = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const keyOf = row => row.slice(0, 3).join();

/**
 * One state of the map: `rows` [line, trip, day, lat, lon (ten-thousandths of a degree, some 10 m), minutes late or null], sorted; `u`, the trips
 * under way without a position, as compactTrips makes them but with the stops around now only; `c`, the trips cancelled.
 */
export function places({ t, u }, vehicles) {
  const trips = new Map(u.map(x => [`${x[0]}|${x[1]}`, x])), seen = new Set(vehicles.map(v => `${v[0]}|${v[1]}`));
  const timed = x => (x?.[3] ?? []).filter(e => e.length > 2);
  const rows = vehicles.map(([id, day, lat, lon]) => {
    const events = timed(trips.get(`${id}|${day}`)), next = events.find(e => e[2] > 0) ?? events.at(-1);
    return [...id.split("_").map(Number), +day, Math.round(lat * 1e4), Math.round(lon * 1e4), next ? Math.round(next[3] / 60) : null];
  }).sort(order);
  const around = u.flatMap(x => {
    if (x[2] || seen.has(`${x[0]}|${x[1]}`)) return [];
    const events = timed(x), next = events.findIndex(e => e[2] > 0);
    return next > 0 || (next === 0 && events[0][2] < 60 && events.length > 1) ? [[x[0], x[1], 0, events.slice(Math.max(0, next - 1), next + 2)]] : [];
  });
  return { t, rows, u: around, c: u.filter(x => x[2]).map(x => [x[0], x[1]]) };
}

/** Rows as columns: lines and trips as differences from the row before, and the day once, but for the few of another day. */
function columns(rows) {
  const count = new Map();
  for (const [, , day] of rows) count.set(day, (count.get(day) ?? 0) + 1);
  const day = [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0, before = i => rows[i - 1] ?? [0, 0];
  return { day, others: rows.flatMap((r, i) => r[2] === day ? [] : [[i, r[2]]]),
    line: rows.map((r, i) => r[0] - before(i)[0]), trip: rows.map((r, i) => r[0] === before(i)[0] ? r[1] - before(i)[1] : r[1]),
    lat: rows.map(r => r[3] - 510000), lon: rows.map(r => r[4] - 40000), late: rows.map(r => r[5]) };
}

/** `now` whole, or what it changes in `old`, a state the app has: {id, t, since, gone, lat, lon, late, add, u, c}. */
export function placesSince(now, old) {
  if (old && old.id === now.id) return { id: now.id, t: now.t, since: old.id };
  if (!old) return { id: now.id, t: now.t, all: columns(now.rows), u: now.u, c: now.c };
  const rows = new Map(now.rows.map(r => [keyOf(r), r])), had = new Set(old.rows.map(keyOf));
  const kept = old.rows.filter(r => rows.has(keyOf(r))), moved = i => kept.map(r => rows.get(keyOf(r))[i] - r[i]);
  return { id: now.id, t: now.t, since: old.id, gone: old.rows.flatMap((r, i) => rows.has(keyOf(r)) ? [] : [i]), lat: moved(3), lon: moved(4),
    late: kept.flatMap((r, i) => rows.get(keyOf(r))[5] === r[5] ? [] : [[i, rows.get(keyOf(r))[5]]]), add: columns(now.rows.filter(r => !had.has(keyOf(r)))),
    u: now.u, ...(same(now.c, old.c) ? {} : { c: now.c }) };
}

/** The vehicles of a GTFS-RT feed that have a position; the trip is that of the entity when they do not name it. */
export function decodeVehicles(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), text = new TextDecoder(), out = [];
  let pos = 0;
  const varint = () => {
    let value = 0, factor = 1;
    for (;;) {
      if (pos >= bytes.length) throw new Error("Varint tronqué");
      const byte = bytes[pos++];
      value += (byte & 0x7f) * factor;
      if (byte < 0x80) return value;
      factor *= 128;
    }
  };
  /** Goes over a message up to `end`. `found[field]` gets where the field stops, or its number; what it leaves is skipped. */
  const each = (end, found) => {
    if (end > bytes.length) throw new Error("Message tronqué");
    while (pos < end) {
      const tag = varint(), wire = tag & 7, read = found[Math.floor(tag / 8)];
      if (wire === 2) { const size = varint(), stop = pos + size; read?.(stop); pos = stop; }
      else if (wire === 0) { const value = varint(); read?.(value); }
      else if (wire === 5) { const value = view.getFloat32(pos, true); read?.(value); pos += 4; }
      else if (wire === 1) pos += 8;
      else throw new Error(`Type protobuf ${wire}`);
    }
  };
  const string = stop => text.decode(bytes.subarray(pos, stop));
  const trip = into => stop => each(stop, { 1: end => { into.trip = string(end); }, 3: end => { into.day = string(end); } });
  each(bytes.length, { 2: entity => {
    const update = {}, x = { vehicle: "", at: 0 };
    each(entity, {
      3: stop => each(stop, { 1: trip(update) }),
      4: stop => each(stop, { 1: trip(x), 2: end => each(end, { 1: v => { x.lat = v; }, 2: v => { x.lon = v; } }), 5: v => { x.at = v; }, 8: end => each(end, { 1: s => { x.vehicle = string(s); } }) }),
    });
    if (x.lat !== undefined && x.lon !== undefined) out.push({ ...x, trip: x.trip || update.trip || "", day: x.day || update.day || "" });
  } });
  return out;
}

/** Alerts in force, those of the same works put together: De Lijn repeats each one for every stop. */
export function compactAlerts(bytes, now) {
  const { timestamp, alerts } = decodeAlerts(bytes), found = new Map();
  for (const a of alerts) {
    if (a.periods.length && !a.periods.some(([from, to]) => (!from || from <= now) && (!to || now <= to))) continue;
    // "Ligne 213: <title> -> Desserte temporaire à cet arrêt jusqu'au…": only the end says something new.
    const d = Object.fromEntries(Object.entries(a.description).map(([lang, text]) => {
      const at = text.lastIndexOf(" -> ");
      return [lang, at < 0 ? text : text.slice(at + 4)];
    }));
    const key = JSON.stringify([a.header.nl ?? a.header.fr, d.nl ?? d.fr]);
    const known = found.get(key) ?? { h: a.header, d, u: a.url, l: new Set(), s: new Set(), from: a.periods[0]?.[0] ?? 0 };
    for (const id of a.routes) known.l.add(id.replace(ROUTE, "").slice(0, -1)); // the last digit is the way
    for (const id of a.stops) known.s.add(id.replace(STOP, ""));
    found.set(key, known);
  }
  return { t: timestamp ?? now, a: [...found.values()].map(({ l, s, ...a }) => ({ ...a, l: [...l], s: [...s] })) };
}

// Alerts of a GTFS-RT feed, in every language the app speaks.
function decodeAlerts(bytes) {
  const text = new TextDecoder();
  let pos = 0;
  const varint = () => {
    let value = 0, factor = 1;
    for (;;) {
      if (pos >= bytes.length) throw new Error("Varint tronqué");
      const byte = bytes[pos++];
      value += (byte & 0x7f) * factor;
      if (byte < 0x80) return value;
      factor *= 128;
    }
  };
  /** Calls `read(field)` for each field; it returns true when it has read it. */
  const each = (end, read) => {
    if (end > bytes.length) throw new Error("Message tronqué");
    while (pos < end) {
      const tag = varint(), wire = tag & 7;
      if (read(Math.floor(tag / 8), wire)) continue;
      if (wire === 0) varint();
      else if (wire === 2) { const size = varint(); pos += size; }
      else if (wire === 1 || wire === 5) pos += wire === 1 ? 8 : 4;
      else throw new Error(`Type protobuf ${wire}`);
    }
  };
  const message = read => { const size = varint(); each(pos + size, read); return true; };
  const string = () => { const size = varint(); pos += size; return text.decode(bytes.subarray(pos - size, pos)); };
  const translated = () => {
    const out = {};
    message((f, w) => {
      if (f !== 1 || w !== 2) return false;
      const one = ["", "fr"]; // text, language: kept once both are read
      message((tf, tw) => { if (tw !== 2 || tf > 2) return false; one[tf - 1] = string(); return true; });
      if (["fr", "nl", "en"].includes(one[1]) && one[0]) out[one[1]] = one[0];
      return true;
    });
    return out;
  };
  let timestamp = null;
  const alerts = [];
  each(bytes.length, (f, w) => {
    if (w !== 2) return false;
    if (f === 1) return message((hf, hw) => { if (hf !== 3 || hw !== 0) return false; timestamp = varint(); return true; });
    if (f !== 2) return false;
    return message((ef, ew) => {
      if (ef !== 5 || ew !== 2) return false;
      const a = { header: {}, description: {}, url: {}, periods: [], routes: [], stops: [] };
      alerts.push(a);
      return message((af, aw) => {
        if (aw !== 2) return false;
        if (af === 1) {
          const period = [0, 0];
          a.periods.push(period);
          return message((pf, pw) => { if (pw !== 0 || pf > 2) return false; period[pf - 1] = varint(); return true; });
        }
        if (af === 5) return message((sf, sw) => {
          if (sw !== 2 || (sf !== 2 && sf !== 5)) return false;
          (sf === 2 ? a.routes : a.stops).push(string());
          return true;
        });
        if (af === 8) a.url = translated(); else if (af === 10) a.header = translated(); else if (af === 11) a.description = translated();
        else return false;
        return true;
      });
    });
  });
  return { timestamp, alerts };
}
