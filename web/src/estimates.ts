// Vehicles without GPS, placed from the timetable ("position estimée", the icon with a clock), as in the Android
// app (TecScheduledVehicle.kt): between the two stops they run between, by time, but in a straight line (the site has
// no line shapes).
import { allStill } from "./calm.ts";
import { compactRoute, distanceMeters, fullTripId, routeHere, runs, type CompactTrip, type Meta, type Stops } from "./data.ts";
import type { Vehicle } from "./gtfsrt.ts";
import type { RealTimes } from "./ontime.ts";
import { addDays, compactDate } from "./time.ts";

/** Distance under which a GPS position whose trip is not in the timetable is taken for the same vehicle. */
const DUPLICATE_METERS = 500;

/** A trip of the day looked at. `start` and `end` are minutes on that day, even for a trip of the day before that
 *  runs past midnight; `date` is its own service day. */
interface DayTrip { route: number; pattern: number; stops: Int32Array; trip: CompactTrip; date: string; start: number; end: number }

/** The trips of one day, line by line: picked once out of the whole timetable, then followed at little cost. */
export class DayTrips {
  readonly date: string;
  private readonly m: Meta;
  private readonly lines = new Map<number, DayTrip[]>();
  private readonly byId = new Map<number, Map<string, DayTrip[]>>();
  constructor(m: Meta, date: string) { this.m = m; this.date = date; }

  /** How many lines have been read. */
  get size() { return this.lines.size; }

  /** Reads these lines, those whose timetable is here, a few milliseconds at a time: the page stays fluid. Stops
   *  when `over`: the drawing that took over reads the rest. */
  async add(routes: Iterable<number>, over?: AbortSignal) {
    let since = performance.now();
    for (const route of routes) {
      if (this.lines.has(route) || !routeHere(route)) continue;
      this.lines.set(route, this.read(route));
      if (performance.now() - since > 10) { await new Promise(resolve => setTimeout(resolve)); await allStill(over); if (over?.aborted) return; since = performance.now(); }
    }
  }

  /** How many trips this line runs that day (0 until it is read): how much of a main line it is. */
  trips(route: number): number {
    return this.lines.get(route)?.reduce((n, t) => n + Number(t.date === this.date), 0) ?? 0;
  }

  /** The stops and times of a trip by its full id, on its own service day (YYYYMMDD; any day when the feed gives none). */
  find(route: number, tripId: string, day: string): { stops: Int32Array; times: number[]; date: string } | undefined {
    let byId = this.byId.get(route);
    if (!byId) {
      const list = this.lines.get(route);
      if (!list) return undefined;
      this.byId.set(route, byId = new Map());
      for (const t of list) { const id = fullTripId(this.m, this.m.routes[route], t.trip); byId.set(id, [...byId.get(id) ?? [], t]); }
    }
    const t = byId.get(tripId)?.find(t => !day || compactDate(t.date) === day);
    if (!t) return undefined;
    const times = [t.trip.start];
    for (const gap of t.trip.gaps) times.push(times[times.length - 1] + gap);
    return { stops: t.stops, times, date: t.date };
  }

  private read(route: number): DayTrip[] {
    const out: DayTrip[] = [], days = [[this.date, 0], [addDays(this.date, -1), 1440]] as const;
    const running = new Map<number, boolean[]>();
    compactRoute(route).forEach(({ stops, trips }, pattern) => {
      for (const trip of trips) {
        let on = running.get(trip.service);
        if (!on) running.set(trip.service, on = days.map(([date]) => runs(this.m, trip.service, date)));
        if (!on[0] && !on[1]) continue;
        const end = trip.gaps.reduce((a, b) => a + b, trip.start);
        days.forEach(([date, shift], i) => {
          if (on[i] && end > shift) out.push({ route, pattern, stops, trip, date, start: trip.start - shift, end: end - shift });
        });
      }
    });
    return out;
  }

