// The timetable as the app uses it: every network chosen put together in single lists of stops and
// lines, read from the files of files.ts. An index in these lists is only good until the next timetable; ids last.
import { ensure, keepVersion, networks, part, partHere, setBase, version, type NetworkFiles, type RawLine, type RawStops } from "./files.ts";
import { LANG } from "./i18n.ts";
import { addDays, daysBetween } from "./time.ts";
export { DATA_CACHE, isOutdated, linesFromWhole, newerVersion, published, tidy, version, type PublishedNetwork } from "./files.ts";

export interface Route {
  index: number; short: string; long: string; color: string; text: string; type: number; id: string;
  /** index in Meta.networks, and its id: "tec", "stib", "delijn" */
  network: number; net: string;
}

export interface Trip { id: string; service: number; times: Int32Array }
export interface Pattern {
  index: number; route: number; stops: Int32Array; headsign: string; direction: number; trips: Trip[];
  /** what a position does not allow, for those that do not allow everything: 1 getting on, 2 getting off, 3 both */
  access?: Map<number, number>;
}
/** Whether passengers may get on, or off, at this position. */
export const canBoard = (p: Pattern, position: number) => !((p.access?.get(position) ?? 0) & 1);
export const canAlight = (p: Pattern, position: number) => !((p.access?.get(position) ?? 0) & 2);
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
  /** The TEC's own ids; those of another network start with its name ("stib:1234"): favourites and addresses keep them. */
  id: string[]; network: Uint8Array; name: string[]; lat: Float64Array; lon: Float64Array; routes: number[][];
  /** place (parent station) of each stop */
  place: Int32Array;
  placeName: string[];
  /** stop indexes of each place */
  placeStops: number[][];
  /** folded place name + stop names, for search */
  placeSearch: string[];
}

export interface Meta {
  published: string; day0: string; services: string[]; routes: Route[];
  networks: {
    id: string; name: string; trip: string; stop: string; route: string; edition: RegExp;
    /** its part of `services`: the first one, and the one after the last */
    services: [number, number];
  }[];
}

let metaPromise: Promise<Meta> | undefined;
let stopsPromise: Promise<Stops> | undefined;
const routeFiles = new Map<number, Promise<RouteTimetable>>();
/** For tests and workers: where version.json lives (ends with "/"). Files already loaded are forgotten. */
export function setDataBase(base: string, only?: string[]) {
  setBase(base, only);
  metaPromise = stopsPromise = contexts = undefined;
  routeFiles.clear();
}

/** What reads the lines of a network: where its routes start in Meta.routes, its services in Meta.services, and the
 *  index in Stops of each of its stop numbers (-1: no longer served). */
interface Context { files: NetworkFiles; firstRoute: number; service: Map<string, number>; stopAt: Int32Array; say: Say }
type Say = (name: string) => string;
/** Names in Dutch for a network that has both (STIB), when the app is. */
const sayer = (files: NetworkFiles): Say => { const nl = LANG === "nl" ? files.raw.nl : undefined; return nl ? name => nl[name] ?? name : name => name; };
let contexts: Context[] | undefined;

export function meta(): Promise<Meta> {
  metaPromise ??= Promise.all([networks(), version()]).then(([list, { published }]) => {
    const day0 = list.map(n => n.raw.day0).sort()[0] ?? published;
    let services = 0;
    return {
      published, day0,
      networks: list.map(n => ({ id: n.id, name: n.name, trip: n.raw.trip, stop: n.raw.stop, route: n.raw.route, edition: new RegExp(n.raw.edition),
        services: [services, services += Object.keys(n.raw.services).length] as [number, number] })),
      // One calendar for all, from the first day of the earliest.
      services: list.flatMap(n => { const pad = "0".repeat(daysBetween(day0, n.raw.day0)); return Object.values(n.raw.services).map(days => pad + days); }),
      routes: list.flatMap((n, network) => n.raw.routes.map(r => ({ network, net: n.id, short: r[0], long: sayer(n)(r[1]), color: "#" + r[2], text: "#" + r[3], type: r[4], id: n.raw.route + r[5] })))
        .map((r, index) => ({ index, ...r })),
    };
  });
  metaPromise.catch(() => { metaPromise = undefined; });
  return metaPromise;
}

