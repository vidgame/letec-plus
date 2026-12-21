// Run with: node --test server/cloudflare/test/*.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { DelayCollector, TRIP_GONE_SECONDS, PAGE_SQL } from "../delay-history.mjs";
import { decodeTripUpdates } from "../gtfs-rt.mjs";
import { feed, sqlStorage } from "./helpers.mjs";

const T0 = 1_765_000_000;
const trip = (stops, extra = {}) => ({
  tripId: "T1", startDate: "20251206", startTime: "08:00:00", routeId: "R1", directionId: 1, stops, ...extra,
});

test("decodes trip updates, negative delays and unknown fields", () => {
  const bytes = feed(T0, [trip([
    { sequence: 3, stopId: "S3", arrival: { delay: -90, time: T0 + 60 } },
    { sequence: 4, stopId: "S4", departure: { delay: 120 } },
    { sequence: 5, stopId: "S5", relationship: 1 },
  ], { delay: 30 })]);
  const decoded = decodeTripUpdates(bytes);
  assert.equal(decoded.timestamp, T0);
  assert.equal(decoded.fullDataset, true);
  const [update] = decoded.tripUpdates;
  assert.deepEqual(update.trip, { tripId: "T1", startTime: "08:00:00", startDate: "20251206", relationship: 0,
    routeId: "R1", directionId: 1 });
  assert.equal(update.delay, 30);
  assert.deepEqual(update.stops[0].arrival, { delay: -90, time: T0 + 60 });
  assert.deepEqual(update.stops[1].departure, { delay: 120, time: null });
  assert.equal(update.stops[2].relationship, 1);
});

test("keeps the last value before a stop is passed, then writes one row per finished trip", () => {
  const collector = new DelayCollector(sqlStorage());
  collector.ingest(decodeTripUpdates(feed(T0, [trip([
    { sequence: 1, stopId: "S1", arrival: { delay: 60, time: T0 + 600 } },
    { sequence: 2, stopId: "S2", arrival: { delay: 60, time: T0 + 1200 } },
  ])])));
  // Ten minutes later stop 1 is behind the bus: its value freezes. A later, propagated value is ignored.
  collector.ingest(decodeTripUpdates(feed(T0 + 900, [trip([
    { sequence: 1, stopId: "S1", arrival: { delay: 120, time: T0 + 600 } },
    { sequence: 2, stopId: "S2", arrival: { delay: 180, time: T0 + 1200 } },
  ])])));
  collector.ingest(decodeTripUpdates(feed(T0 + 960, [trip([
    { sequence: 1, stopId: "S1", arrival: { delay: 600, time: T0 + 600 } },
    { sequence: 2, stopId: "S2", arrival: { delay: 240, time: T0 + 1200 } },
    { sequence: 3, stopId: "S3", relationship: 1 },
  ])])));
  assert.equal(collector.flush(), 0, "still in the feed");
  collector.ingest(decodeTripUpdates(feed(T0 + 960 + TRIP_GONE_SECONDS, [])));
  assert.equal(collector.flush(), 1);
  const [row] = collector.page();
  assert.equal(row.route_id, "R1");
  assert.equal(row.direction_id, 1);
  assert.deepEqual(JSON.parse(row.stops), [
    [1, "S1", "a", 120, T0 + 600, 0, 1],
    [2, "S2", "a", 240, T0 + 1200, 0, 0],
    [3, "S3", null, null, null, 1, 0],
  ]);
});

test("ignores stale snapshots and merges a trip collected again after an eviction", () => {
  const sql = sqlStorage();
  const first = new DelayCollector(sql);
  first.ingest(decodeTripUpdates(feed(T0, [trip([{ sequence: 1, stopId: "S1", arrival: { delay: 60, time: T0 - 600 } }])])));
  assert.equal(first.ingest(decodeTripUpdates(feed(T0 - 60, [trip([])]))), false);
  first.flush({ all: true });
  const second = new DelayCollector(sql);
  second.ingest(decodeTripUpdates(feed(T0 + 300, [trip([{ sequence: 2, stopId: "S2", arrival: { delay: 30 } }], { relationship: 3 })])));
  second.flush({ all: true });
  const rows = second.page();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cancelled, 1);
  assert.equal(rows[0].first_seen, T0);
  assert.deepEqual(JSON.parse(rows[0].stops).map(s => s[0]), [2, 1]);
});

test("pages in order and purges old service days", () => {
  const collector = new DelayCollector(sqlStorage());
  const now = Date.parse("2025-12-20T12:00:00Z") / 1000;
  collector.ingest(decodeTripUpdates(feed(now, ["20251101", "20251219", "20251220"].flatMap(day =>
    ["B", "A"].map(id => trip([], { tripId: id, startDate: day }))))));
  collector.flush({ all: true });
  const page = collector.page({ limit: 2 });
  assert.deepEqual(page.map(r => `${r.service_date}|${r.trip_id}`), ["20251101|A", "20251101|B"]);
  assert.deepEqual(collector.page({ after: "20251101|B", limit: 1 }).map(r => r.trip_id), ["A"]);
  collector.purge(now, 30);
  assert.deepEqual(collector.status().first, "20251219");
  assert.equal(collector.status().trips, 4);
});

