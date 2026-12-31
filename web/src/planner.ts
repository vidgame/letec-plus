// Journey planner, computed in the browser: RAPTOR (round-based public transit routing) over the lines that can
// matter for this trip. Up to six changes. No server and no full network download: the lines are picked from the
// stops index (which lines serve which stop), then only their timetable files are loaded.
import { canAlight, canBoard, distanceMeters, meta, placeCentre, route as routeFile, routesOf, runs, stops, type Meta, type Pattern, type Route, type RouteTimetable, type Stops, type Trip } from "./data.ts";
import { runTimes, type LiveAnswers, type RunTimes } from "./ontime.ts";
import { changeRisks, outlook, type Known, type Outlook } from "./risk.ts";
import { addDays } from "./time.ts";

/** How a place is remembered (favourites, follow-up): timetable indexes change with every new timetable. */
export type PlaceRef = { kind: "stop"; stopId: string } | { kind: "point"; lat: number; lon: number };
export interface Place { label: string; stops: { stop: number; walk: number }[]; lat?: number; lon?: number; ref?: PlaceRef }

export interface Leg {
  route: Route; pattern: Pattern; trip: Trip; date: string;
  /** minutes to take off the trip's own times to get minutes on the query date (1440 for yesterday's trips) */
  shift: number;
  from: number; to: number; // positions in the pattern
  depart: number; arrive: number; // minutes on the query date
}
/** A change between two legs: walking minutes (0 at the same stop), metres walked, then the wait at the stop. */
export interface Transfer {
  walk: number; meters: number; wait: number;
  /** The arrival at the destination by the best way on once this change is missed; none when undefined. */
  back?: number;
  /** When to be at the stop of the change, at the latest, to take that way on. */
  backBy?: number;
}
export interface Journey {
  legs: Leg[]; depart: number; arrive: number; walkStart: number; walkEnd: number;
  /** walking minutes between legs, all changes together */
  transferWalk: number;
  transfers: Transfer[];
  /** The arrival by the best way on from the first stop, once its vehicle is missed; none when undefined. */
  back?: number;
  /** What to expect of it, vehicles missed included. */
  outlook?: Outlook;
}

export const WALK_METERS_PER_MINUTE = 75;
/** On 90 journeys drawn at random (29 December 2026), six changes and 500 m on foot between two stops found 63 instead of 60
 *  with four and 300 m, and made four others much shorter, for the same time and as many lines read. More changes gained
 *  nothing. */
export const MAX_TRANSFERS = 6;
const TRANSFER_RADIUS = 500;
const MIN_TRANSFER = 2;
/** At most this many lines are loaded for one search (a few KB each, compressed). */
const MAX_ROUTES = 160;
const INF = 0x3fffffff;
const MAX_WAIT = 120;
const MAX_DURATION = 8 * 60;

export const walkMinutes = (meters: number) => Math.ceil(meters / WALK_METERS_PER_MINUTE);
/** Every minute on foot: to the first stop, between legs and from the last stop. */
export const journeyWalk = (j: Journey) => j.walkStart + j.walkEnd + j.transferWalk;
/** Shortest wait at a change, Infinity without change: the "margin" of a journey. */
export const journeyMargin = (j: Journey) => j.transfers.length ? Math.min(...j.transfers.map(t => t.wait)) : Infinity;
export const journeyKey = (j: Journey) => j.legs.length
  ? j.legs.map(l => `${l.trip.id}:${l.date}:${l.from}:${l.to}`).join("/")
  : `walk:${j.depart}`;

// ---------- the stops index: lines of each stop, stops near each stop ----------
const CELL = 0.005; // latitude degrees, about 556 m; longitude cells are 1.5 times wider (about 530 m here): more than TRANSFER_RADIUS
interface Network { routeStops: number[][]; grid: Map<number, number[]>; near: Map<number, [number, number][]>; links: Map<number, number[]> }
const networks = new WeakMap<Stops, Network>();
const cellOf = (lat: number, lon: number) => Math.floor(lat / CELL) * 1_000_000 + Math.floor(lon / (CELL * 1.5));

function networkOf(s: Stops, routeCount: number): Network {
  let net = networks.get(s);
  if (!net) {
    const routeStops: number[][] = Array.from({ length: routeCount }, () => []);
    const grid = new Map<number, number[]>();
    for (let i = 0; i < s.id.length; i++) {
      for (const r of s.routes[i] ?? []) routeStops[r]?.push(i);
      const key = cellOf(s.lat[i], s.lon[i]);
      const list = grid.get(key);
      list ? list.push(i) : grid.set(key, [i]);
    }
    net = { routeStops, grid, near: new Map(), links: new Map() };
    networks.set(s, net);
  }
  return net;
}

