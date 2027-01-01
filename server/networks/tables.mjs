// What the app gets of the live data under /v2/: tables, sent whole once, then only what changed since the ones it has.
// docs/temps-reel.md describes the format and every table; web/src/tables.ts reads them. Pure functions, no network.
//
// A table is a list of rows [key, value, …], in the order of their keys, which is the same on both sides: a row is named
// by its place. Values are whole numbers, texts or null.

/** Rows in the order of their keys; of two with the same key, the last one stays. */
export const table = rows => [...new Map(rows.map(r => [r[0], r])).values()].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

const columns = rows => (rows[0] ?? []).slice(1).map((_, i) => rows.map(r => r[i + 1]));
/** How `now` is told to someone who has `old`: a difference between numbers, 0 for the same, else the value itself. */
const change = (now, old) => now === old ? 0 : typeof now === "number" && typeof old === "number" ? now - old : typeof now === "string" ? now : [now];
/** Zeros at the end are left out. */
const trimmed = list => list.slice(0, list.findLastIndex(x => x !== 0) + 1);

/** {k: keys, c: columns} of a whole table. */
export const whole = rows => ({ k: rows.map(r => r[0]), c: columns(rows) });
/** {g: places of the rows gone, d: changes of the others by column, k and c: the new rows}; what is empty is left out. */
export function changes(now, old) {
  const next = new Map(now.map(r => [r[0], r])), had = new Set(old.map(r => r[0]));
  const gone = old.flatMap((r, i) => next.has(r[0]) ? [] : [i]), kept = old.filter(r => next.has(r[0])), added = now.filter(r => !had.has(r[0]));
  const moved = (now[0] ?? []).slice(1).map((_, i) => trimmed(kept.map(r => change(next.get(r[0])[i + 1], r[i + 1]))));
  return { ...(gone.length ? { g: gone } : {}), ...(moved.some(c => c.length) ? { d: moved } : {}), ...(added.length ? whole(added) : {}) };
}

/** The last states of one feed, the newest first: {id, t, tables: {name: rows}}. */
export class States {
  constructor(most = 15) { this.most = most; this.list = []; }

  /** Another reading. Its number (`id`, or the time it is now) is never given twice, even after a restart; the same content
   *  keeps its own. */
  add(t, tables, id = Date.now()) {
    const [last] = this.list;
    if (last && JSON.stringify(last.tables) === JSON.stringify(tables)) { last.t = t; last.told.clear(); return; }
    this.list = [{ id: Math.max(id, (last?.id ?? 0) + 1), t, tables, told: new Map() }, ...this.list].slice(0, this.most);
  }

  /** The JSON for an app that has the state `since`: what changed, or everything if that one is not known (any more). */
  answer(since) {
    const [now] = this.list, old = this.list.find(x => x.id === since);
    let body = now.told.get(old?.id);
    if (!body) {
      const each = make => Object.fromEntries(Object.entries(now.tables).map(([name, rows]) => [name, make(rows, name)]));
      body = JSON.stringify({ id: now.id, t: now.t, ...(!old ? { all: each(whole) } : { since: old.id, ...(old === now ? {} : { new: each((rows, name) => changes(rows, old.tables[name])) }) }) });
      now.told.set(old?.id, body);
    }
    return body;
  }
}

// ---------- the tables of each feed, made from what feeds.mjs gives ----------
/** Degrees as whole numbers: a hundred-thousandth is a metre, a ten-thousandth some ten. */
const fine = x => Math.round(x * 1e5), coarse = x => Math.round(x * 1e4);

/** v: vehicle | trip|day | line | lat, lon | when it was there | next stop. */
export const tecVehicles = ({ v }) => ({ v: table(v) });
/**
 * u: trip|day | its stops, run by run (tecRuns in feeds.mjs) | which list of stops; s: the stops, in order | the name of
 * that list. (Two lists that begin alike are then side by side, which compresses twice as well as by name.)
 * The lists hardly change: they weigh once. They cannot be left out: for one trip in a hundred, the TEC's live data and
 * its timetable do not have the same stops, and counting them would put a delay at the wrong one.
 */
export function tecTrips({ u }) {
  const names = new Map(), taken = new Set();
  const nameOf = list => {
    let name = names.get(list);
    if (name === undefined) {
      let hash = 0x811c9dc5;
      for (let i = 0; i < list.length; i++) hash = Math.imul(hash ^ list.charCodeAt(i), 0x01000193) >>> 0;
      while (taken.has(name = hash.toString(36))) hash++;
      names.set(list, name);
      taken.add(name);
    }
    return name;
  };
  return { u: table(u.map(([trip, runs, list]) => [trip, runs, list && nameOf(list)])), s: table([...names]) };
}
/** a: identifier | rank | JSON. */
export const notices = ({ a }) => ({ a: table(a.map(({ id, ...x }, i) => { const text = JSON.stringify(x); return [id ?? text, i, id ? text : ""]; })) });
/** v: line|last stop|terminus|n | lat, lon. The STIB names no vehicle: the n-th of those between the same stops. */
export function stibVehicles({ v }) {
  const seen = new Map();
  return { v: table(v.map(([line, lat, lon, last, end]) => {
    const key = `${line}|${last}|${end}`, n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return [`${key}|${n}`, fine(lat), fine(lon)];
  })) };
}
/** p: stop|line|destination | next passage, in seconds since 1970 | the following ones, in seconds after it. */
export const stibTimes = ({ t, p }) => ({ p: table(Object.entries(p).flatMap(([stop, lines]) =>
  lines.map(([line, [first, ...others], to]) => [`${stop}|${line}|${to}`, t + first, others.map(x => x - first).join(" ")]))) });

/** The times at the stops, "sequence stop delay time" each, with the time in seconds since 1970; "sequence stop" when it is not served. */
const events = (t, list) => list.map(([sequence, stop, seconds, delay]) => seconds === undefined ? `${sequence} ${stop}` : `${sequence} ${stop} ${delay} ${t + seconds}`).join(";");
/** u: trip|day | its stops, or "c" when it is cancelled. */
export const lijnTrips = ({ t, u }) => ({ u: table(u.map(([trip, day, cancelled, list]) => [`${trip}|${day}`, cancelled ? "c" : events(t, list)])) });
/**
 * What the map shows of De Lijn. v: trip|day | lat, lon | minutes late or null; u: the trips under way without a position,
 * as in lijnTrips but with the stops around now only; c: the trips cancelled.
 */
export function lijnMap({ t, u }, vehicles) {
  const trips = new Map(u.map(x => [`${x[0]}|${x[1]}`, x])), seen = new Set(vehicles.map(v => `${v[0]}|${v[1]}`));
  const timed = x => (x?.[3] ?? []).filter(e => e.length > 2);
  const around = u.flatMap(x => {
    if (x[2] || seen.has(`${x[0]}|${x[1]}`)) return [];
    const list = timed(x), next = list.findIndex(e => e[2] > 0);
    return next > 0 || (next === 0 && list[0][2] < 60 && list.length > 1) ? [[`${x[0]}|${x[1]}`, events(t, list.slice(Math.max(0, next - 1), next + 2))]] : [];
  });
  return {
    v: table(vehicles.map(([id, day, lat, lon]) => {
      const list = timed(trips.get(`${id}|${day}`)), next = list.find(e => e[2] > 0) ?? list.at(-1);
      return [`${id}|${day}`, coarse(lat), coarse(lon), next ? Math.round(next[3] / 60) : null];
    })),
    u: table(around), c: table(u.filter(x => x[2]).map(x => [`${x[0]}|${x[1]}`])),
  };
}
