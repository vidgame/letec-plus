// Vehicles without GPS, placed from the timetable ("position estimée", the icon with a clock), as in the Android
// app (TecScheduledVehicle.kt): around the map centre, or on the line or journey being looked at.
import { distanceMeters, type Stops } from "./data.ts";
import type { Vehicle } from "./gtfsrt.ts";
import { compactDate } from "./time.ts";

/** Distance under which a GPS position whose trip is not in the timetable is taken for the same vehicle. */
const DUPLICATE_METERS = 500;

export interface Bounds { south: number; west: number; north: number; east: number }

/** The bounds, widened by `share` of their size on each side. */
export function widen(b: Bounds, share: number): Bounds {
  const y = (b.north - b.south) * share, x = (b.east - b.west) * share;
  return { south: b.south - y, west: b.west - x, north: b.north + y, east: b.east + x };
}

export const inside = (b: Bounds, lat: number, lon: number) => lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east;

/** Indexes of the lines with a stop in these bounds. */
export function routesInside(s: Pick<Stops, "lat" | "lon" | "routes">, b: Bounds): number[] {
  const out = new Set<number>();
  for (let i = 0; i < s.lat.length; i++) {
    if (inside(b, s.lat[i], s.lon[i])) for (const r of s.routes[i]) out.add(r);
  }
  return [...out];
}

/** A timetable position: full GTFS ids, service day as YYYY-MM-DD. */
export interface Estimate { tripId: string; routeId: string; date: string; lat: number; lon: number }

/**
 * Drops the estimates that a GPS position already shows. A position with a known trip only replaces that trip; one
 * without a trip hides its whole line. One whose trip is missing from the timetable (feed and timetable out of
 * step) hides the estimates of its line close to it.
 */
export function withoutLive<T extends Estimate>(estimates: T[], live: Vehicle[]): T[] {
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
