// "Estim. GPS": a bus's delay worked out from its GPS position, for trips the TEC publishes no forecast for.
import { distanceMeters, type Stops } from "./data.ts";
import type { Vehicle } from "./gtfsrt.ts";
import type { Live } from "./realtime.ts";
import { epochOf } from "./time.ts";

/** "Estim. GPS", as in the Android app: without a TEC forecast, where the bus is now against its timetable gives
 * its delay, carried over to the stops still ahead. Times are minutes on `date`, the trip's service day. */
export function gpsLive(s: Pick<Stops, "lat" | "lon">, stops: ArrayLike<number>, times: ArrayLike<number>, date: string, v: Vehicle | undefined, now = Date.now()): (Live | undefined)[] {
  const out: (Live | undefined)[] = new Array(stops.length).fill(undefined);
  if (!v || (v.timestamp && now / 1000 - v.timestamp > 300)) return out;
  // The closest part of the route, between two stops, in a flat frame (a few km: good enough).
  const kx = Math.cos(v.lat * Math.PI / 180);
  let best = Infinity, at = -1, frac = 0;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    const ax = s.lon[a] * kx, ay = s.lat[a], dx = s.lon[b] * kx - ax, dy = s.lat[b] - ay, len = dx * dx + dy * dy;
    const f = len ? Math.max(0, Math.min(1, ((v.lon * kx - ax) * dx + (v.lat - ay) * dy) / len)) : 0;
    const d = distanceMeters(v.lat, v.lon, ay + f * dy, (ax + f * dx) / kx);
    if (d < best) { best = d; at = i; frac = f; }
  }
  if (at < 0 || best > 400) return out;
  const due = times[at] + frac * (times[at + 1] - times[at]);
  const delay = Math.round((now - epochOf(date, 0)) / 60000 - due);
  // A bus waiting at the start long before its time, or hours late, is not running this trip yet.
  if (delay < -10 || delay > 90) return out;
  const late = Math.max(delay, -2);
  for (let i = at + 1; i < stops.length; i++) out[i] = { minutes: times[i] + late, delay: late * 60, cancelled: false, skipped: false, gps: true };
  return out;
}