/** Stops within TRANSFER_RADIUS of a stop (itself left out), with the distance in metres. */
function nearStops(s: Stops, net: Network, stop: number): [number, number][] {
  let found = net.near.get(stop);
  if (!found) {
    found = [];
    const row = Math.floor(s.lat[stop] / CELL), col = Math.floor(s.lon[stop] / (CELL * 1.5));
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      for (const other of net.grid.get((row + dr) * 1_000_000 + col + dc) ?? []) {
        if (other === stop) continue;
        const meters = distanceMeters(s.lat[stop], s.lon[stop], s.lat[other], s.lon[other]);
        if (meters <= TRANSFER_RADIUS) found.push([other, meters]);
      }
    }
    net.near.set(stop, found);
  }
  return found;
}

/** Lines a passenger can change to from a line: those sharing one of its stops or stopping a short walk away. */
function linksOf(s: Stops, net: Network, r: number): number[] {
  let found = net.links.get(r);
  if (!found) {
    const set = new Set<number>();
    for (const stop of net.routeStops[r] ?? []) {
      for (const other of s.routes[stop] ?? []) set.add(other);
      for (const [near] of nearStops(s, net, stop)) for (const other of s.routes[near] ?? []) set.add(other);
    }
    set.delete(r);
    found = [...set];
    net.links.set(r, found);
  }
  return found;
}

export function centreOf(s: Stops, place: Place): [number, number] {
  if (place.lat !== undefined && place.lon !== undefined) return [place.lat, place.lon];
  const own = place.stops.filter(x => x.walk === 0);
  const list = (own.length ? own : place.stops).map(x => x.stop);
  if (!list.length) return [NaN, NaN];
  return [list.reduce((a, i) => a + s.lat[i], 0) / list.length, list.reduce((a, i) => a + s.lon[i], 0) / list.length];
}

/**
 * Lines worth loading: in a corridor around the straight line from start to destination, and on a chain of at most
 * `maxTransfers` changes between a line of the start and a line of the destination (counted on the stops index,
 * without any timetable). The fewest changes needed, plus up to two, so faster journeys with one more change count.
 */
function candidateRoutes(s: Stops, routeCount: number, origin: Place, destination: Place, maxTransfers: number): number[] {
  const net = networkOf(s, routeCount);
  const fromRoutes = new Set(origin.stops.flatMap(o => s.routes[o.stop] ?? []));
  const toRoutes = new Set(destination.stops.flatMap(d => s.routes[d.stop] ?? []));
  if (!fromRoutes.size || !toRoutes.size) return [];
  const [oLat, oLon] = centreOf(s, origin), [dLat, dLon] = centreOf(s, destination);
  const straight = distanceMeters(oLat, oLon, dLat, dLon);
  const allowance = 0.5 * straight + 8000;
  const detour = new Map<number, number>();
  const detourOf = (r: number) => {
    let d = detour.get(r);
    if (d === undefined) {
      d = Infinity;
      for (const stop of net.routeStops[r] ?? []) {
        d = Math.min(d, distanceMeters(oLat, oLon, s.lat[stop], s.lon[stop]) + distanceMeters(s.lat[stop], s.lon[stop], dLat, dLon) - straight);
      }
      detour.set(r, d);
    }
    return d;
  };
  const allowed = (r: number) => fromRoutes.has(r) || toRoutes.has(r) || detourOf(r) <= allowance;
  const hops = (start: Set<number>) => {
    const dist = new Map<number, number>([...start].map(r => [r, 0]));
    let frontier = [...start];
    for (let hop = 1; hop <= maxTransfers && frontier.length; hop++) {
      const next: number[] = [];
      for (const r of frontier) for (const other of linksOf(s, net, r)) {
        if (dist.has(other) || !allowed(other)) continue;
        dist.set(other, hop);
        next.push(other);
      }
      frontier = next;
    }
    return dist;
  };
  const fromHops = hops(fromRoutes), toHops = hops(toRoutes);
  let fewest = Infinity;
  for (const [r, h] of fromHops) { const back = toHops.get(r); if (back !== undefined) fewest = Math.min(fewest, h + back); }
  if (fewest > maxTransfers) return [];
  for (let slack = 2; ; slack--) {
    const limit = Math.min(maxTransfers, fewest + slack);
    const keep = [...fromHops].filter(([r, h]) => { const back = toHops.get(r); return back !== undefined && h + back <= limit; }).map(([r]) => r);
    if (keep.length <= MAX_ROUTES) return keep;
    if (slack === 0) return keep.sort((a, b) => detourOf(a) - detourOf(b)).slice(0, MAX_ROUTES);
  }
}

