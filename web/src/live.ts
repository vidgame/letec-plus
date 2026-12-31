// The live data of the STIB and De Lijn, as the relay of the site sends it (server/networks/feeds.mjs), put in the shape
// of the TEC's: the views do not tell the networks apart. No network access here (realtime.ts asks the relay).
//
// The STIB says where its vehicles are and how long the next ones take to reach each stop, never which trip of the
// timetable they run: its waiting times are matched with the scheduled passages. De Lijn publishes the times of its
// trips but no position: its vehicles are placed between two stops, and drawn as estimates.
import { distanceMeters, fullStopId, fullTripId, runs, serviceDays, type Meta, type Pattern, type RouteTimetable, type Stops, type Trip } from "./data.ts";
import type { Alert, StopTimeUpdate, TripUpdate, Vehicle } from "./gtfsrt.ts";
import { LANG, type Lang } from "./i18n.ts";
import { brusselsNow, compactDate, epochOf } from "./time.ts";

type Said = Partial<Record<Lang, string>>;
export interface StibVehicles { t: number; v: [line: string, lat: number, lon: number, last: string, terminus: string][] }
export interface StibWaiting { t: number; p: Record<string, [line: string, seconds: number[], destination: string][]> }
export interface LijnTrips { t: number; u: [trip: string, date: string, cancelled: number, events: ([number, string, number, number] | [number, string])[]][] }
export interface Notices { t: number; a: { h: Said; d: Said; u?: Said; l: string[]; s: string[]; from?: number }[] }

const networkAt = (m: Meta, id: string) => m.networks.findIndex(n => n.id === id);

/** A stop's number as the STIB's live data writes it: "0470F" is 470. */
export const stopNumber = (id: string) => id.replace(/^0+(?=\d)|[A-Z]+$/g, "");

const numbered = new WeakMap<Stops, Map<string, number[]>>();
/** The stops of these two networks by "<network>:<number>". */
function stopsByNumber(s: Stops): Map<string, number[]> {
  let map = numbered.get(s);
  if (!map) {
    numbered.set(s, map = new Map());
    s.id.forEach((id, i) => {
      const [, network, own] = /^(stib|delijn):(.+)$/.exec(id) ?? [];
      if (!network) return;
      const key = `${network}:${network === "stib" ? stopNumber(own) : own}`, same = map!.get(key);
      same ? same.push(i) : map!.set(key, [i]);
    });
  }
  return map;
}

// ---------- STIB ----------
export function stibVehicles(m: Meta, data: StibVehicles): Vehicle[] {
  const n = m.networks[networkAt(m, "stib")];
  if (!n) return [];
  const seen = new Map<string, number>();
  return data.v.map(([line, lat, lon, last, terminus]) => {
    const key = `stib|${line}|${last}|${terminus}`, same = seen.get(key) ?? 0;
    seen.set(key, same + 1);
    return { id: `${key}|${same}`, label: "", lat, lon, timestamp: data.t, trip: { tripId: "", startDate: "", routeId: n.route + line, canceled: false } };
  });
}

