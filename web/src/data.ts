// Static timetable files produced by tools/build_data.py. Everything below data/<version>/ is immutable.
import { addDays, daysBetween } from "./time.ts";

export interface Route {
  index: number; short: string; long: string; color: string; text: string; type: number; id: string;
}

export interface Trip { id: string; service: number; times: Int32Array }
export interface Pattern { index: number; route: number; stops: Int32Array; headsign: string; direction: number; trips: Trip[] }
/** One way of a line: every variant run that way (short trips, other ends), and the usual one, which names it. */
export interface Direction { main: Pattern; patterns: Pattern[] }
export function directions(patterns: Pattern[]): Direction[] {
  const ways = new Map<number, Pattern[]>();
  for (const p of patterns) ways.set(p.direction, [...ways.get(p.direction) ?? [], p]);
  return [...ways].sort(([a], [b]) => a - b).map(([, list]) => ({
    main: list.reduce((best, p) => p.trips.length > best.trips.length || (p.trips.length === best.trips.length && p.stops.length > best.stops.length) ? p : best),
    patterns: list,
  }));
}
export interface RouteTimetable { route: number; patterns: Pattern[] }

export interface Stops {
  id: string[]; name: string[]; lat: Float64Array; lon: Float64Array; routes: number[][];
  /** place (parent station) of each stop */
  place: Int32Array;
  placeName: string[];
  /** stop indexes of each place */
  placeStops: number[][];
  /** folded place name + stop names, for search */
  placeSearch: string[];
}

export interface Meta {
  published: string; day0: string; tripPrefix: string; stopPrefix: string; services: string[]; routes: Route[];
}

let DATA = typeof document === "undefined" ? "data/" : new URL("data/", document.baseURI).href;
/** For tests and other hosts: where version.json lives (ends with "/"). Files already loaded are forgotten. */
export const setDataBase = (base: string) => {
  DATA = base;
  versionPromise = metaPromise = stopsPromise = undefined;
  routeFiles.clear();
  loadedRoutes.clear();
};
let versionPromise: Promise<{ v: string; published: string }> | undefined;
let metaPromise: Promise<Meta> | undefined;
let stopsPromise: Promise<Stops> | undefined;
const routeFiles = new Map<number, Promise<RouteTimetable>>();
const loadedRoutes = new Map<number, RouteTimetable>();

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.json() as Promise<T>;
}

export function version() {
  if (!versionPromise) {
    versionPromise = json<{ v: string; published: string }>(DATA + "version.json", { cache: "no-cache" });
    // A failed load is not kept: the next view tries again instead of failing until the page is reloaded.
    versionPromise.catch(() => { versionPromise = undefined; });
  }
  return versionPromise;
}

/**
 * Thrown when the site has published a new timetable since this page loaded its own: the old files are gone from the
 * site (and from the offline cache), so only a reload can go on. Happens to a tab, or an installed app, left open
 * across a nightly update.
 */
export class OutdatedTimetable extends Error {
  constructor() {
    super("OutdatedTimetable: de nouveaux horaires ont été publiés");
    this.name = "OutdatedTimetable";
  }
}
export const isOutdated = (error: unknown) => String(error).includes("OutdatedTimetable");

/**
 * Whether the site now publishes another timetable than the one this page loaded (false when it cannot tell). Asked
 * as "version.json?check": the service worker then only passes the question on. A plain read of version.json makes
 * it drop the files of any other timetable, which this page still runs on until it is reloaded: an installed app
 * would lose its offline timetable at the half-hourly check.
 */
export async function newerVersion(): Promise<boolean> {
  const loaded = await versionPromise?.catch(() => undefined);
  if (!loaded) return false;
  try {
    const fresh = await json<{ v: string }>(DATA + "version.json?check", { cache: "no-store" });
    return fresh.v !== loaded.v;
  } catch {
    return false;
  }
}

async function file<T>(name: string): Promise<T> {
  const { v } = await version();
  try {
    return await json<T>(`${DATA}${v}/${name}`);
  } catch (error) {
    if (await newerVersion()) throw new OutdatedTimetable();
    throw error;
  }
}

export function meta(): Promise<Meta> {
  metaPromise ??= file<any>("meta.json").then(raw => ({
    ...raw,
    routes: raw.routes.map((r: any[], index: number) => ({
      index, short: r[0], long: r[1], color: "#" + r[2], text: "#" + r[3], type: r[4], id: r[5],
    })),
  }));
  metaPromise.catch(() => { metaPromise = undefined; });
  return metaPromise;
}

export const fold = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Coordinates come as 1e-5 degrees, each one the difference from the previous stop. */
function undelta(values: number[]): Float64Array {
  let sum = 0;
  return Float64Array.from(values, v => (sum += v) / 1e5);
}