/** The line of this id or, when its timetable has a new edition since, the same line under its new id. */
export function lineById(m: Meta, id: string): Route | undefined {
  const exact = m.routes.find(r => r.id === id);
  if (exact) return exact;
  const network = m.networks.findIndex(n => id.startsWith(n.route)), edition = m.networks[network]?.edition;
  return edition && m.routes.find(r => r.network === network && r.id.replace(edition, "") === id.replace(edition, ""));
}

/** Ids as the live feeds write them. */
export function fullTripId(m: Meta, r: Route, trip: { id: string }) {
  const n = m.networks[r.network];
  // De Lijn: the end of its ids changes from one publication to the next; the line and the number of the trip are
  // enough to tell the trips of a day apart, and are all the relay sends (server/networks/feeds.mjs).
  return n.trip + (n.id === "delijn" ? `${r.id.slice(n.route.length)}_${trip.id.slice(0, trip.id.lastIndexOf("-"))}` : trip.id);
}
export function fullStopId(m: Meta, s: Stops, stop: number) {
  const n = m.networks[s.network[stop]];
  return n.stop + (n.id === "tec" ? s.id[stop] : s.id[stop].slice(n.id.length + 1));
}

/** Towns with a name in each language, one word of each: found by either one, whatever the network writes. */
const TOWNS = ("gent gand|antwerpen anvers|brugge bruges|leuven louvain|mechelen malines|kortrijk courtrai|oostende ostende|aalst alost|halle hal|vilvoorde vilvorde|"
  + "brussel bruxelles|tongeren tongres|ieper ypres|roeselare roulers|dendermonde termonde|ronse renaix|tienen tirlemont|veurne furnes|diksmuide dixmude|lier lierre|"
  + "geraardsbergen grammont|oudenaarde audenarde|zoutleeuw leau|menen menin|dunkerque duinkerke|luik liege|namen namur|bergen mons|doornik tournai|waver wavre|nijvel nivelles|"
  + "moeskroen mouscron|komen comines|aarlen arlon|geldenaken jodoigne|edingen enghien|terhulpen hulpe|zuid midi|noord nord|ukkel uccle|elsene ixelles|vorst forest|"
  + "schaarbeek schaerbeek|zinnik soignies|wezet vise").split("|").map(pair => pair.split(" "));
const OTHER_NAME = new Map(TOWNS.flatMap(([nl, fr]) => [[nl, fr], [fr, nl]]));
/** What a place is found by: its folded names, then the other names of the same words. */
export function searchText(names: string[]): string {
  const folded = fold([...new Set(names)].join(" ")), words = new Set(folded.split(" "));
  const more = [...words].flatMap(w => OTHER_NAME.get(w) ?? []);
  // "gare" and "sncb" both mean the railway station in TEC names; Dutch joins the word ("Pietersstation").
  if (/\b(gare|sncb|nmbs)\b|station\b/.test(folded)) more.push("gare", "sncb", "station");
  return [folded, ...more.filter(w => !words.has(w))].join(" ");
}

export const fold = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Each value is the difference from the previous one. */
function undelta(values: number[]): number[] {
  let sum = 0;
  return values.map(v => sum += v);
}

