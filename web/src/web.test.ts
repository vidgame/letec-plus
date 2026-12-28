// Run with: npm test (Node's built-in runner, no extra dependency).
import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFeed } from "./gtfsrt.ts";
import { decodeRoute, departures, meta, routesOf, scheduledPositions, setDataBase, stops } from "./data.ts";
import { gpsLive } from "./gps.ts";
import { plan, planArriving } from "./planner.ts";
import { liveTimes } from "./realtime.ts";
import { addDays, brusselsNow, clock, epochOf } from "./time.ts";

// ---- a tiny protobuf writer, enough to build test feeds ----
const varint = (n: number | bigint) => {
  let v = BigInt.asUintN(64, BigInt(n));
  const out: number[] = [];
  do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v);
  return out;
};
const field = (f: number, value: number | string | number[]) => {
  if (typeof value === "number") return [...varint(f * 8), ...varint(value)];
  const bytes = typeof value === "string" ? [...new TextEncoder().encode(value)] : value;
  return [...varint(f * 8 + 2), ...varint(bytes.length), ...bytes];
};
const float = (f: number, v: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v, true); return [...varint(f * 8 + 5), ...b]; };

test("time helpers follow Brussels time across daylight saving", () => {
  assert.equal(new Date(epochOf("2026-07-01", 8 * 60)).toISOString(), "2026-07-01T06:00:00.000Z");
  assert.equal(new Date(epochOf("2026-12-07", 25 * 60)).toISOString(), "2026-12-08T00:00:00.000Z");
  assert.deepEqual(brusselsNow(Date.parse("2026-12-07T23:30:00Z")), { date: "2026-12-08", minutes: 30, seconds: 1800 });
  assert.equal(clock(1445), "00:05");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});

test("GTFS-RT decoder reads trip updates, negative delays, vehicles and French alerts", () => {
  const trip = field(1, [...field(1, "gt:tec:t1"), ...field(3, "20261207"), ...field(5, "gr:tec:R10")]);
  const stopUpdate = field(2, [...field(1, 2), ...field(4, "gs:tec:B"), ...field(2, field(1, -120))]);
  const update = field(3, [...trip, ...stopUpdate, ...field(5, -60)]);
  const vehicle = field(4, [...trip, ...field(2, [...float(1, 50.5), ...float(2, 4.25)]), ...field(5, 1796680973)]);
  const alert = field(5, [
    ...field(1, [...field(1, 100), ...field(2, 200)]),
    ...field(5, field(2, "gr:tec:R10")),
    ...field(10, [...field(1, [...field(1, "Works"), ...field(2, "en")]), ...field(1, [...field(1, "Travaux"), ...field(2, "fr")])]),
  ]);
  const feed = decodeFeed(new Uint8Array([
    ...field(1, field(3, 1796680000)),
    ...field(2, [...field(1, "e1"), ...update]),
    ...field(2, [...field(1, "e2"), ...vehicle]),
    ...field(2, [...field(1, "e3"), ...alert]),
    ...field(2, [...field(1, "gone"), ...field(2, 1), ...update]),
  ]));
  assert.equal(feed.timestamp, 1796680000);
  assert.equal(feed.tripUpdates.length, 1);
  assert.equal(feed.tripUpdates[0].delay, -60);
  assert.deepEqual(feed.tripUpdates[0].stops[0].arrival, { delay: -120 });
  assert.equal(feed.vehicles[0].id, "e2");
  assert.ok(Math.abs(feed.vehicles[0].lat - 50.5) < 1e-6);
  assert.deepEqual(feed.alerts[0].periods, [[100, 200]]);
  assert.equal(feed.alerts[0].header, "Travaux");
});

test("live times inherit the last known delay", () => {
  const live = liveTimes({ trip: { tripId: "x", startDate: "20261207", routeId: "", canceled: false }, stops: [
    { sequence: 2, stopId: "B", skipped: false, noData: false, departure: { delay: 180 } },
  ] }, ["A", "B", "C"], [600, 610, 620], "2026-12-07");
  assert.equal(live[0], undefined);
  assert.deepEqual(live[1], { minutes: 613, delay: 180, cancelled: false, skipped: false });
  assert.equal(live[2]?.minutes, 623);
});