// ---------- timetables of the chosen lines, ready for the search ----------
/** `times`: those of the trip, or the real ones when they are known. */
interface Run { trip: Trip; date: string; shift: number; times: ArrayLike<number>; live: boolean; skipped?: Set<number> }
/** `live`: some of the runs are not on time, and may be out of order. */
interface PatternData { pattern: Pattern; route: Route; runs: Run[]; live: boolean }
interface Workspace {
  ready: Int32Array[]; arrival: Int32Array[]; tripRec: Int32Array[]; footFrom: Int32Array[]; bestReady: Int32Array; bestArrival: Int32Array;
}
interface Context {
  s: Stops; net: Network; date: string; patterns: PatternData[];
  /** for each stop: [pattern, position] pairs */
  at: Map<number, [number, number][]>;
  /** arrays reused from one search to the next (a few MB) */
  ws?: Workspace;
}

function prepare(m: Meta, s: Stops, net: Network, timetables: RouteTimetable[], date: string, real?: RunTimes): Context {
  const days: [string, number][] = [[addDays(date, -1), 1440], [date, 0], [addDays(date, 1), -1440]];
  const patterns: PatternData[] = [];
  const at = new Map<number, [number, number][]>();
  for (const { route, patterns: list } of timetables) {
    for (const pattern of list) {
      const ownRuns: Run[] = [];
      let live = false;
      for (const [day, shift] of days) {
        for (const trip of pattern.trips) {
          // Yesterday's trips only matter while still running after midnight.
          if (shift === 1440 && trip.times[trip.times.length - 1] < 1440) continue;
          if (!runs(m, trip.service, day)) continue;
          const now = real?.(route, pattern.stops, trip, day);
          if (now) live = true;
          if (now !== "cancelled") ownRuns.push({ trip, date: day, shift, times: now?.times ?? trip.times, live: !!now, skipped: now?.skipped });
        }
      }
      if (!ownRuns.length) continue;
      // Trips of a pattern do not overtake each other: sorted at the first stop, they are sorted at every stop.
      ownRuns.sort((a, b) => (a.times[0] - a.shift) - (b.times[0] - b.shift));
      const index = patterns.push({ pattern, route: m.routes[route], runs: ownRuns, live }) - 1;
      pattern.stops.forEach((stop, position) => {
        const list = at.get(stop);
        list ? list.push([index, position]) : at.set(stop, [[index, position]]);
      });
    }
  }
  return { s, net, date, patterns, at };
}

function earliestRun(p: PatternData, position: number, after: number): number {
  if (p.live) {
    let best = -1, soonest = INF;
    p.runs.forEach((r, i) => {
      const t = r.times[position] - r.shift;
      if (t >= after && t < soonest && !r.skipped?.has(position)) { best = i; soonest = t; }
    });
    return best;
  }
  let lo = 0, hi = p.runs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const r = p.runs[mid];
    if (r.times[position] - r.shift < after) lo = mid + 1; else hi = mid;
  }
  return lo < p.runs.length ? lo : -1;
}

/** With the live times each leg was found with, when there are some. */
type Found = Journey & { known: Known[] };
interface Search { origin: Map<number, number>; target: Map<number, number>; minTransfer: number; radius: number; legs: number }