export function stops(): Promise<Stops> {
  stopsPromise ??= networks().then(async list => {
    await Promise.all(list.map(n => ensure(n, "stops")));
    const id: string[] = [], network: number[] = [], name: string[] = [], lat: number[] = [], lon: number[] = [], routes: number[][] = [];
    const place: number[] = [], placeName: string[] = [], placeStops: number[][] = [];
    const french: string[][] = [];
    let firstRoute = 0, firstService = 0;
    const found: Context[] = [];
    list.forEach((files, at) => {
      // Stops name their lines without the edition of the timetable: two editions at once share a name.
      const edition = new RegExp(files.raw.edition), routeAt = new Map<string, number[]>();
      files.raw.routes.forEach((r, i) => {
        const key = r[5].replace(edition, ""), same = routeAt.get(key);
        same ? same.push(firstRoute + i) : routeAt.set(key, [firstRoute + i]);
      });
      const stopAt: number[] = [], placeAt = new Map<number, number>(), say = sayer(files), nl = files.raw.nl;
      /** Both names of a stop in two languages: it is found by either one. */
      const names = (name: string) => nl?.[name] ? [name, nl[name]] : [name];
      for (const hash of files.raw.stops) {
        const raw = part<RawStops>(hash);
        const y = undelta(raw.y), x = undelta(raw.x), other = new Map(raw.q);
        const lists = raw.l.map(ids => ids.flatMap(r => routeAt.get(r) ?? []));
        let current = "";
        raw.id.forEach((stop, i) => {
          const coded = raw.n[i], shared = coded ? /^(\d+)\|/.exec(coded) : null;
          if (coded) current = shared ? current.slice(0, Number(shared[1])) + coded.slice(shared[0].length) : coded;
          if (!raw.l[raw.r[i]].length) { stopAt.push(-1); return; } // no longer served
          const index = id.length, first = raw.f + i - raw.g[i];
          stopAt.push(index);
          let own = placeAt.get(first);
          if (own === undefined) {
            placeAt.set(first, own = placeName.length);
            const called = other.get(i) ?? current;
            placeName.push(say(called));
            placeStops.push([]);
            french.push(names(called));
          }
          if (nl) french[own].push(...names(current));
          placeStops[own].push(index);
          id.push(files.id === "tec" ? stop : `${files.id}:${stop}`);
          network.push(at); name.push(say(current)); lat.push(y[i] / 1e5); lon.push(x[i] / 1e5); place.push(own); routes.push(lists[raw.r[i]]);
        });
      }
      const services = Object.keys(files.raw.services);
      found.push({ files, firstRoute, service: new Map(services.map((k, i) => [k, firstService + i])), stopAt: Int32Array.from(stopAt), say });
      firstRoute += files.raw.routes.length;
      firstService += services.length;
    });
    contexts = found;
    keepVersion();
    const placeSearch = placeName.map((n, g) => searchText([n, ...placeStops[g].map(i => name[i]), ...french[g]]));
    return {
      id, network: Uint8Array.from(network), name, routes, place: Int32Array.from(place), placeName, placeStops, placeSearch,
      lat: Float64Array.from(lat), lon: Float64Array.from(lon),
    };
  });
  stopsPromise.catch(() => { stopsPromise = undefined; });
  return stopsPromise;
}

// ---------- lines ----------
export interface CompactTrip { id: string; service: number; start: number; gaps: number[] }
export interface CompactPattern { stops: Int32Array; headsign: string; direction: number; access?: Map<number, number>; trips: CompactTrip[] }

const contextOf = (route: number) => contexts?.filter(c => c.firstRoute <= route).at(-1);
const hashOf = (c: Context, route: number) => c.files.raw.routes[route - c.firstRoute]?.[6];

/** Whether the line's timetable is here already, without any download. */
export function routeHere(route: number): boolean {
  const c = contextOf(route), hash = c && hashOf(c, route);
  return !!hash && partHere(hash);
}

const accessOf = (a: number[] | undefined) => a && new Map(a.flatMap((position, i) => i % 2 ? [] : [[position, a[i + 1]] as [number, number]]));

/** A line whose timetable is here. Trips that no longer run are left out: a file is kept as long as the days to come
 *  are right, so it can still hold some of the past, on stops that may be gone. */
