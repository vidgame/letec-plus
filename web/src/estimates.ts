// Vehicles without GPS, placed from the timetable ("position estimée", the icon with a clock), as in the Android
// app (TecScheduledVehicle.kt): between the two stops they run between, by time, but in a straight line (the site has
// no line shapes).
import { compactRoute, distanceMeters, fullTripId, routeHere, runs, type CompactTrip, type Meta, type Stops } from "./data.ts";
import type { Vehicle } from "./gtfsrt.ts";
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
  constructor(m: Meta, date: string) { this.m = m; this.date = date; }

  /** How many lines have been read. */
  get size() { return this.lines.size; }

  /** Reads these lines, those whose timetable is here, a few milliseconds at a time: the page stays fluid. */
  async add(routes: Iterable<number>) {
    let since = performance.now();
    for (const route of routes) {
      if (this.lines.has(route) || !routeHere(route)) continue;
      this.lines.set(route, this.read(route));
      if (performance.now() - since > 10) { await new Promise(resolve => setTimeout(resolve)); since = performance.now(); }
    }
  }

  /** How many trips this line runs that day (0 until it is read): how much of a main line it is. */
  trips(route: number): number {
    return this.lines.get(route)?.reduce((n, t) => n + Number(t.date === this.date), 0) ?? 0;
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

  /** Where the vehicles of these lines (all those read by default) should be, `seconds` after the start of the day. */
  at(s: Pick<Stops, "lat" | "lon">, seconds: number, routes: Iterable<number> = this.lines.keys()): Estimate[] {
    const out: Estimate[] = [], now = seconds / 60;
    for (const route of routes) {
      for (const t of this.lines.get(route) ?? []) {
        if (now < t.start || now >= t.end) continue;
        const { gaps } = t.trip;
        let i = 0, from = t.start;
        while (i < gaps.length - 1 && from + gaps[i] <= now) from += gaps[i++];
        const f = gaps[i] > 0 ? (now - from) / gaps[i] : 0;
        const a = t.stops[i], b = t.stops[i + 1], r = this.m.routes[route];
        out.push({
          route, pattern: t.pattern, trip: t.trip.id, position: i, date: t.date, tripId: fullTripId(this.m, r, t.trip), routeId: r.id,
          lat: s.lat[a] + f * (s.lat[b] - s.lat[a]), lon: s.lon[a] + f * (s.lon[b] - s.lon[a]),
        });
      }
    }
    return out;
  }
}

/** What withoutLive() looks at: full GTFS ids, service day as YYYY-MM-DD. */
interface Placed { tripId: string; routeId: string; date: string; lat: number; lon: number }
export interface Estimate extends Placed { route: number; pattern: number; trip: string; position: number }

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