/** One RAPTOR search: the earliest arrival for each number of legs (each better than with fewer legs). */
function raptor(ctx: Context, q: Search, after: number): Found[] {
  const { s, patterns, at } = ctx;
  const n = s.id.length, R = q.legs;
  if (!ctx.ws || ctx.ws.ready.length < R + 1) {
    const rounds = (fill: number) => Array.from({ length: R + 1 }, () => new Int32Array(n).fill(fill));
    ctx.ws = { ready: rounds(INF), arrival: rounds(INF), tripRec: rounds(-1), footFrom: rounds(-2), bestReady: new Int32Array(n), bestArrival: new Int32Array(n) };
  }
  const { ready, arrival, tripRec, footFrom, bestReady, bestArrival } = ctx.ws;
  for (let k = 0; k <= R; k++) { ready[k].fill(INF); arrival[k].fill(INF); tripRec[k].fill(-1); footFrom[k].fill(-2); }
  bestReady.fill(INF); bestArrival.fill(INF);
  const recPattern: number[] = [], recRun: number[] = [], recBoard: number[] = [], recAlight: number[] = [];

  let marked = new Set<number>();
  for (const [stop, walk] of q.origin) {
    const t = after + walk;
    if (t < ready[0][stop]) { ready[0][stop] = bestReady[stop] = t; footFrom[0][stop] = -1; marked.add(stop); }
  }
  let bound = INF;
  const found: { legs: number; stop: number }[] = [];
  for (let k = 1; k <= R && marked.size; k++) {
    const queue = new Map<number, number>();
    for (const stop of marked) for (const [p, position] of at.get(stop) ?? []) {
      const first = queue.get(p);
      if (first === undefined || position < first) queue.set(p, position);
    }
    const before = ready[k - 1], arr = arrival[k], rec = tripRec[k];
    const reached = new Set<number>();
    for (const [p, start] of queue) {
      const pd = patterns[p], list = pd.pattern.stops;
      let run = -1, board = -1;
      for (let i = start; i < list.length; i++) {
        const stop = list[i];
        if (run >= 0 && canAlight(pd.pattern, i)) {
          const r = pd.runs[run];
          const a = r.times[i] - r.shift;
          if (!r.skipped?.has(i) && a < bestArrival[stop] && a < bound) {
            bestArrival[stop] = arr[stop] = a;
            rec[stop] = recPattern.push(p) - 1;
            recRun.push(run); recBoard.push(board); recAlight.push(i);
            reached.add(stop);
          }
        }
        if (i === list.length - 1) break;
        const here = before[stop];
        if (here >= INF || !canBoard(pd.pattern, i)) continue;
        const current = run >= 0 ? pd.runs[run].times[i] - pd.runs[run].shift : INF;
        if (here > current) continue;
        const e = earliestRun(pd, i, here);
        if (e >= 0 && pd.runs[e].times[i] - pd.runs[e].shift < current) { run = e; board = i; }
      }
    }
    const next = ready[k], foot = footFrom[k];
    marked = new Set();
    let improved = false;
    for (const stop of reached) {
      const a = arr[stop];
      const walkEnd = q.target.get(stop);
      if (walkEnd !== undefined && a + walkEnd < bound) { bound = a + walkEnd; improved = true; found.push({ legs: k, stop }); }
    }
    if (improved) {
      // Only the best arrival of this round is kept: earlier finds of the same round are beaten by it.
      const last = found[found.length - 1];
      for (let i = found.length - 2; i >= 0 && found[i].legs === k; i--) found.splice(i, 1);
      found[found.length - 1] = last;
    }
    if (k === R) break;
    for (const stop of reached) {
      const a = arr[stop];
      const same = a + q.minTransfer;
      if (same < bestReady[stop] && same < bound) { next[stop] = bestReady[stop] = same; foot[stop] = -1; marked.add(stop); }
      if (q.radius <= 0) continue;
      for (const [near, meters] of nearStops(s, ctx.net, stop)) {
        if (meters > q.radius) continue;
        const t = a + Math.max(q.minTransfer, walkMinutes(meters));
        if (t < bestReady[near] && t < bound) { next[near] = bestReady[near] = t; foot[near] = stop; marked.add(near); }
      }
    }
  }

  return found.map(({ legs: k, stop }) => {
    const legs: Leg[] = [];
    // The legs keep the times of the timetable; the journey, its waits and its arrival have the real ones.
    const real: { depart: number; arrive: number; live: boolean }[] = [];
    const transfers: Transfer[] = [];
    let round = k, current = stop, walkStart = 0;
    while (round >= 1) {
      const id = tripRec[round][current];
      const pd = patterns[recPattern[id]], r = pd.runs[recRun[id]], board = recBoard[id], alight = recAlight[id];
      legs.unshift({ route: pd.route, pattern: pd.pattern, trip: r.trip, date: r.date, shift: r.shift, from: board, to: alight,
        depart: r.trip.times[board] - r.shift, arrive: r.trip.times[alight] - r.shift });
      real.unshift({ depart: r.times[board] - r.shift, arrive: r.times[alight] - r.shift, live: r.live });
      const boardStop = pd.pattern.stops[board];
      if (round === 1) { walkStart = q.origin.get(boardStop) ?? 0; break; }
      const from = footFrom[round - 1][boardStop];
      const previous = from === -1 ? boardStop : from;
      const meters = from === -1 ? 0 : Math.round(distanceMeters(s.lat[previous], s.lon[previous], s.lat[boardStop], s.lon[boardStop]));
      transfers.unshift({ walk: from === -1 ? 0 : walkMinutes(meters), meters, wait: 0 });
      current = previous;
      round--;
    }
    transfers.forEach((t, i) => { t.wait = Math.max(0, real[i + 1].depart - real[i].arrive - t.walk); });
    const walkEnd = q.target.get(legs[legs.length - 1].pattern.stops[legs[legs.length - 1].to]) ?? 0;
    return {
      legs, depart: real[0].depart - walkStart, arrive: real[real.length - 1].arrive + walkEnd, walkStart, walkEnd,
      transferWalk: transfers.reduce((sum, t) => sum + t.walk, 0), transfers,
      known: real.map(r => r.live ? { dep: { minutes: r.depart }, arr: { minutes: r.arrive } } : {}),
    };
  });
}