interface Passage { pattern: Pattern; trip: Trip; date: string; position: number; at: number }
/** Scheduled passages of a line at each stop number, in seconds since 1970, from 20 minutes ago to an hour and a half ahead. */
function passages(m: Meta, s: Stops, timetable: RouteTimetable, now: number): Map<string, Passage[]> {
  const out = new Map<string, Passage[]>(), today = brusselsNow(now * 1000);
  for (const { date } of serviceDays(today.date, today.minutes)) {
    const midnight = epochOf(date, 0) / 1000;
    for (const pattern of timetable.patterns) for (const trip of pattern.trips) {
      const { times } = trip;
      if (midnight + times[times.length - 1] * 60 < now - 1200 || midnight + times[0] * 60 > now + 5400 || !runs(m, trip.service, date)) continue;
      // Nobody waits at the last stop.
      for (let position = 0; position < times.length - 1; position++) {
        const at = midnight + times[position] * 60;
        if (at < now - 1200 || at > now + 5400) continue;
        const key = stopNumber(s.id[pattern.stops[position]].slice("stib:".length)), list = out.get(key);
        const passage = { pattern, trip, date, position, at };
        list ? list.push(passage) : out.set(key, [passage]);
      }
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.at - b.at);
  return out;
}

/** A vehicle this early (s) or this late is taken for another trip. */
const EARLIEST = -180, LATEST = 1200;

/**
 * Pairs the times announced at a stop with its scheduled passages, both soonest first: in the same order, with the
 * smallest total gap, and as many pairs as possible. Gives the scheduled one of each announced time, or -1.
 */
export function pair(announced: number[], scheduled: number[]): number[] {
  const n = announced.length, k = scheduled.length;
  // best[i][j]: the cost of the first i announced among the first j scheduled. A time left alone costs more than any gap.
  const best = Array.from({ length: n + 1 }, (_, i) => new Float64Array(k + 1).fill(i * 2 * LATEST));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= k; j++) {
    const gap = announced[i - 1] - scheduled[j - 1];
    best[i][j] = Math.min(best[i][j - 1], best[i - 1][j] + 2 * LATEST, gap >= EARLIEST && gap <= LATEST ? best[i - 1][j - 1] + Math.abs(gap) : Infinity);
  }
  const out = new Array<number>(n).fill(-1);
  for (let i = n, j = k; i > 0 && j > 0;) {
    if (best[i][j] === best[i][j - 1]) j--;
    else if (best[i][j] === best[i - 1][j] + 2 * LATEST) i--;
    else { out[i - 1] = j - 1; i--; j--; }
  }
  return out;
}

/** The delays of the STIB lines read so far, from the waiting times at their stops. */
export function stibUpdates(m: Meta, s: Stops, timetables: RouteTimetable[], data: StibWaiting): TripUpdate[] {
  const network = networkAt(m, "stib"), updates = new Map<string, TripUpdate>();
  for (const timetable of timetables) {
    const r = m.routes[timetable.route];
    if (r?.network !== network) continue;
    const line = r.id.slice(m.networks[network].route.length);
    for (const [number, scheduled] of passages(m, s, timetable, data.t)) {
      const entries = (data.p[number] ?? []).filter(([l]) => l === line);
      // Short trips are announced under another destination: one line at one stop goes one way, whatever they say.
      const announced = entries.flatMap(([, seconds]) => seconds.map(x => data.t + x)).sort((a, b) => a - b);
      pair(announced, scheduled.map(p => p.at)).forEach((j, i) => {
        if (j < 0) return;
        const p = scheduled[j], tripId = fullTripId(m, r, p.trip), startDate = compactDate(p.date), key = `${tripId}|${startDate}`;
        let update = updates.get(key);
        if (!update) updates.set(key, update = { trip: { tripId, startDate, routeId: r.id, canceled: false }, timestamp: data.t, sparse: true, stops: [] });
        update.stops.push({ sequence: p.position + 1, stopId: fullStopId(m, s, p.pattern.stops[p.position]), skipped: false, noData: false,
          departure: { time: announced[i], delay: Math.round(announced[i] - p.at) } });
      });
    }
  }
  // Each stop is matched on its own: a time earlier than at the stop before belongs to another vehicle.
  for (const u of updates.values()) {
    let last = 0;
    u.stops = u.stops.sort((a, b) => a.sequence! - b.sequence!).filter(x => x.departure!.time! >= last - 60 && (last = Math.max(last, x.departure!.time!)));
  }
  return [...updates.values()];
}

/** The scheduled trip a STIB vehicle most likely runs: the one due closest to now at the last stop it served, towards its
 *  terminus when a trip goes there. */
export function tripOfVehicle(m: Meta, s: Stops, timetable: RouteTimetable, v: Vehicle, now = Date.now() / 1000): Omit<Passage, "at"> | undefined {
  const [, , last, terminus] = v.id.split("|");
  const list = passages(m, s, timetable, now).get(last) ?? [];
  const there = list.filter(p => [...p.pattern.stops].slice(p.position + 1).some(stop => stopNumber(s.id[stop].slice("stib:".length)) === terminus));
  const pool = there.length ? there : list;
  return pool.length ? pool.reduce((a, b) => Math.abs(b.at - now) < Math.abs(a.at - now) ? b : a) : undefined;
}