export function compactRoute(route: number): CompactPattern[] {
  const c = contextOf(route)!, raw = part<RawLine>(hashOf(c, route));
  const kinds = raw.k.map(k => {
    const [service, tail, whole] = typeof k === "string" ? [k, "-" + k] : k;
    return { service: c.service.get(service), tail, whole };
  });
  const out: CompactPattern[] = [];
  for (const p of raw.p) {
    const trips: CompactTrip[] = [];
    let number = 0, start = 0, i = 0;
    for (let run = 0; run < p.k.length; run += 2) {
      const { service, tail, whole } = kinds[p.k[run]];
      for (const end = i + p.k[run + 1]; i < end; i++) {
        number += p.n[i];
        start += p.t[i];
        if (service !== undefined) trips.push({ id: whole ? tail : number + tail, service, start, gaps: raw.g[p.g[i]] });
      }
    }
    const at = undelta(p.s).map(n => c.stopAt[n]);
    if (!trips.length || at.some(stop => stop === undefined || stop < 0)) continue;
    trips.sort((a, b) => a.start - b.start);
    out.push({ stops: Int32Array.from(at), headsign: c.say(p.h), direction: p.d, access: accessOf(p.a), trips });
  }
  return out;
}

/** The lines read so far on this page. */
export const routesRead = (): Promise<RouteTimetable[]> => Promise.all(routeFiles.values());

export function route(index: number): Promise<RouteTimetable> {
  let pending = routeFiles.get(index);
  if (!pending) {
    pending = loadRoutes([index]).then(() => ({
      route: index,
      patterns: compactRoute(index).map(({ trips, ...p }, i) => ({
        index: i, route: index, ...p,
        trips: trips.map(({ id, service, start, gaps }) => {
          const times = new Int32Array(gaps.length + 1);
          times[0] = start;
          for (let j = 0; j < gaps.length; j++) times[j + 1] = start += gaps[j];
          return { id, service, times };
        }),
      })),
    }));
    pending.catch(() => routeFiles.delete(index));
    routeFiles.set(index, pending);
  }
  return pending;
}

/** Brings the timetables of these lines here. */
async function loadRoutes(list: number[]) {
  await stops(); // lines name their stops by number
  await Promise.all(contexts!.map(c => {
    const hashes = list.filter(r => contextOf(r) === c).map(r => hashOf(c, r));
    if (hashes.some(h => !h)) throw new Error("Ligne inconnue");
    return hashes.length ? ensure(c.files, "routes", hashes) : undefined;
  }));
}

export async function routesOf(list: Iterable<number>) {
  const wanted = [...new Set(list)];
  // Asked for together: most of a network comes in a single download.
  await loadRoutes(wanted.filter(r => !routeFiles.has(r)));
  return Promise.all(wanted.map(route));
}

/** Brings every line of these networks here: about 550 KB the first time for the TEC, then only the lines that changed. */
export async function loadEveryRoute(progress?: (done: number, total: number) => void, only?: string[]) {
  await stops();
  const list = contexts!.filter(c => !only || only.includes(c.files.id));
  const done = list.map(() => 0), total = list.reduce((sum, c) => sum + c.files.raw.routes.length, 0);
  await Promise.all(list.map((c, i) => ensure(c.files, "routes", undefined, n => {
    done[i] = n;
    progress?.(done.reduce((a, b) => a + b, 0), total);
  })));
}

/** True when the service runs on the given date. */
export function runs(m: Meta, service: number, date: string): boolean {
  const day = daysBetween(m.day0, date);
  return day >= 0 && m.services[service]?.[day] === "1";
}

/** First and last day the loaded timetable, or that of one network, has trips on (YYYY-MM-DD). */
export function calendarRange(m: Meta, network?: number): { first: string; last: string } {
  let first = Infinity, last = -1;
  for (const days of network === undefined ? m.services : m.services.slice(...m.networks[network].services)) {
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
        if (!wanted.has(pattern.stops[position]) || !canBoard(pattern, position)) continue;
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