export interface PlanOptions {
  maxTransfers?: number;
  /** The live feeds: journeys are then made of the buses as they run, late, cancelled or not. */
  live?: LiveAnswers;
  /** how many lines are about to be loaded */ onProgress?: (lines: number) => void;
}

/**
 * Journeys leaving after `after` (minutes on `date`): the fastest ones over the next hours, with fewer changes,
 * less walking or more time at the changes when that costs little. Late at night, the first ones of the next day.
 */
export async function plan(origin: Place, destination: Place, date: string, after: number, options: PlanOptions = {}): Promise<Journey[]> {
  return worthShowing(await search(origin, destination, date, after, options)).sort((a, b) => a.depart - b.depart || a.arrive - b.arrive);
}

/** Every journey found, with what to expect of it. */
async function search(origin: Place, destination: Place, date: string, after: number, options: PlanOptions): Promise<Journey[]> {
  const [m, s] = await Promise.all([meta(), stops()]);
  const maxTransfers = options.maxTransfers ?? MAX_TRANSFERS;
  const results = new Map<string, Journey>();

  // Close enough to walk: walking is offered too, as the Android app does.
  const [oLat, oLon] = centreOf(s, origin), [dLat, dLon] = centreOf(s, destination);
  const straight = distanceMeters(oLat, oLon, dLat, dLon);
  if (straight <= 1500) {
    const minutes = walkMinutes(straight * 1.25);
    results.set(`walk:${after}`, { legs: [], depart: after, arrive: after + minutes, walkStart: minutes, walkEnd: 0, transferWalk: 0, transfers: [] });
  }

  const chosen = candidateRoutes(s, m.routes.length, origin, destination, maxTransfers);
  if (chosen.length) {
    options.onProgress?.(chosen.length);
    const timetables = await routesOf(chosen);
    const ctx = prepare(m, s, networkOf(s, m.routes.length), timetables, date, options.live && runTimes(m, s, timetables, options.live));
    const ends = (place: Place, limit?: number) => {
      const own = place.stops.filter(x => limit === undefined || x.walk <= limit);
      const list = own.length ? own : place.stops.filter(x => x.walk <= Math.min(...place.stops.map(y => y.walk)) + 1);
      const map = new Map<number, number>();
      for (const { stop, walk } of list) if (walk < (map.get(stop) ?? Infinity)) map.set(stop, walk);
      return map;
    };
    const legs = maxTransfers + 1;
    const standard: Search = { origin: ends(origin), target: ends(destination), minTransfer: MIN_TRANSFER, radius: TRANSFER_RADIUS, legs };
    const variants: [Search, number][] = [
      [standard, 10],
      // More time at each change: the surer journeys, for the choice to have some.
      [{ ...standard, minTransfer: 4 }, 4],
      [{ ...standard, minTransfer: 6 }, 4],
      [{ ...standard, minTransfer: 10 }, 4],
      // Less walking: stops right at both ends, changes at the same stop or across the street.
      [{ ...standard, origin: ends(origin, 3), target: ends(destination, 3), radius: 80 }, 4],
    ];
    const found = new Map<string, Found>();
    for (const [query, rounds] of variants) {
      let t = after, kept = 0, start = Infinity;
      // Late in the evening the earliest arrival is often a last bus followed by a night at a stop: those are
      // dropped, and the search moves on, departure after departure, to the first journeys of the morning.
      for (let i = 0; i < rounds * 4 && kept < rounds; i++) {
        const list = raptor(ctx, query, t);
        if (!list.length) break;
        const good = list.filter(sensible);
        for (const j of good) if (!found.has(journeyKey(j))) found.set(journeyKey(j), j);
        if (good.length) { kept++; start = Math.min(start, ...good.map(j => j.depart)); }
        const first = Math.min(...list.map(j => j.depart));
        // Over the four hours after the first journey worth taking (now, or tomorrow morning late at night).
        if (first > Math.max(after, Math.min(start, after + 1440)) + 240) break;
        t = Math.max(t, first) + 1;
      }
    }
    const onward = wayOn(ctx, standard);
    for (const [key, { known, ...j }] of found) {
      const { start, changes, off } = changeRisks(j, known, date);
      const [first] = j.legs;
      j.back = onward(first.pattern.stops[first.from], Math.ceil(j.depart + j.walkStart) + 1)?.arrive;
      j.transfers.forEach((t, i) => {
        const next = j.legs[i + 1];
        const way = onward(next.pattern.stops[next.from], changes[i].there);
        t.back = way?.arrive;
        t.backBy = way?.depart;
      });
      j.outlook = outlookOf(j, start, changes, off);
      results.set(key, j);
    }
  }
  return [...results.values()];
}