/** At its next stop, a vehicle is expected within this time (s): beyond, what is announced there is another one. */
const NEXT_STOP = 420;

/**
 * Seconds late of the STIB vehicles of one line, by id. The STIB does not say which trip they run: at the next stop, the
 * vehicle closest to it is the first one announced, the one behind it the second, and so on.
 */
export function stibDelays(s: Stops, list: Vehicle[], patterns: { stops: ArrayLike<number> }[], updates: TripUpdate[], now = Date.now() / 1000): Map<string, number> {
  const numbers = patterns.map(p => Array.from(p.stops, stop => stopNumber(s.id[stop].slice("stib:".length))));
  const heading = new Map<string, { id: string; meters: number }[]>();
  for (const v of list) {
    const [, , last, terminus] = v.id.split("|");
    const ways = numbers.map((n, p) => ({ p, at: n.indexOf(last), n })).filter(w => w.at >= 0 && w.at < w.n.length - 1);
    const way = ways.find(w => w.n.indexOf(terminus, w.at + 1) >= 0) ?? ways[0];
    if (!way) continue;
    const next = patterns[way.p].stops[way.at + 1], key = way.n[way.at + 1], waiting = heading.get(key) ?? [];
    waiting.push({ id: v.id, meters: distanceMeters(v.lat, v.lon, s.lat[next], s.lon[next]) });
    heading.set(key, waiting);
  }
  const announced = new Map<string, { time: number; delay: number }[]>();
  for (const u of updates) for (const x of u.stops) {
    const time = x.departure?.time, key = stopNumber(x.stopId.slice(x.stopId.lastIndexOf(":") + 1));
    if (time === undefined || x.departure!.delay === undefined || time < now - 60 || time > now + NEXT_STOP || !heading.has(key)) continue;
    announced.set(key, [...announced.get(key) ?? [], { time, delay: x.departure!.delay }]);
  }
  const out = new Map<string, number>();
  for (const [key, waiting] of heading) {
    const times = (announced.get(key) ?? []).sort((a, b) => a.time - b.time);
    waiting.sort((a, b) => a.meters - b.meters).forEach(({ id }, i) => { if (times[i]) out.set(id, times[i].delay); });
  }
  return out;
}

// ---------- De Lijn ----------
export function lijnUpdates(m: Meta, data: LijnTrips): TripUpdate[] {
  const n = m.networks[networkAt(m, "delijn")];
  if (!n) return [];
  return data.u.map(([id, startDate, cancelled, events]) => ({
    trip: { tripId: n.trip + id, startDate, routeId: n.route + id.split("_")[0], canceled: !!cancelled }, timestamp: data.t, sparse: true,
    stops: events.map(([sequence, stop, seconds, delay]): StopTimeUpdate => ({ sequence, stopId: n.stop + stop, skipped: seconds === undefined, noData: false,
      ...(seconds === undefined ? {} : { departure: { time: data.t + seconds, delay } }) })),
  }));
}

/** [line, trip, YYYYMMDD, latitude, longitude (both in ten-thousandths of a degree), minutes late when known]. */
type LijnRow = [number, number, number, number, number, number | null];
interface LijnColumns { day: number; others: [number, number][]; line: number[]; trip: number[]; lat: number[]; lon: number[]; late: (number | null)[] }
/** As the relay sends them (server/networks/feeds.mjs, placesSince): whole, or what changed since the ones named. */
export interface LijnAnswer { id: number; t: number; since?: number; all?: LijnColumns; gone?: number[]; lat?: number[]; lon?: number[]; late?: [number, number | null][]; add?: LijnColumns;
  u?: LijnTrips["u"]; c?: [string, string][] }
/** `u`: trips under way without a position; `c`: trips cancelled. */
export interface LijnPlaces { id: number; t: number; rows: LijnRow[]; u: LijnTrips["u"]; c: [string, string][] }

function lijnRows({ day, others, line, trip, lat, lon, late }: LijnColumns): LijnRow[] {
  const days = new Map(others);
  let l = 0, n = 0;
  return line.map((step, i) => { n = step ? trip[i] : n + trip[i]; l += step; return [l, n, days.get(i) ?? day, lat[i] + 510000, lon[i] + 40000, late[i]]; });
}