export function stops(): Promise<Stops> {
  stopsPromise ??= file<any>("stops.json").then(raw => {
    const name: string[] = raw.n.map((i: number) => raw.names[i]);
    const placeName: string[] = raw.places.map((i: number) => raw.names[i]);
    const placeStops: number[][] = placeName.map(() => []);
    raw.g.forEach((g: number, i: number) => placeStops[g].push(i));
    // "gare" and "sncb" both mean the railway station in TEC names.
    const placeSearch = placeName.map((n, g) => {
      const folded = fold([n, ...new Set(placeStops[g].map(i => name[i]))].join(" "));
      return /\b(gare|sncb|station)\b/.test(folded) ? folded + " gare sncb station" : folded;
    });
    return {
      id: raw.id, name, routes: raw.r, place: Int32Array.from(raw.g), placeName, placeStops, placeSearch,
      lat: undelta(raw.y), lon: undelta(raw.x),
    };
  });
  stopsPromise.catch(() => { stopsPromise = undefined; });
  return stopsPromise;
}

/** Turns delta-encoded trips ([id, service, t0, d1, d2…]) into absolute times. */
export function decodeRoute(route: number, raw: { p: any[] }): RouteTimetable {
  return {
    route,
    patterns: raw.p.map((p, index) => ({
      index, route, stops: Int32Array.from(p.s), headsign: p.h, direction: p.d,
      trips: p.t.map((t: any[]) => {
        const times = new Int32Array(t.length - 2);
        let clock = 0;
        for (let i = 2; i < t.length; i++) times[i - 2] = clock += t[i];
        return { id: t[0], service: t[1], times };
      }),
    })),
  };
}

export function route(index: number): Promise<RouteTimetable> {
  let pending = routeFiles.get(index);
  if (!pending) {
    pending = file<{ p: any[] }>(`r/${index}.json`).then(raw => decodeRoute(index, raw));
    pending.then(t => { if (routeFiles.get(index) === pending) loadedRoutes.set(index, t); }, () => routeFiles.delete(index));
    routeFiles.set(index, pending);
  }
  return pending;
}

/** The line's timetable when it is already here; route() downloads it. */
export const loadedRoute = (index: number) => loadedRoutes.get(index);

export function routesOf(list: Iterable<number>) {
  return Promise.all([...new Set(list)].map(route));
}

/** True when the service runs on the given date. */
export function runs(m: Meta, service: number, date: string): boolean {
  const day = daysBetween(m.day0, date);
  return day >= 0 && m.services[service]?.[day] === "1";
}

/** First and last day the loaded timetable has trips on (YYYY-MM-DD). */
export function calendarRange(m: Meta): { first: string; last: string } {
  let first = Infinity, last = -1;
  for (const days of m.services) {
    const a = days.indexOf("1"), b = days.lastIndexOf("1");
    if (a >= 0 && a < first) first = a;
    if (b > last) last = b;
  }
  return { first: addDays(m.day0, Number.isFinite(first) ? first : 0), last: addDays(m.day0, Math.max(last, 0)) };
}

/** Service days to look at for a time window on `date`: trips after midnight belong to the day before. */
export function serviceDays(date: string, from: number): { date: string; shift: number }[] {
  const days = [{ date, shift: 0 }];
  if (from < 6 * 60) days.push({ date: addDays(date, -1), shift: 1440 });
  return days;
}

export interface Departure {
  route: Route; pattern: Pattern; trip: Trip; position: number; date: string; minutes: number; stop: number;
}

/**
 * Scheduled departures from any of `at` between `from` and `to` (minutes on `date`), soonest first.
 * The last stop of a pattern is skipped: nobody departs from the terminus.
 */
export async function departures(at: number[], date: string, from: number, to: number, limit = 60): Promise<Departure[]> {
  const [m, s] = await Promise.all([meta(), stops()]);
  const wanted = new Set(at);
  const timetables = await routesOf(at.flatMap(i => s.routes[i] ?? []));
  const out: Departure[] = [];
  for (const { route: r, patterns } of timetables) {
    for (const pattern of patterns) {
      for (let position = 0; position < pattern.stops.length - 1; position++) {
        if (!wanted.has(pattern.stops[position])) continue;
        for (const day of serviceDays(date, from)) {
          for (const trip of pattern.trips) {
            const minutes = trip.times[position] - day.shift;
            if (minutes < from || minutes > to || !runs(m, trip.service, day.date)) continue;
            out.push({ route: m.routes[r], pattern, trip, position, date: day.date, minutes: trip.times[position], stop: pattern.stops[position] });
          }
        }
      }
    }
  }
  const absolute = (d: Departure) => d.minutes - (d.date === date ? 0 : 1440);
  return out.sort((a, b) => absolute(a) - absolute(b)).slice(0, limit);
}

