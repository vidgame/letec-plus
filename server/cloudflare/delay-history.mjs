// Delay history: keeps the last value TEC published for each stop of each trip, then stores one row per trip once
// the trip has left the feed. Rows hold raw values (delay and time); the publisher resolves them against the static
// GTFS, because only it knows the planned times (see docs/prevision-retards.md).
//
// What the TEC feed does (checked on real snapshots, December 2026, with inspect-trip-updates.mjs):
// - `time` is the predicted time, to the second; `delay` is the same prediction rounded to the minute.
// - Passed stops stay in the feed and no longer change; a trip stays about an hour after its last stop.
//   A snapshot every few minutes therefore sees the final value of every stop.
// - stop_sequence, route_id and direction_id are always given. Cancelled trips have no stops, and some of them
//   appear two or three times in the same snapshot.
//
// Cost: one SQL row written per trip and per day, plus one counter update per new trip and the daily purge.
// Trips in progress stay in memory and are saved (save/restore) after each snapshot, because Cloudflare restarts the
// Durable Object every few minutes. If a save is lost, the next snapshots start the trips again and the row is merged
// with what was already stored.

import { StopRelationship, TripRelationship } from "./gtfs-rt.mjs";

// A trip missing from the snapshots of this many seconds has ended (or was dropped by TEC). Measured against the
// latest snapshot, not the clock: an upstream outage must not write every trip in progress.
export const TRIP_GONE_SECONDS = 15 * 60;
// A stop is frozen once its predicted passage is this far behind the snapshot time.
export const STOP_PASSED_SECONDS = 2 * 60;
// Guard against a runaway feed: past this, the oldest trips are written early.
const MAX_TRIPS_IN_MEMORY = 20_000;
// The free plan stops writing at 1 GB per Durable Object. A trip takes about 3 KB (measured on a week of December
// 2026: 121,000 trips, 363 MB), so 14 days are about 0.8 GB. The weekly export keeps the longer history.
export const MAX_HISTORY_DAYS = 14;
const SERVICE_DATE = /^\d{8}$/;
// The row value comparison lets SQLite seek in the primary key; an OR on the two columns does not (see the test).
export const PAGE_SQL = `SELECT * FROM delay_trips WHERE (service_date, trip_id) > (?, ?)
  ORDER BY service_date, trip_id LIMIT ?`;

export class DelayCollector {
  constructor(sql) {
    this.sql = sql;
    this.trips = new Map();
    this.written = 0;
    this.lastSnapshot = null;
    sql.exec(`CREATE TABLE IF NOT EXISTS delay_trips (
      service_date TEXT NOT NULL, trip_id TEXT NOT NULL, route_id TEXT NOT NULL, direction_id INTEGER,
      start_time TEXT NOT NULL, cancelled INTEGER NOT NULL, trip_delay INTEGER, stops TEXT NOT NULL,
      first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
      PRIMARY KEY (service_date, trip_id)
    ) WITHOUT ROWID`);
    // Per-day counters, so that the status never scans delay_trips (rows read are billed).
    sql.exec(`CREATE TABLE IF NOT EXISTS delay_days (
      service_date TEXT PRIMARY KEY, trips INTEGER NOT NULL, cancelled INTEGER NOT NULL, stops INTEGER NOT NULL
    ) WITHOUT ROWID`);
    // Rows stored before the counters existed: counted once.
    if (!sql.exec("SELECT 1 FROM delay_days LIMIT 1").toArray().length) {
      sql.exec(`INSERT INTO delay_days SELECT service_date, COUNT(*), SUM(cancelled), SUM(json_array_length(stops))
        FROM delay_trips GROUP BY service_date`);
    }
  }

  /** Merges one decoded snapshot (see gtfs-rt.mjs). Snapshots not newer than the previous one are ignored. */
  ingest(feed) {
    const now = feed.timestamp;
    if (!now || !feed.fullDataset || (this.lastSnapshot && now <= this.lastSnapshot)) return false;
    this.lastSnapshot = now;
    const seen = new Set();
    for (const update of feed.tripUpdates) {
      const { tripId, startDate } = update.trip;
      if (!tripId || !SERVICE_DATE.test(startDate)) continue;
      const key = `${startDate}|${tripId}`;
      let trip = this.trips.get(key);
      if (!trip) {
        trip = {
          serviceDate: startDate, tripId, routeId: update.trip.routeId, directionId: update.trip.directionId,
          startTime: update.trip.startTime, cancelled: false, delay: null, stops: new Map(), firstSeen: now,
        };
        this.trips.set(key, trip);
      }
      trip.lastSeen = now;
      // The latest snapshot wins: TEC may restore a trip it had cancelled. TEC also lists some cancelled trips two
      // or three times in one snapshot: a trip is cancelled only if every entry of the snapshot says so.
      const cancelled = update.trip.relationship === TripRelationship.CANCELED;
      trip.cancelled = seen.has(key) ? trip.cancelled && cancelled : cancelled;
      seen.add(key);
      if (update.delay !== null) trip.delay = update.delay;
      for (const stop of update.stops) mergeStop(trip.stops, stop, now);
    }
    return true;
  }

  /** Trips in progress as plain data, saved after each snapshot: Cloudflare restarts the object every few minutes. */
  save() {
    return { lastSnapshot: this.lastSnapshot,
      trips: [...this.trips.values()].map(trip => ({ ...trip, stops: [...trip.stops.values()] })) };
  }