/** The way on of someone left at a stop at a given minute, their vehicle gone: by any line, from any stop around. */
function wayOn(ctx: Context, standard: Search) {
  const known = new Map<string, Journey | undefined>();
  return (stop: number, at: number): Journey | undefined => {
    const key = `${stop}|${at}`;
    if (!known.has(key)) {
      const origin = new Map([[stop, 0], ...nearStops(ctx.s, ctx.net, stop).map(([near, meters]): [number, number] => [near, walkMinutes(meters)])]);
      const list = raptor(ctx, { ...standard, origin }, at).filter(j => j.arrive - at <= MAX_DURATION);
      const cost = (j: Journey) => j.arrive + 3 * j.legs.length;
      known.set(key, list.length ? list.reduce((a, b) => cost(b) < cost(a) ? b : a) : undefined);
    }
    return known.get(key);
  };
}

/** What to expect of a journey, from the chance of missing its first vehicle and each of its changes (risk.ts); `backs`: the
 *  arrivals by the ways on, when the live times changed those of the search. */
export const outlookOf = (j: Journey, start: number, changes: { chance: number }[], off: number, backs = j.transfers.map(t => t.back)) =>
  outlook(j.arrive, off + j.walkEnd, changes.map(c => c.chance), backs, { chance: start, back: j.back });

/** No night spent at a stop, no journey longer than eight hours: those are not journeys anyone would take. */
const sensible = (j: Journey) => j.arrive - j.depart <= MAX_DURATION && j.transfers.every(t => t.wait <= MAX_WAIT);

/**
 * "Arriver à": journeys arriving by `by` (minutes on `date`), leaving as late as possible. Searched backwards in
 * steps (two, four, then eight hours before) until a few are found.
 */
export async function planArriving(origin: Place, destination: Place, date: string, by: number, options: PlanOptions = {}): Promise<Journey[]> {
  const found = new Map<string, Journey>();
  for (const back of [120, 240, 480]) {
    const after = Math.max(0, by - back);
    for (const j of await search(origin, destination, date, after, options)) {
      if (j.arrive > by) continue;
      // On foot, leave just in time rather than at the start of the search.
      const k = j.legs.length ? j : { ...j, depart: by - j.walkStart, arrive: by };
      found.set(journeyKey(k), k);
    }
    if (worthShowing([...found.values()]).filter(j => j.legs.length).length >= 3 || after === 0) break;
  }
  return worthShowing([...found.values()]).sort((a, b) => b.depart - a.depart || a.arrive - b.arrive);
}

