// Delay history: keeps the last prediction TEC published for each stop of each trip, then stores one row per trip
// once the trip has left the feed. Rows hold raw values (delay and/or time); the publisher resolves them against
// the static GTFS, because only it knows the planned times (see docs/prevision-retards.md).
//
// Cost: one SQL row written per trip and per day (TEC runs a few thousand trips a day), plus the daily purge.
// Trips in progress stay in memory: if the Durable Object is evicted, the next snapshots start them again and the
// row is merged with what was already stored.

import { StopRelationship, TripRelationship } from "./gtfs-rt.mjs";

// A trip missing from this many seconds of snapshots has ended (or was dropped by TEC).
export const TRIP_GONE_SECONDS = 15 * 60;
// A stop is frozen once its predicted passage is this far behind the snapshot time.
export const STOP_PASSED_SECONDS = 2 * 60;
// Guard against a runaway feed: past this, the oldest trips are written early.
const MAX_TRIPS_IN_MEMORY = 20_000;
const SERVICE_DATE = /^\d{8}$/;

export class DelayCollector {
  constructor(sql) {
    this.sql = sql;
    this.trips = new Map();
    this.written = 0;
    sql.exec(`CREATE TABLE IF NOT EXISTS delay_trips (
      service_date TEXT NOT NULL, trip_id TEXT NOT NULL, route_id TEXT NOT NULL, direction_id INTEGER,
      start_time TEXT NOT NULL, cancelled INTEGER NOT NULL, trip_delay INTEGER, stops TEXT NOT NULL,
      first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
      PRIMARY KEY (service_date, trip_id)
    ) WITHOUT ROWID`);
  }

  /** Merges one decoded snapshot (see gtfs-rt.mjs). Snapshots older than the previous one are ignored. */
  ingest(feed) {
    const now = feed.timestamp;
    if (!now || !feed.fullDataset || (this.lastSnapshot && now <= this.lastSnapshot)) return false;
    this.lastSnapshot = now;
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
      if (update.trip.relationship === TripRelationship.CANCELED) trip.cancelled = true;
      if (update.delay !== null) trip.delay = update.delay;
      for (const stop of update.stops) mergeStop(trip.stops, stop, now);
    }
    return true;
  }

  /** Writes the trips that have left the feed. Returns how many rows were written. */
  flush(now, { all = false } = {}) {
    let count = 0;
    const overflow = Math.max(0, this.trips.size - MAX_TRIPS_IN_MEMORY);
    for (const [key, trip] of this.trips) {
      if (all || count < overflow || now - trip.lastSeen >= TRIP_GONE_SECONDS) {
        this.write(trip);
        this.trips.delete(key);
        count++;
      }
    }
    this.written += count;
    return count;
  }

  write(trip) {
    const stops = new Map(trip.stops);
    const existing = this.sql.exec("SELECT stops, first_seen, cancelled FROM delay_trips WHERE service_date = ? AND trip_id = ?",
      trip.serviceDate, trip.tripId).toArray()[0];
    // Values frozen in an earlier row (before an eviction) are kept: they were closer to the real passage.
    if (existing) {
      for (const stop of JSON.parse(existing.stops)) {
        const current = stops.get(stop[0]);
        if (stop[6] || !current) stops.set(stop[0], stop);
      }
    }
    this.sql.exec(`INSERT OR REPLACE INTO delay_trips VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      trip.serviceDate, trip.tripId, trip.routeId, trip.directionId, trip.startTime,
      trip.cancelled || existing?.cancelled ? 1 : 0, trip.delay, JSON.stringify([...stops.values()]),
      Math.min(trip.firstSeen, existing?.first_seen ?? Infinity), trip.lastSeen);
  }

  /** Deletes the trips older than `days` days before `now` (seconds). */
  purge(now, days) {
    const cutoff = new Date((now - days * 86400) * 1000).toISOString().slice(0, 10).replaceAll("-", "");
    this.sql.exec("DELETE FROM delay_trips WHERE service_date < ?", cutoff);
  }

  /** One page of stored trips, ordered by (service_date, trip_id), strictly after `after` ("date|trip"). */
  page({ since = "00000000", after = "", limit = 1000 } = {}) {
    const [afterDate = "", afterTrip = ""] = after.split("|");
    return this.sql.exec(`SELECT * FROM delay_trips
      WHERE service_date >= ? AND (service_date > ? OR (service_date = ? AND trip_id > ?))
      ORDER BY service_date, trip_id LIMIT ?`, since, afterDate, afterDate, afterTrip, limit).toArray();
  }

  status() {
    const stored = this.sql.exec(`SELECT COUNT(*) AS trips, COUNT(DISTINCT service_date) AS days,
      MIN(service_date) AS first, MAX(service_date) AS last FROM delay_trips`).toArray()[0];
    return { inMemory: this.trips.size, writtenSinceStart: this.written, lastSnapshot: this.lastSnapshot ?? null, ...stored };
  }
}

// Stored stop: [key, stopId, event ("a" arrival / "d" departure), delay, time, skipped, frozen].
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
  const kind = stop.arrival ? "a" : stop.departure ? "d" : null;
  if (!kind) return;
  const event = kind === "a" ? stop.arrival : stop.departure;
  const passage = passedAt(event);
  const frozen = passage !== null && passage < now - STOP_PASSED_SECONDS ? 1 : 0;
  stops.set(key, [key, stop.stopId, kind, event.delay, event.time, 0, frozen]);
}

// TEC sometimes keeps the planned time in `time` next to a signed delay, sometimes gives the predicted time.
// Taking the later of the two never freezes a stop before the bus could have passed it.
// TODO: check on real snapshots with inspect-trip-updates.mjs, then simplify.
function passedAt(event) {
  if (event.time === null) return null;
  return Math.max(event.time, event.time + (event.delay ?? 0));
}