  /** Takes back what save() returned, in a new instance. Returns how many trips were restored. */
  restore(saved) {
    if (!saved || !Array.isArray(saved.trips)) return 0;
    this.lastSnapshot = saved.lastSnapshot ?? null;
    for (const trip of saved.trips) {
      this.trips.set(`${trip.serviceDate}|${trip.tripId}`, { ...trip, stops: new Map(trip.stops.map(stop => [stop[0], stop])) });
    }
    return saved.trips.length;
  }

  /** Writes the trips that have left the feed. Returns how many rows were written. */
  flush({ all = false } = {}) {
    let count = 0;
    const overflow = Math.max(0, this.trips.size - MAX_TRIPS_IN_MEMORY);
    // One counter update per service date and flush, not per trip: rows written are what the plan limits.
    const days = new Map();
    for (const [key, trip] of this.trips) {
      if (all || count < overflow || this.lastSnapshot - trip.lastSeen >= TRIP_GONE_SECONDS) {
        const added = this.write(trip);
        const day = days.get(trip.serviceDate) || [0, 0, 0];
        days.set(trip.serviceDate, day.map((total, i) => total + added[i]));
        this.trips.delete(key);
        count++;
      }
    }
    for (const [date, [trips, cancelled, stops]] of days) {
      this.sql.exec(`INSERT INTO delay_days VALUES (?, ?, ?, ?) ON CONFLICT(service_date) DO UPDATE SET
        trips = trips + excluded.trips, cancelled = cancelled + excluded.cancelled, stops = stops + excluded.stops`,
        date, trips, cancelled, stops);
    }
    this.written += count;
    return count;
  }

  write(trip) {
    const stops = new Map(trip.stops);
    const existing = this.sql.exec("SELECT stops, first_seen FROM delay_trips WHERE service_date = ? AND trip_id = ?",
      trip.serviceDate, trip.tripId).toArray()[0];
    const before = existing ? JSON.parse(existing.stops) : [];
    // Values frozen in an earlier row (before an eviction) are kept: they were seen closer to the real passage.
    for (const stop of before) {
      const current = stops.get(stop[0]);
      if (stop[6] || !current) stops.set(stop[0], stop);
    }
    this.sql.exec(`INSERT OR REPLACE INTO delay_trips VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      trip.serviceDate, trip.tripId, trip.routeId, trip.directionId, trip.startTime,
      trip.cancelled ? 1 : 0, trip.delay, JSON.stringify([...stops.values()]),
      Math.min(trip.firstSeen, existing?.first_seen ?? Infinity), trip.lastSeen);
    // What it adds to the day counters: [trips, cancelled, stops]. Cancellation of a merged row is not recounted:
    // the counters are for the status page, not for the statistics.
    return [existing ? 0 : 1, !existing && trip.cancelled ? 1 : 0, stops.size - before.length];
  }

  /** Deletes the trips older than `days` days before `now` (seconds). */
  purge(now, days) {
    const cutoff = new Date((now - days * 86400) * 1000).toISOString().slice(0, 10).replaceAll("-", "");
    this.sql.exec("DELETE FROM delay_trips WHERE service_date < ?", cutoff);
    this.sql.exec("DELETE FROM delay_days WHERE service_date < ?", cutoff);
  }

  /** One page of stored trips, ordered by (service_date, trip_id), strictly after `after` ("date|trip"). */
  page({ since = "00000000", after = "", limit = 1000 } = {}) {
    const [afterDate, afterTrip = ""] = after.split("|");
    // Starts right at the page (PAGE_SQL): a page must read only its own rows. On 21 December 2026 each page still
    // walked through all the previous ones: the export of 167,000 trips read some 14 million rows, used up the free
    // daily quota (5 million) and Cloudflare refused every request of the relay, live feeds included, until 00:00 UTC.
    const start = afterDate >= since ? [afterDate, afterTrip] : [since, ""];
    return this.sql.exec(PAGE_SQL, ...start, limit).toArray();
  }

  /** Reads only the per-day counters (at most delay_history_days rows). */
  status() {
    const days = this.sql.exec("SELECT * FROM delay_days ORDER BY service_date").toArray();
    return {
      inMemory: this.trips.size, writtenSinceStart: this.written, lastSnapshot: this.lastSnapshot,
      trips: days.reduce((total, day) => total + day.trips, 0), days: days.length,
      first: days[0]?.service_date ?? null, last: days.at(-1)?.service_date ?? null,
      perDay: days.map(day => [day.service_date, day.trips, day.cancelled, day.stops]),
    };
  }
}

// Stored stop: [sequence, stopId, event ("a" arrival / "d" departure), delay, time, skipped, frozen].
// The key is the stop_sequence, or "id:<stop_id>" when TEC gives no sequence.
function mergeStop(stops, stop, now) {
  const key = stop.sequence ?? (stop.stopId ? `id:${stop.stopId}` : null);
  if (key === null) return;
  const previous = stops.get(key);
  if (previous?.[6]) return;
  if (stop.relationship === StopRelationship.NO_DATA) return;
  if (stop.relationship === StopRelationship.SKIPPED) {
    stops.set(key, [key, stop.stopId, null, null, null, 1, 0]);
    return;
  }
  // Arrival first, as the app: TEC gives both with the same value at almost every stop.
  const kind = stop.arrival ? "a" : stop.departure ? "d" : null;
  if (!kind) return;
  const event = kind === "a" ? stop.arrival : stop.departure;
  const frozen = event.time !== null && event.time < now - STOP_PASSED_SECONDS ? 1 : 0;
  stops.set(key, [key, stop.stopId, kind, event.delay, event.time, 0, frozen]);
}