// ---------- which journeys, and which one first ----------
// Chosen by replaying real days: 4,382 searches on ten days of May to December 2026, every journey found followed on the
// vehicles as they ran, a missed one leading to the next way on from that stop. Settings picked on five days, checked once
// on the five others (1,567 searches), against ranking by the time to change alone (haste, before):
//   earliest planned arrival    1.3 min sooner, 33 % missed a change (27 % before), one in twenty over 64 min late (67)
//   never above 25 % of risk    4.6 min later, 17 %, 49 min
//   the arrival 4 times in 5    0.2 min sooner, 25 %, 59 min
//   45 min x the risk           1.7 min sooner, 21 %, 61 min
//   mean arrival                2.9 min sooner, 26 %, 59 min
//   this one                    2.4 min sooner, 21 %, 56 min
// Around these values the results hardly move.
/** What to expect of a journey; without it (saved by an older version), that all goes as planned. */
const outlookFor = (j: Journey): Outlook => j.outlook ?? { miss: 0, ends: [[1, j.arrive]], mean: j.arrive, spread: 0 };
/** Each change is worth 5 minutes, each minute on foot half a minute. */
const effort = (j: Journey) => 5 * j.transfers.length + 0.5 * journeyWalk(j) + (j.legs.length ? 0 : 1);
/**
 * "Recommandé": when one really arrives, on average, ways on after a missed change included; more when that varies a lot,
 * or when a change is likely missed, a nuisance beyond the time it loses.
 * A minute on the way counts a little too: without it, leaving two hours earlier to wait longer at a change came first.
 */
export const score = (j: Journey) => {
  const o = outlookFor(j), arrive = o.mean + 0.5 * o.spread + 15 * o.miss;
  return arrive + 0.2 * (arrive - j.depart) + effort(j);
};
/** "Arriver à": the later one leaves, the better, unless it often ends after the time asked for. */
const scoreBy = (j: Journey, by: number) => {
  let late = 0, chance = 0;
  for (const [p, at] of outlookFor(j).ends) if (at > by) { late += p * (at - by); chance += p; }
  return 3 * late + 20 * chance - j.depart + effort(j);
};

/** More likely missed than made. */
const LIKELY_MISSED = 0.5;
/** Leaving this much sooner is no reason to take one journey for another. */
const SOONER = 10;
/**
 * The journeys worth a look: not those that another one, leaving no sooner (or hardly), beats by far, however sure, short or
 * easy they are in one respect; nor those with two changes more for nothing better; nor those more likely missed than made when a much surer one arrives about as soon.
 */
export function worthShowing(list: Journey[]): Journey[] {
  const o = new Map(list.map(j => [j, { ...outlookFor(j), score: score(j) }]));
  const instead = (a: Journey, b: Journey) => b !== a && b.depart >= a.depart - SOONER;
  // Compared with each other only: the best of them always stays.
  const front = dominantOnly(list);
  const kept = front.filter(a => !front.some(b => instead(a, b) &&
    o.get(b)!.score + (a.transfers.length >= b.transfers.length + 2 ? 0 : 20) <= o.get(a)!.score));
  const likely = kept.filter(a => !kept.some(b => instead(a, b) && o.get(a)!.miss >= LIKELY_MISSED && o.get(a)!.miss - o.get(b)!.miss >= 0.25 && o.get(b)!.mean <= o.get(a)!.mean + 15));
  return likely.length ? likely : kept;
}

/** The same first vehicle, taken at the same stop: the choice between the two is made on the way, at the change. */
const sameStart = (a: Journey, b: Journey) => a.legs.length > 0 && b.legs.length > 0 && a.legs[0].trip === b.legs[0].trip && a.legs[0].date === b.legs[0].date && a.legs[0].from === b.legs[0].from;

/**
 * Drops a journey when another one leaves no earlier, arrives no later on average, changes and walks no more, and is as
 * sure; or starts with the same vehicle and usually works: the later one is only its way on after a missed change.
 */
export function dominantOnly(list: Journey[]): Journey[] {
  const of = new Map(list.map(j => { const o = outlookFor(j); return [j, [-j.depart, o.mean, j.legs.length, journeyWalk(j), o.miss]]; }));
  const better = (b: number[], a: number[]) => b.every((x, i) => x <= a[i] + 1e-9) && b.some((x, i) => x < a[i] - 1e-9);
  const later = (b: number[], a: number[]) => b[4] < LIKELY_MISSED && better(b.slice(0, 4), a.slice(0, 4));
  return list.filter(a => !list.some(b => b !== a && (better(of.get(b)!, of.get(a)!) || (sameStart(a, b) && later(of.get(b)!, of.get(a)!)))));
}