test("a page of the export starts at its own rows, without reading the previous ones again", () => {
  const storage = sqlStorage();
  const collector = new DelayCollector(storage);
  // Rows read are what the free plan limits. The seek must use both columns of the key, not just the date.
  const plan = storage.explain(PAGE_SQL, "20251219", "A", 1000);
  assert.match(plan, /SEARCH delay_trips USING PRIMARY KEY \(\(service_date,trip_id\)>\(\?,\?\)\)/);
  assert.doesNotMatch(plan, /SCAN|TEMP B-TREE/);
  // Walking through all the pages gives every trip once, from `since` on.
  const now = Date.parse("2025-12-20T12:00:00Z") / 1000;
  collector.ingest(decodeTripUpdates(feed(now, ["20251218", "20251219", "20251220"].flatMap(day =>
    ["A", "B", "C"].map(id => trip([], { tripId: id, startDate: day }))))));
  collector.flush({ all: true });
  const seen = [];
  for (let after = ""; ;) {
    const page = collector.page({ since: "20251219", after, limit: 2 });
    if (!page.length) break;
    seen.push(...page.map(r => `${r.service_date}|${r.trip_id}`));
    after = seen.at(-1);
  }
  assert.deepEqual(seen, ["20251219|A", "20251219|B", "20251219|C", "20251220|A", "20251220|B", "20251220|C"]);
  // A position before `since` does not bring back older days.
  assert.equal(collector.page({ since: "20251220", after: "20251218|B", limit: 1 })[0].service_date, "20251220");
});

test("the latest state of a trip wins, and an upstream outage writes nothing", () => {
  const collector = new DelayCollector(sqlStorage());
  collector.ingest(decodeTripUpdates(feed(T0, [trip([], { relationship: 3 })])));
  collector.ingest(decodeTripUpdates(feed(T0 + 300, [trip([{ sequence: 1, stopId: "S1", arrival: { delay: 60, time: T0 + 900 } }])])));
  // No snapshot for an hour: the trips are not taken for finished.
  assert.equal(collector.flush(), 0);
  collector.ingest(decodeTripUpdates(feed(T0 + 300 + TRIP_GONE_SECONDS, [])));
  assert.equal(collector.flush(), 1);
  assert.equal(collector.page()[0].cancelled, 0);
});

test("a trip listed twice in a snapshot is cancelled only if both entries say so", () => {
  const collector = new DelayCollector(sqlStorage());
  collector.ingest(decodeTripUpdates(feed(T0, [
    trip([], { relationship: 3 }), trip([{ sequence: 1, stopId: "S1", arrival: { delay: 0, time: T0 } }]),
    trip([], { tripId: "T2", relationship: 3 }), trip([], { tripId: "T2", relationship: 3 }),
  ])));
  collector.flush({ all: true });
  assert.deepEqual(collector.page().map(row => [row.trip_id, row.cancelled]), [["T1", 0], ["T2", 1]]);
});

test("freezes a stop on its predicted time, and counts per day without reading the trips", () => {
  const collector = new DelayCollector(sqlStorage());
  // Predicted passage 5 min ago, 10 min late: frozen now (the time is the prediction, the delay is not added).
  collector.ingest(decodeTripUpdates(feed(T0, [
    trip([{ sequence: 1, stopId: "S1", arrival: { delay: 600, time: T0 - 300 } }]),
    trip([], { tripId: "T2", relationship: 3 }),
  ])));
  collector.ingest(decodeTripUpdates(feed(T0 + 60, [trip([{ sequence: 1, stopId: "S1", arrival: { delay: 900, time: T0 - 300 } }])])));
  collector.flush({ all: true });
  assert.deepEqual(JSON.parse(collector.page()[0].stops), [[1, "S1", "a", 600, T0 - 300, 0, 1]]);
  const status = collector.status();
  assert.equal(status.trips, 2);
  assert.deepEqual(status.perDay, [["20251206", 2, 1, 1]]);
  // A trip written again after an eviction is not counted twice.
  collector.ingest(decodeTripUpdates(feed(T0 + 120, [trip([{ sequence: 2, stopId: "S2", arrival: { delay: 0, time: T0 + 600 } }])])));
  collector.flush({ all: true });
  assert.deepEqual(collector.status().perDay, [["20251206", 2, 1, 2]]);
});

test("rebuilds the counters for rows stored before they existed", () => {
  const sql = sqlStorage();
  const collector = new DelayCollector(sql);
  collector.ingest(decodeTripUpdates(feed(T0, [trip([{ sequence: 1, stopId: "S1", arrival: { delay: 0, time: T0 } }])])));
  collector.flush({ all: true });
  sql.exec("DELETE FROM delay_days");
  assert.deepEqual(new DelayCollector(sql).status().perDay, [["20251206", 1, 0, 1]]);
});