export interface ScheduledPosition {
  route: number; pattern: Pattern; trip: Trip; date: string; position: number; lat: number; lon: number;
}

/**
 * Where the trips of these lines should be now, from the timetable alone: for vehicles that send no GPS (the
 * Charleroi metro, some buses). Like the Android app, each one is placed between the two stops it runs between, by
 * time, but in a straight line (the site has no line shapes).
 */
export function scheduledPositions(m: Meta, s: Stops, timetables: RouteTimetable[], date: string, seconds: number): ScheduledPosition[] {
  const out: ScheduledPosition[] = [];
  const minutesNow = seconds / 60;
  for (const { route: r, patterns } of timetables) {
    for (const pattern of patterns) {
      for (const day of serviceDays(date, Math.floor(minutesNow))) {
        const t = minutesNow + day.shift;
        for (const trip of pattern.trips) {
          const times = trip.times;
          if (t < times[0] || t >= times[times.length - 1] || !runs(m, trip.service, day.date)) continue;
          let i = 0;
          while (i < times.length - 2 && times[i + 1] <= t) i++;
          const span = times[i + 1] - times[i];
          const f = span > 0 ? (t - times[i]) / span : 0;
          const a = pattern.stops[i], b = pattern.stops[i + 1];
          out.push({
            route: r, pattern, trip, date: day.date, position: i,
            lat: s.lat[a] + f * (s.lat[b] - s.lat[a]), lon: s.lon[a] + f * (s.lon[b] - s.lon[a]),
          });
        }
      }
    }
  }
  return out;
}

export function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const x = (lon2 - lon1) * rad * Math.cos(((lat1 + lat2) / 2) * rad);
  const y = (lat2 - lat1) * rad;
  return Math.sqrt(x * x + y * y) * 6371000;
}

/** Stops within `radius` metres, nearest first, with a simple linear scan (46 000 stops take a few ms). */
export function nearby(s: Stops, lat: number, lon: number, radius = 500): { stop: number; meters: number }[] {
  const out: { stop: number; meters: number }[] = [];
  const dLat = radius / 111000;
  for (let i = 0; i < s.id.length; i++) {
    if (Math.abs(s.lat[i] - lat) > dLat) continue;
    const meters = distanceMeters(lat, lon, s.lat[i], s.lon[i]);
    if (meters <= radius) out.push({ stop: i, meters });
  }
  return out.sort((a, b) => a.meters - b.meters);
}


/** Places whose name (or one of their stops' names) contains every word of the query, best matches first. */
export function searchPlaces(s: Stops, query: string, limit = 12): number[] {
  const words = fold(query).split(" ").filter(Boolean);
  if (!words.length) return [];
  const scored: [number, number][] = [];
  s.placeSearch.forEach((folded, place) => {
    if (!words.every(w => folded.includes(w))) return;
    const own = fold(s.placeName[place]);
    const score = (own.startsWith(words[0]) ? 0 : 10) + (words.every(w => own.includes(w)) ? 0 : 20)
      + (own.split(" ").includes(words[0]) ? 0 : 5) - Math.min(s.placeStops[place].length, 10) / 5 + own.length / 100;
    scored.push([score, place]);
  });
  return scored.sort((a, b) => a[0] - b[0]).slice(0, limit).map(x => x[1]);
}

/** Centre of a place. */
export function placeCentre(s: Stops, place: number): [number, number] {
  const list = s.placeStops[place];
  return [list.reduce((a, i) => a + s.lat[i], 0) / list.length, list.reduce((a, i) => a + s.lon[i], 0) / list.length];
}

/** Downloads every route file once so the service worker keeps the whole network offline (2–3 MB compressed). */
export async function downloadAll(progress: (done: number, total: number) => void) {
  const [m, { v }] = await Promise.all([meta(), version()]);
  let done = 0;
  const queue = m.routes.map(r => r.index);
  const worker = async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      // Each file is tried three times: one dropped request (or the service worker being replaced by a new version
      // in the middle) must not throw away the whole download.
      for (let attempt = 1; ; attempt++) {
        try {
          const response = await fetch(`${DATA}${v}/r/${next}.json`);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          await response.arrayBuffer();
          break;
        } catch (error) {
          if (attempt >= 3) throw new Error(`ligne ${m.routes[next]?.short ?? next} : ${error instanceof Error ? error.message : error}`);
          await new Promise(resolve => setTimeout(resolve, 800 * attempt));
        }
      }
      progress(++done, m.routes.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
}