  /** Where the vehicles of these lines (all those read by default) should be, `seconds` after the start of the day:
   *  by the timetable, or by the times `real` gives for a trip whose delay is known. */
  at(s: Pick<Stops, "lat" | "lon">, seconds: number, routes: Iterable<number> = this.lines.keys(), real?: RealTimesOf): Estimate[] {
    const out: Estimate[] = [], now = seconds / 60;
    for (const route of routes) {
      for (const t of this.lines.get(route) ?? []) {
        // A trip can still be on its way long after its time, when it is late.
        if (now < t.start - (real ? EARLY : 0) || now >= t.end + (real ? LATE : 0)) continue;
        const tripId = fullTripId(this.m, this.m.routes[route], t.trip), known = real?.(tripId, t.date, t.stops, t.trip);
        if (known === "cancelled") continue;
        if (known) {
          const shift = t.trip.start - t.start, times = known.times, place = now + shift;
          if (place < times[0] || place >= times[times.length - 1]) continue;
          let i = 0;
          while (i < times.length - 2 && times[i + 1] <= place) i++;
          const f = times[i + 1] > times[i] ? Math.min(1, (place - times[i]) / (times[i + 1] - times[i])) : 0, a = t.stops[i], b = t.stops[i + 1];
          const due = t.trip.gaps.slice(0, i + 1).reduce((x, y) => x + y, t.trip.start);
          out.push({ route, pattern: t.pattern, trip: t.trip.id, position: i, date: t.date, tripId, routeId: this.m.routes[route].id, delay: (times[i + 1] - due) * 60,
            lat: s.lat[a] + f * (s.lat[b] - s.lat[a]), lon: s.lon[a] + f * (s.lon[b] - s.lon[a]) });
          continue;
        }
        if (now < t.start || now >= t.end) continue;
        const { gaps } = t.trip;
        let i = 0, from = t.start;
        while (i < gaps.length - 1 && from + gaps[i] <= now) from += gaps[i++];
        const f = gaps[i] > 0 ? (now - from) / gaps[i] : 0;
        const a = t.stops[i], b = t.stops[i + 1], r = this.m.routes[route];
        out.push({
          route, pattern: t.pattern, trip: t.trip.id, position: i, date: t.date, tripId, routeId: r.id,
          lat: s.lat[a] + f * (s.lat[b] - s.lat[a]), lon: s.lon[a] + f * (s.lon[b] - s.lon[a]),
        });
      }
    }
    return out;
  }
}

/** How many minutes before and after its time a trip is looked for when its delay is known. */
const EARLY = 10, LATE = 120;
export type RealTimesOf = (tripId: string, date: string, stops: ArrayLike<number>, trip: CompactTrip) => RealTimes | "cancelled" | undefined;

/** What withoutLive() looks at: full GTFS ids, service day as YYYY-MM-DD. */
interface Placed { tripId: string; routeId: string; date: string; lat: number; lon: number }
export interface Estimate extends Placed { route: number; pattern: number; trip: string; position: number; /** seconds late, when that is known: placed from it */ delay?: number }

/**
 * Drops the estimates that a GPS position already shows. A position with a known trip only replaces that trip; one
 * without a trip hides its whole line. One whose trip is missing from the timetable (feed and timetable out of
 * step) hides the estimates of its line close to it.
 */
export function withoutLive<T extends Placed>(estimates: T[], live: Vehicle[]): T[] {
  const key = (tripId: string, day: string) => `${tripId}|${day}`;
  const scheduled = new Set(estimates.flatMap(e => [key(e.tripId, compactDate(e.date)), key(e.tripId, "")]));
  const trips = new Set<string>(), wholeRoutes = new Set<string>();
  const unmatched = new Map<string, Vehicle[]>();
  for (const v of live) {
    const { tripId, startDate, routeId } = v.trip;
    if (!tripId) { wholeRoutes.add(routeId); continue; }
    const k = key(tripId, startDate);
    trips.add(k);
    if (!scheduled.has(k)) unmatched.set(routeId, [...(unmatched.get(routeId) ?? []), v]);
  }
  return estimates.filter(e => !trips.has(key(e.tripId, compactDate(e.date))) && !trips.has(key(e.tripId, "")) &&
    !wholeRoutes.has(e.routeId) &&
    !unmatched.get(e.routeId)?.some(v => distanceMeters(e.lat, e.lon, v.lat, v.lon) <= DUPLICATE_METERS));
}