/** The state of the map after this answer, from the one before. Throws when they do not follow each other. */
export function lijnPlaces(a: LijnAnswer, before?: LijnPlaces): LijnPlaces {
  if (a.all) return { id: a.id, t: a.t, rows: lijnRows(a.all), u: a.u ?? [], c: a.c ?? [] };
  if (!before || a.since !== before.id) throw new Error("De Lijn: changes to another state");
  if (a.id === before.id) return before;
  const gone = new Set(a.gone), late = new Map(a.late);
  const kept = before.rows.filter((_, i) => !gone.has(i)).map(([line, trip, day, lat, lon, was], i): LijnRow =>
    [line, trip, day, lat + a.lat![i], lon + a.lon![i], late.has(i) ? late.get(i)! : was]);
  if (kept.length !== a.lat!.length) throw new Error("De Lijn: changes to another state");
  return { id: a.id, t: a.t, u: a.u ?? [], c: a.c ?? before.c, rows: [...kept, ...lijnRows(a.add!)].sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]) };
}

/** De Lijn's vehicles where they said they were. */
export function lijnPositions(m: Meta, data: LijnPlaces, now = Date.now() / 1000): Vehicle[] {
  const n = m.networks[networkAt(m, "delijn")];
  if (!n || now - data.t > 180) return [];
  return data.rows.map(([line, trip, day, lat, lon, late]) => ({ id: `delijn|${line}_${trip}|${day}`, label: "", lat: lat / 1e4, lon: lon / 1e4, timestamp: data.t,
    ...(late === null ? {} : { delay: late * 60 }), trip: { tripId: `${n.trip}${line}_${trip}`, startDate: String(day), routeId: n.route + line, canceled: false } }));
}

/** De Lijn's vehicles without a position, now: between the last stop passed and the next one, by time. */
export function lijnVehicles(m: Meta, s: Stops, data: Pick<LijnTrips, "t" | "u">, now = Date.now() / 1000): Vehicle[] {
  const n = m.networks[networkAt(m, "delijn")], at = stopsByNumber(s), seconds = now - data.t;
  if (!n) return [];
  const out: Vehicle[] = [];
  for (const [id, startDate, cancelled, events] of data.u) {
    if (cancelled) continue;
    const served = events.filter((e): e is [number, string, number, number] => e.length === 4);
    const next = served.findIndex(e => e[2] > seconds);
    if (next < 1) continue; // not left yet, or arrived
    const [a, b] = [served[next - 1], served[next]], from = at.get(`delijn:${a[1]}`)?.[0], to = at.get(`delijn:${b[1]}`)?.[0];
    if (from === undefined || to === undefined) continue;
    const f = b[2] > a[2] ? Math.min(1, Math.max(0, (seconds - a[2]) / (b[2] - a[2]))) : 0;
    out.push({ id: `delijn|${id}|${startDate}`, label: "", estimated: true, delay: b[3], timestamp: data.t, stopSequence: b[0],
      lat: s.lat[from] + f * (s.lat[to] - s.lat[from]), lon: s.lon[from] + f * (s.lon[to] - s.lon[from]),
      trip: { tripId: n.trip + id, startDate, routeId: n.route + id.split("_")[0], canceled: false } });
  }
  return out;
}

// ---------- disruptions, of either ----------
export function notices(m: Meta, s: Stops, network: string, data: Notices): Alert[] {
  const n = m.networks[networkAt(m, network)], at = stopsByNumber(s);
  if (!n) return [];
  // In the language of the app, else in the one most people of the region read.
  const say = (x: Said | undefined) => x?.[LANG] ?? (network === "stib" ? x?.fr ?? x?.nl : x?.nl ?? x?.fr) ?? x?.en ?? "";
  return data.a.map((a, i) => {
    const own = a.s.flatMap(number => at.get(`${network}:${number}`) ?? []);
    const header = say(a.h), description = say(a.d);
    return { id: `${network}-${i}`, network, header: header || description, description, url: say(a.u), periods: a.from ? [[a.from, 0]] : [],
      routes: a.l.map(line => n.route + line), stops: own.map(stop => fullStopId(m, s, stop)), stopNames: [...new Set(own.map(stop => s.name[stop]))] };
  });
}