// ---- a two-route network served from memory ----
const files: Record<string, unknown> = {
  "version.json": { v: "test", published: "2026-12-07" },
  "test/meta.json": { published: "2026-12-07", day0: "2026-12-07", tripPrefix: "gt:tec:", stopPrefix: "gs:tec:",
    services: ["11"], routes: [["1", "A - C", "FFCD00", "000000", 3, "r1"], ["2", "D - E", "FFCD00", "000000", 3, "r2"]] },
  // A(0) and B(1) one place, C(2) next to D(3) (about 70 m), E(4) far away.
  "test/stops.json": { id: ["A", "B", "C", "D", "E"], names: ["A", "B", "C", "D", "E", "AB"], n: [0, 1, 2, 3, 4],
    places: [5, 2, 3, 4], g: [0, 0, 1, 2, 3],
    y: [5000000, 10, 990, 50, 1950], x: [400000, 10, 990, 60, 1940], r: [[0], [0], [0], [1], [1]] },
  "test/r/0.json": { p: [{ s: [0, 2], h: "C", d: 0, t: [["t1", 0, 480, 10], ["t2", 0, 1435, 10]] }] },
  "test/r/1.json": { p: [{ s: [3, 4], h: "E", d: 0, t: [["t3", 0, 492, 15], ["t4", 0, 500, 15]] }] },
};
globalThis.fetch = (async (url: string) => {
  const body = files[String(url).replace("mem://", "")];
  return body ? new Response(JSON.stringify(body)) : new Response("", { status: 404 });
}) as typeof fetch;
setDataBase("mem://");

test("route files decode delta-encoded times", () => {
  const r = decodeRoute(0, { p: [{ s: [0, 2], h: "C", d: 0, t: [["t1", 0, 480, 10, 5]] }] });
  assert.deepEqual([...r.patterns[0].trips[0].times], [480, 490, 495]);
});

test("departures include trips after midnight from the previous service day", async () => {
  const late = await departures([0], "2026-12-08", 0, 60);
  assert.deepEqual(late.map(d => [d.trip.id, d.date]), []);  // t2 leaves 23:55 on the 7th, before 00:00
  const evening = await departures([0, 1], "2026-12-07", 23 * 60, 25 * 60);
  assert.deepEqual(evening.map(d => d.trip.id), ["t2"]);
  const morning = await departures([0], "2026-12-08", 7 * 60, 9 * 60);
  assert.deepEqual(morning.map(d => d.trip.id), ["t1"]);
  assert.deepEqual(await departures([2], "2026-12-07", 0, 1440), []);  // terminus: nothing departs
});

test("timetable positions place a running trip between its two stops", async () => {
  const [m, s, timetables] = await Promise.all([meta(), stops(), routesOf([0])]);
  const positions = (date: string, seconds: number) => scheduledPositions(m, s, timetables, date, seconds);
  // t1 leaves A at 08:00 and reaches C at 08:10: at 08:05 it is halfway; t2 (23:55) is not running yet.
  const [half] = positions("2026-12-07", (8 * 60 + 5) * 60);
  assert.equal(half.trip.id, "t1");
  assert.equal(half.position, 0);
  assert.ok(Math.abs(half.lat - 50.005) < 1e-9 && Math.abs(half.lon - 4.005) < 1e-9);
  assert.equal(positions("2026-12-07", 9 * 3600).length, 0);
  // After midnight, the previous service day's 23:55 trip is still on its way (24:00 = 00:00).
  assert.equal(positions("2026-12-08", 60).map(p => p.trip.id).join(), "t2");
});

test("planner finds a journey with one change and a short walk", async () => {
  const journeys = await plan({ label: "AB", stops: [{ stop: 0, walk: 0 }] }, { label: "E", stops: [{ stop: 4, walk: 0 }] }, "2026-12-07", 7 * 60);
  assert.ok(journeys.length >= 1);
  const [first] = journeys;
  assert.deepEqual(first.legs.map(l => l.trip.id), ["t1", "t3"]);
  assert.equal(first.depart, 480);
  assert.equal(first.arrive, 507);
  assert.equal(first.transferWalk, 1);
  assert.deepEqual(first.transfers.map(t => [t.walk, t.wait]), [[1, 1]]);
});

