// Journey planner for the alpha: direct trips and trips with one change, computed in the browser from the route files
// that serve the origin and the destination. It needs no server and no full network graph.
import { distanceMeters, meta, placeCentre, routesOf, runs, stops, type Meta, type Pattern, type Route, type Stops, type Trip } from "./data.ts";
import { addDays } from "./time.ts";

export interface Place { label: string; stops: { stop: number; walk: number }[] }

export interface Leg {
  route: Route; pattern: Pattern; trip: Trip; date: string;
  from: number; to: number; // positions in the pattern
  depart: number; arrive: number; // minutes on the query date
}
export interface Journey { legs: Leg[]; depart: number; arrive: number; walkStart: number; walkEnd: number; transferWalk: number }

const WALK_METERS_PER_MINUTE = 75;
const TRANSFER_RADIUS = 300;
const MIN_TRANSFER = 2;

/** Earliest trip of `pattern` leaving `position` at or after `after` (minutes on `date`), today's or yesterday's. */
function earliest(m: Meta, pattern: Pattern, position: number, date: string, after: number): { trip: Trip; date: string; depart: number } | undefined {
  let best: { trip: Trip; date: string; depart: number } | undefined;
  for (const [day, shift] of [[date, 0], [addDays(date, -1), 1440]] as const) {
    for (const trip of pattern.trips) {
      const depart = trip.times[position] - shift;
      if (depart < after || (best && depart >= best.depart) || !runs(m, trip.service, day)) continue;
      best = { trip, date: day, depart };
    }
  }
  return best;
}

function leg(route: Route, pattern: Pattern, found: { trip: Trip; date: string; depart: number }, from: number, to: number, shiftOf: (d: string) => number): Leg {
  const shift = shiftOf(found.date);
  return { route, pattern, trip: found.trip, date: found.date, from, to, depart: found.depart, arrive: found.trip.times[to] - shift };
}