export type Sort = "best" | "arrival" | "transfers" | "walk" | "margin";
/** `by`: the time to arrive by, for "Arriver à" (the latest departure then takes the place of the earliest arrival). */
export function sortJourneys(list: Journey[], sort: Sort, by?: number): Journey[] {
  const orders: Record<Sort, (a: Journey, b: Journey) => number> = {
    best: by !== undefined ? (a, b) => scoreBy(a, by) - scoreBy(b, by) || a.arrive - b.arrive : (a, b) => score(a) - score(b) || b.depart - a.depart,
    arrival: by !== undefined ? (a, b) => b.depart - a.depart || a.legs.length - b.legs.length
      : (a, b) => a.arrive - b.arrive || a.legs.length - b.legs.length || b.depart - a.depart,
    transfers: (a, b) => a.transfers.length - b.transfers.length || a.arrive - b.arrive,
    walk: (a, b) => journeyWalk(a) - journeyWalk(b) || a.arrive - b.arrive,
    margin: (a, b) => {
      const ma = Math.min(journeyMargin(a), 60), mb = Math.min(journeyMargin(b), 60);
      return mb - ma || a.arrive - b.arrive;
    },
  };
  return [...list].sort(orders[sort]);
}

// ---------- places ----------
/** Every stop of a place, plus the stops a short walk away from it. */
export async function placeFromPlace(place: number): Promise<Place> {
  const s = await stops();
  const own = new Set(s.placeStops[place]);
  const [lat, lon] = placeCentre(s, place);
  const around = await placeFromPoint(s.placeName[place], lat, lon, 250);
  return {
    label: s.placeName[place], lat, lon, ref: { kind: "stop", stopId: s.id[s.placeStops[place][0]] },
    stops: [...[...own].map(stop => ({ stop, walk: 0 })), ...around.stops.filter(x => !own.has(x.stop))],
  };
}

/** Stops around a point, with the walking time to each. */
export async function placeFromPoint(label: string, lat: number, lon: number, radius = 700): Promise<Place> {
  const s = await stops();
  const list: { stop: number; walk: number }[] = [];
  for (let i = 0; i < s.id.length; i++) {
    if (Math.abs(s.lat[i] - lat) > radius / 111_000) continue;
    const meters = distanceMeters(lat, lon, s.lat[i], s.lon[i]);
    if (meters <= radius) list.push({ stop: i, walk: walkMinutes(meters) });
  }
  // Nothing within reach (countryside): the closest stops up to 2 km, so the search still has somewhere to start.
  if (!list.length && radius < 2000) return { ...(await placeFromPoint(label, lat, lon, 2000)), ref: { kind: "point", lat, lon } };
  return { label, lat, lon, ref: { kind: "point", lat, lon }, stops: list };
}

/** A remembered place back as a Place (undefined when its stop is gone from the timetable). */
export async function placeFromRef(label: string, ref: PlaceRef): Promise<Place | undefined> {
  if (ref.kind === "point") return placeFromPoint(label, ref.lat, ref.lon);
  const s = await stops();
  const stop = s.id.indexOf(ref.stopId);
  if (stop < 0) return undefined;
  const place = await placeFromPlace(s.place[stop]);
  return { ...place, label };
}

// ---------- a journey kept across reloads (follow-up) ----------
export interface SavedJourney {
  v: string; depart: number; arrive: number; walkStart: number; walkEnd: number; transfers: Transfer[]; back?: number; outlook?: Outlook;
  legs: { r: number; p: number; t: string; d: string; s: number; f: number; to: number }[];
}
export const saveJourney = (j: Journey, v: string): SavedJourney => ({
  v, depart: j.depart, arrive: j.arrive, walkStart: j.walkStart, walkEnd: j.walkEnd, transfers: j.transfers, back: j.back, outlook: j.outlook,
  legs: j.legs.map(l => ({ r: l.route.index, p: l.pattern.index, t: l.trip.id, d: l.date, s: l.shift, f: l.from, to: l.to })),
});
export async function loadJourney(saved: SavedJourney): Promise<Journey | undefined> {
  const m = await meta();
  const legs: Leg[] = [];
  for (const l of saved.legs) {
    const timetable = await routeFile(l.r).catch(() => undefined);
    const pattern = timetable?.patterns[l.p];
    const trip = pattern?.trips.find(t => t.id === l.t);
    if (!pattern || !trip || !m.routes[l.r]) return undefined;
    legs.push({ route: m.routes[l.r], pattern, trip, date: l.d, shift: l.s, from: l.f, to: l.to,
      depart: trip.times[l.f] - l.s, arrive: trip.times[l.to] - l.s });
  }
  return { legs, depart: saved.depart, arrive: saved.arrive, walkStart: saved.walkStart, walkEnd: saved.walkEnd,
    transfers: saved.transfers, back: saved.back, outlook: saved.outlook, transferWalk: saved.transfers.reduce((sum, t) => sum + t.walk, 0) };
}