test("planner arriving by a time keeps journeys that arrive in time", async () => {
  const from = { label: "AB", stops: [{ stop: 0, walk: 0 }] }, to = { label: "E", stops: [{ stop: 4, walk: 0 }] };
  const late = await planArriving(from, to, "2026-12-07", 510);
  assert.ok(late.length >= 1);
  assert.ok(late.every(j => j.arrive <= 510));
  assert.equal(late[0].arrive, 507);
  assert.equal((await planArriving(from, to, "2026-12-07", 500)).filter(j => j.legs.length).length, 0);
});

test("GPS estimate: the bus's place on its route against the timetable gives its delay", () => {
  // Three stops 1.1 km apart on a meridian, due at 10:00, 10:10 and 10:20.
  const s = { lat: [50, 50.01, 50.02], lon: [4, 4, 4] };
  const date = "2026-12-07", times = [600, 610, 620];
  const bus = (lat: number) => ({ id: "v", label: "", trip: { tripId: "t", startDate: "20261207", routeId: "r", canceled: false }, lat, lon: 4 });
  // Halfway between the first two stops at 10:08: due there at 10:05, so 3 minutes late.
  const live = gpsLive(s, [0, 1, 2], times, date, bus(50.005), epochOf(date, 608));
  assert.equal(live[0], undefined);
  assert.deepEqual([live[1]?.minutes, live[2]?.minutes, live[2]?.delay, live[2]?.gps], [613, 623, 180, true]);
  // Far from the route, or waiting at the start long before its time: no estimate.
  assert.equal(gpsLive(s, [0, 1, 2], times, date, { ...bus(50.005), lon: 4.1 }, epochOf(date, 608))[2], undefined);
  assert.equal(gpsLive(s, [0, 1, 2], times, date, bus(50), epochOf(date, 580))[2], undefined);
});

test("planner chains several changes", async () => {
  // A line of four routes, each meeting the next at a shared stop: three changes from P0 to P4.
  const many: Record<string, unknown> = {
    "version.json": { v: "chain", published: "2026-12-07" },
    "chain/meta.json": { published: "2026-12-07", day0: "2026-12-07", tripPrefix: "", stopPrefix: "", services: ["1"],
      routes: [0, 1, 2, 3].map(i => [String(i + 1), "", "FFCD00", "000000", 3, `c${i}`]) },
    // Stops 0..4 every 5 km eastwards: nobody walks between them.
    "chain/stops.json": { id: ["P0", "P1", "P2", "P3", "P4"], names: ["P0", "P1", "P2", "P3", "P4"], n: [0, 1, 2, 3, 4], places: [0, 1, 2, 3, 4],
      g: [0, 1, 2, 3, 4], y: [5000000, 0, 0, 0, 0], x: [400000, 7000, 7000, 7000, 7000], r: [[0], [0, 1], [1, 2], [2, 3], [3]] },
    "chain/r/0.json": { p: [{ s: [0, 1], h: "P1", d: 0, t: [["a", 0, 480, 10]] }] },
    "chain/r/1.json": { p: [{ s: [1, 2], h: "P2", d: 0, t: [["b", 0, 495, 10]] }] },
    "chain/r/2.json": { p: [{ s: [2, 3], h: "P3", d: 0, t: [["c", 0, 510, 10]] }] },
    "chain/r/3.json": { p: [{ s: [3, 4], h: "P4", d: 0, t: [["d", 0, 525, 10]] }] },
  };
  const previous = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const body = many[String(url).replace("chain://", "")];
    return body ? new Response(JSON.stringify(body)) : new Response("", { status: 404 });
  }) as typeof fetch;
  try {
    setDataBase("chain://");
    const [j] = await plan({ label: "P0", stops: [{ stop: 0, walk: 0 }] }, { label: "P4", stops: [{ stop: 4, walk: 0 }] }, "2026-12-07", 7 * 60);
    assert.deepEqual(j.legs.map(l => l.trip.id), ["a", "b", "c", "d"]);
    assert.equal(j.transfers.length, 3);
    assert.equal(j.arrive, 535);
  } finally {
    globalThis.fetch = previous;
    setDataBase("mem://");
  }
});