/** Best journeys leaving after `after`, at most one change, Pareto-optimal on (arrival, changes). */
export async function plan(origin: Place, destination: Place, date: string, after: number, count = 4): Promise<Journey[]> {
  const [m, s] = await Promise.all([meta(), stops()]);
  const walkFrom = new Map(origin.stops.map(o => [o.stop, o.walk]));
  const walkTo = new Map(destination.stops.map(d => [d.stop, d.walk]));
  const [fromRoutes, toRoutes] = await Promise.all([
    routesOf(origin.stops.flatMap(o => s.routes[o.stop] ?? [])),
    routesOf(destination.stops.flatMap(d => s.routes[d.stop] ?? [])),
  ]);
  const shiftOf = (d: string) => (d === date ? 0 : 1440);

  // Destination side: for every stop where a passenger can board a pattern that later reaches the destination.
  const boardings = new Map<number, { pattern: Pattern; board: number; alight: number }[]>();
  for (const { patterns } of toRoutes) for (const pattern of patterns) {
    let alight = -1;
    for (let j = pattern.stops.length - 1; j > 0; j--) if (walkTo.has(pattern.stops[j])) { alight = j; break; }
    if (alight < 0) continue;
    for (let l = 0; l < alight; l++) {
      const stop = pattern.stops[l];
      const list = boardings.get(stop);
      const entry = { pattern, board: l, alight };
      list ? list.push(entry) : boardings.set(stop, [entry]);
    }
  }
  const boardingStops = [...boardings.keys()];
  const nearCache = new Map<number, [number, number][]>();

  const results: Journey[] = [];
  let departAfter = after;
  for (let round = 0; round < count * 3 && results.length < count; round++) {
    const best = search(m, s, fromRoutes.flatMap(r => r.patterns), walkFrom, walkTo, boardings, boardingStops, date, departAfter, shiftOf);
    if (!best.length) break;
    for (const j of best) {
      const key = j.legs.map(l => `${l.trip.id}:${l.from}:${l.to}`).join("/");
      if (!results.some(r => r.legs.map(l => `${l.trip.id}:${l.from}:${l.to}`).join("/") === key)) results.push(j);
    }
    departAfter = Math.min(...best.map(j => j.depart)) + 1;
  }
  return results.sort((a, b) => a.arrive - b.arrive || a.legs.length - b.legs.length).slice(0, count + 2)
    .sort((a, b) => a.depart - b.depart);

  function search(m: Meta, s: Stops, patterns: Pattern[], walkFrom: Map<number, number>, walkTo: Map<number, number>,
                  boardings: Map<number, { pattern: Pattern; board: number; alight: number }[]>, boardingStops: number[],
                  date: string, after: number, shiftOf: (d: string) => number): Journey[] {
    let direct: Journey | undefined, change: Journey | undefined;
    const near = (stop: number) => {
      let found = nearCache.get(stop);
      if (!found) {
        found = [];
        for (const other of boardingStops) {
          if (Math.abs(s.lat[other] - s.lat[stop]) > 0.005) continue;
          const meters = distanceMeters(s.lat[stop], s.lon[stop], s.lat[other], s.lon[other]);
          if (meters <= TRANSFER_RADIUS) found.push([other, Math.max(MIN_TRANSFER, Math.ceil(meters / WALK_METERS_PER_MINUTE))]);
        }
        nearCache.set(stop, found);
      }
      return found;
    };
    const better = (j: Journey, current?: Journey) => !current || j.arrive < current.arrive || (j.arrive === current.arrive && j.depart > current.depart);
    for (const pattern of patterns) {
      const route = m.routes[pattern.route];
      for (let i = 0; i < pattern.stops.length - 1; i++) {
        const walkStart = walkFrom.get(pattern.stops[i]);
        if (walkStart === undefined) continue;
        const first = earliest(m, pattern, i, date, after + walkStart);
        if (!first) continue;
        for (let k = i + 1; k < pattern.stops.length; k++) {
          const stop = pattern.stops[k];
          const arriveK = first.trip.times[k] - shiftOf(first.date);
          const walkEnd = walkTo.get(stop);
          if (walkEnd !== undefined) {
            const j: Journey = { legs: [leg(route, pattern, first, i, k, shiftOf)], depart: first.depart - walkStart,
              arrive: arriveK + walkEnd, walkStart, walkEnd, transferWalk: 0 };
            if (better(j, direct)) direct = j;
          }
          // One change: board a destination-side pattern near this stop.
          for (const [other, walk] of near(stop)) {
            for (const b of boardings.get(other)!) {
              if (b.pattern === pattern) continue;
              const second = earliest(m, b.pattern, b.board, date, arriveK + walk);
              if (!second) continue;
              const walkEnd2 = walkTo.get(b.pattern.stops[b.alight])!;
              const j: Journey = {
                legs: [leg(route, pattern, first, i, k, shiftOf), leg(m.routes[b.pattern.route], b.pattern, second, b.board, b.alight, shiftOf)],
                depart: first.depart - walkStart, arrive: second.trip.times[b.alight] - shiftOf(second.date) + walkEnd2,
                walkStart, walkEnd: walkEnd2, transferWalk: walk,
              };
              if (better(j, change)) change = j;
            }
          }
        }
      }
    }
    const out: Journey[] = [];
    if (direct) out.push(direct);
    if (change && (!direct || change.arrive < direct.arrive)) out.push(change);
    return out;
  }
}

/** Every stop of a place, plus the stops a short walk away from it. */
export async function placeFromPlace(place: number): Promise<Place> {
  const s = await stops();
  const own = new Set(s.placeStops[place]);
  const [lat, lon] = placeCentre(s, place);
  const around = await placeFromPoint(s.placeName[place], lat, lon, 250);
  return {
    label: s.placeName[place],
    stops: [...[...own].map(stop => ({ stop, walk: 0 })), ...around.stops.filter(x => !own.has(x.stop))],
  };
}

/** Stops around a point, with the walking time to each. */
export async function placeFromPoint(label: string, lat: number, lon: number, radius = 700): Promise<Place> {
  const s = await stops();
  const list: { stop: number; walk: number }[] = [];
  for (let i = 0; i < s.id.length; i++) {
    if (Math.abs(s.lat[i] - lat) > 0.01) continue;
    const meters = distanceMeters(lat, lon, s.lat[i], s.lon[i]);
    if (meters <= radius) list.push({ stop: i, walk: Math.ceil(meters / WALK_METERS_PER_MINUTE) });
  }
  return { label, stops: list };
}
