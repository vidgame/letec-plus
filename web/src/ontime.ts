// When the trips really run, for the journey planner: the live delays of every network, and the GPS of the TEC's buses
// that have no forecast, put on the timetable of the lines of one search. Runs in the planner's worker.
import { fullStopId, fullTripId, type Meta, type RouteTimetable, type Stops, type Trip } from "./data.ts";
import { gpsLive } from "./gps.ts";
import type { TripUpdate, Vehicle } from "./gtfsrt.ts";
import { lijnUpdates, stibUpdates, type LijnTrips, type StibWaiting } from "./live.ts";
import { liveTimes, updateKey, type Live } from "./realtime.ts";
import { compactDate } from "./time.ts";

/** What the live feeds said last, as they came: the page hands it to the worker. */
export interface LiveAnswers { tec: TripUpdate[]; buses: Vehicle[]; stib?: StibWaiting; lijn?: LijnTrips }

/** A trip as it runs today: its times (whole minutes on its service day), and the stops it leaves out. */
export interface RealTimes { times: Int32Array; skipped?: Set<number> }
/** "cancelled", or undefined when nothing is known but the timetable. */
export type RunTimes = (route: number, stops: ArrayLike<number>, trip: Trip, date: string) => RealTimes | "cancelled" | undefined;

/**
 * Every stop of a trip with a time: the live ones where there are some, and after the last of them the timetable
 * plus the delay it had there. Before the first one, the timetable: the bus may have gone.
 */
export function realTimes(scheduled: ArrayLike<number>, live: (Live | undefined)[]): RealTimes | "cancelled" | undefined {
  if (live.some(x => x?.cancelled)) return "cancelled";
  if (!live.some(Boolean)) return undefined;
  const times = new Int32Array(scheduled.length), skipped = new Set<number>();
  let late = 0;
  for (let i = 0; i < times.length; i++) {
    const x = live[i];
    if (x?.skipped) skipped.add(i);
    else if (x) late = x.minutes - scheduled[i];
    times[i] = Math.max(i ? times[i - 1] : -Infinity, Math.round(scheduled[i] + late));
  }
  return { times, ...(skipped.size ? { skipped } : {}) };
}

export function runTimes(m: Meta, s: Stops, timetables: RouteTimetable[], a: LiveAnswers, now = Date.now()): RunTimes {
  const updates = new Map<string, TripUpdate>();
  for (const u of [...a.tec, ...a.stib ? stibUpdates(m, s, timetables, a.stib) : [], ...a.lijn ? lijnUpdates(m, a.lijn) : []]) updates.set(`${u.trip.tripId}|${u.trip.startDate}`, u);
  const buses = new Map(a.buses.filter(v => v.trip.tripId && !v.estimated).map(v => [v.trip.tripId, v]));
  return (route, stops, trip, date) => {
    const id = fullTripId(m, m.routes[route], trip), update = updates.get(updateKey(id, date));
    if (update) return realTimes(trip.times, liveTimes(update, Array.from(stops, i => fullStopId(m, s, i)), trip.times, date, now));
    const bus = buses.get(id);
    return bus && (!bus.trip.startDate || bus.trip.startDate === compactDate(date)) ? realTimes(trip.times, gpsLive(s, stops, trip.times, date, bus, now)) : undefined;
  };
}
