// Run with: npm test (Node's built-in runner, no extra dependency).
import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFeed } from "./gtfsrt.ts";
import { calendarRange, departures, fullStopId, fullTripId, lineById, loadEveryRoute, meta, missingNetworks, route, runs, searchPlaces, setDataBase, stops, useNetworks, version } from "./data.ts";
import { DayTrips } from "./estimates.ts";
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

// ---- small networks served from memory, in the format of tools/build_data.py ----
type Files = Record<string, unknown>;
/** The hash of a part is only a name here: "s" + number for stops, the id of the line for lines. */
const network = (id: string, day0: string, services: Record<string, string>, lines: Record<string, unknown>, stopParts: unknown[]): Files => {
  const bundle = (parts: [string, unknown][]) => parts.map(([hash, part]) => `${hash}\t${JSON.stringify(part)}`).join("\n");
  const list = Object.entries(lines), stopList = stopParts.map((p, i) => [`${id}s${i}`, p] as [string, unknown]);
  return {
    [`${id}/index-i.json`]: { trip: `gt:${id}:`, stop: `gs:${id}:`, route: `gr:${id}:`, edition: "-\\d+$", day0, services,
      routes: list.map(([key], i) => [String(i + 1), "", "FFCD00", "000000", 3, key, key]), stops: stopList.map(x => x[0]), bundles: { routes: "b", stops: "b" } },
    [`${id}/routes-b.txt`]: bundle(list), [`${id}/stops-b.txt`]: bundle(stopList),
    ...Object.fromEntries([...list, ...stopList].map(([hash, part]) => [`${id}/${hash}.json`, part])),
  };
};
const versionFile = (v: string, ...ids: string[]) =>
  ({ format: 2, v, published: "2026-12-07", networks: ids.map(id => ({ id, name: id.toUpperCase(), published: "2026-12-07", index: "i" })) });
/** One trip each: [id, start, minutes to the next stop]. All in service "S". */
const pattern = (s: number[], h: string, trips: [string, number, number][]) => ({
  g: trips.map(t => [t[2]]), k: trips.map(t => ["S", t[0], 1]),
  p: [{ h, d: 0, s: s.map((n, i) => n - (s[i - 1] ?? 0)), k: trips.flatMap((_, i) => [i, 1]), n: trips.map(() => 0),
    t: trips.map((t, i) => t[1] - (trips[i - 1]?.[1] ?? 0)), g: trips.map((_, i) => i) }],
});

let asked: string[] = [];
const serve = (base: string, files: Files) => {
  asked = [];
  globalThis.fetch = (async (url: string) => {
    const name = String(url).replace(base, ""), body = files[name];
    asked.push(name);
    return body ? new Response(typeof body === "string" ? body : JSON.stringify(body)) : new Response("", { status: 404 });
  }) as typeof fetch;
  setDataBase(base);
};
// A(0) and B(1) one place called "AB", C(2) next to D(3) (about 70 m), E(4) far away.
const small: Files = {
  "version.json": versionFile("test", "tec"),
  ...network("tec", "2026-12-07", { S: "11" }, {
    r1: pattern([0, 2], "C", [["t1", 480, 10], ["t2", 1435, 10]]),
    r2: pattern([3, 4], "E", [["t3", 492, 15], ["t4", 500, 15]]),
  }, [{ f: 0, id: ["A", "B", "C", "D", "E"], n: ["A", "B", "C", "D", "E"], g: [0, 1, 0, 0, 0], q: [[0, "AB"]],
    y: [5000000, 10, 990, 50, 1950], x: [400000, 10, 990, 60, 1940], r: [0, 0, 0, 1, 1], l: [["r1"], ["r2"]] }]),
};
serve("mem://", small);

test("a line's file: trips by service, times and stop numbers as differences", async () => {
  serve("mem2://", { "version.json": versionFile("x", "tec"), ...network("tec", "2026-12-07", { "H-1": "1", "H-2": "01" }, { r1: {
    g: [[10, 5], [12, 5]], k: ["H-1", ["H-2", "_x"], ["GONE", "-GONE"]],
    p: [{ h: "C", d: 1, s: [1, 1, -2], k: [0, 2, 1, 1, 2, 1], n: [5000, 1, 7, 1], t: [480, 60, -30, 1], g: [0, 1, 0, 0] }],
  } }, [{ f: 0, id: ["A", "B", "C"], n: ["GARE Nord", "5|Sud", 0], g: [0, 0, 1], q: [], y: [1, 1, 1], x: [1, 1, 1], r: [0, 0, 0], l: [["r1"]] }]) });
  const [p] = (await route(0)).patterns, s = await stops();
  assert.deepEqual([...p.stops], [1, 2, 0]);
  assert.deepEqual(s.name, ["GARE Nord", "GARE Sud", "GARE Sud"]);
  // Soonest first, whatever the service; the trip of a service that no longer runs is left out.
  assert.deepEqual(p.trips.map(t => [t.id, t.service, ...t.times]),
    [["5000-H-1", 0, 480, 490, 495], ["5008_x", 1, 510, 520, 525], ["5001-H-1", 0, 540, 552, 557]]);
  serve("mem://", small);
});

test("two networks: one list of stops and lines, each with its own ids and calendar", async () => {
  const stop = (id: string, name: string, line: string) => [{ f: 0, id: [id, "END"], n: [name, "FIN"], g: [0, 0], q: [], y: [5000000, 1000], x: [400000, 1000], r: [0, 0], l: [[line]] }];
  const both: Files = { "version.json": versionFile("two", "tec", "stib"),
    ...network("tec", "2026-12-07", { S: "11" }, { "r1-24": pattern([0, 1], "FIN", [["t1", 480, 10]]) }, stop("X1", "HALLE Gare", "r1")),
    // The STIB calendar starts two days earlier, and its service has the same name as the TEC's.
    ...network("stib", "2026-12-05", { S: "0001" }, { r1: pattern([0, 1], "FIN", [["t1", 600, 10]]) }, stop("X1", "MIDI", "r1")) };
  // Published, but not added on this device: nothing of it is downloaded.
  serve("one://", both);
  assert.deepEqual([(await meta()).networks.length, (await stops()).id.length, (await version()).available.length], [1, 2, 2]);
  assert.ok(!asked.some(name => name.startsWith("stib/")));
  const alone = (await version()).v;
  useNetworks(["stib"]);
  serve("stib://", both);
  assert.deepEqual([(await meta()).routes.map(r => r.id), (await stops()).id], [["gr:stib:r1"], ["stib:X1", "stib:END"]]);
  assert.ok(!asked.some(name => name.startsWith("tec/")));
  useNetworks(["tec", "stib"]);
  serve("two://", both);
  assert.notEqual((await version()).v, alone);
  const [m, s] = await Promise.all([meta(), stops()]);
  assert.equal(m.day0, "2026-12-05");
  assert.deepEqual(m.routes.map(r => [r.id, m.networks[r.network].name]), [["gr:tec:r1-24", "TEC"], ["gr:stib:r1", "STIB"]]);
  assert.deepEqual(["gr:tec:r1-23", "gr:stib:r1-9", "gr:tec:r2-24", "gr:stib:r1"].map(id => lineById(m, id)?.index), [0, 1, undefined, 1], "new edition of a line");
  assert.deepEqual(s.id, ["X1", "END", "stib:X1", "stib:END"]);
  assert.deepEqual([fullStopId(m, s, 0), fullStopId(m, s, 2)], ["gs:tec:X1", "gs:stib:X1"]);
  assert.deepEqual(searchPlaces(s, "midi").map(p => s.placeStops[p]), [[2]]);
  const [a, b] = await Promise.all([route(0), route(1)]);
  assert.deepEqual([...b.patterns[0].stops], [2, 3]);
  assert.equal(fullTripId(m, m.routes[1], b.patterns[0].trips[0]), "gt:stib:t1");
  const days = (service: number) => ["2026-12-05", "2026-12-07", "2026-12-08", "2026-12-09"].map(d => runs(m, service, d));
  assert.deepEqual(days(a.patterns[0].trips[0].service), [false, true, true, false]);
  assert.deepEqual(days(b.patterns[0].trips[0].service), [false, false, true, false]);
  assert.deepEqual((await departures([0, 2], "2026-12-08", 0, 1440)).map(d => d.route.id), ["gr:tec:r1-24", "gr:stib:r1"]);
  assert.deepEqual([calendarRange(m).first, calendarRange(m, 0).first, calendarRange(m, 1).first], ["2026-12-07", "2026-12-07", "2026-12-08"]);
  assert.deepEqual([...m.routes.map(r => r.operator), ...s.operators], ["", "STIB", "", "STIB"]);
  // A file of the added network is gone: the TEC does without it.
  const { "stib/stibs0.json": _, "stib/stops-b.txt": __, ...broken } = both;
  serve("broken://", broken);
  assert.deepEqual((await stops()).id, ["X1", "END"]);
  assert.deepEqual(missingNetworks(), ["STIB"]);
  useNetworks(["tec"]);
  serve("mem://", small);
});

test("downloads: one file for the whole network, one part for one line", async () => {
  const lines = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`l${i}`, pattern([0, 1], "B", [["t", 480 + i, 10]])]));
  const many: Files = { "version.json": versionFile("many", "tec"), ...network("tec", "2026-12-07", { S: "1" }, lines,
    [{ f: 0, id: ["A", "B"], n: ["A", "B"], g: [0, 0], q: [], y: [5000000, 1000], x: [400000, 1000], r: [0, 0], l: [Object.keys(lines)] }]) };
  serve("many://", many);
  await route(3);
  assert.deepEqual(asked, ["version.json", "tec/index-i.json", "tec/tecs0.json", "tec/l3.json"]);
  asked = [];
  await loadEveryRoute();
  assert.deepEqual(asked, ["tec/routes-b.txt"]);
  asked = [];
  assert.equal((await route(9)).patterns[0].trips[0].times[0], 489);
  assert.deepEqual(asked, []);
  // The single file missing from the site: the parts one by one still do.
  delete many["tec/routes-b.txt"];
  serve("many2://", Object.fromEntries(Object.entries(many)));
  await loadEveryRoute();
  assert.equal((await route(9)).patterns[0].trips[0].times[0], 489);
  serve("mem://", small);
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
  const [m, s] = await Promise.all([meta(), stops()]);
  await loadEveryRoute();
  const positions = async (date: string, seconds: number) => {
    const day = new DayTrips(m, date);
    await Promise.all([day.add([0]), day.add([0])]);
    assert.equal(day.size, 1, "read once");
    return day.at(s, seconds);
  };
  // t1 leaves A at 08:00 and reaches C at 08:10: at 08:05 it is halfway; t2 (23:55) is not running yet.
  const [half] = await positions("2026-12-07", (8 * 60 + 5) * 60);
  assert.equal(half.tripId, "gt:tec:t1");
  assert.equal(half.position, 0);
  assert.ok(Math.abs(half.lat - 50.005) < 1e-9 && Math.abs(half.lon - 4.005) < 1e-9);
  assert.equal((await positions("2026-12-07", 9 * 3600)).length, 0);
  // After midnight, the previous service day's 23:55 trip is still on its way (24:00 = 00:00).
  assert.deepEqual((await positions("2026-12-08", 60)).map(p => [p.trip, p.date]), [["t2", "2026-12-07"]]);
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

test("stops where one may not get on, or off: no departure there, and no journey through them", async () => {
  // A line A → B → C → D: getting off only at B, getting on only at C.
  const line = { ...pattern([0, 1, 2, 3], "D", []), g: [[10, 10, 10]], k: ["S"] };
  line.p = [{ ...line.p[0], k: [0, 1], n: [7], t: [480], g: [0], a: [1, 1, 2, 2] } as typeof line.p[0]];
  serve("access://", { "version.json": versionFile("access", "tec"), ...network("tec", "2026-12-07", { S: "1" }, { r1: line },
    [{ f: 0, id: ["A", "B", "C", "D"], n: ["A", "B", "C", "D"], g: [0, 0, 0, 0], q: [], y: [5000000, 0, 0, 0], x: [400000, 7000, 7000, 7000], r: [0, 0, 0, 0], l: [["r1"]] }]) });
  const seen = await departures([0, 1, 2], "2026-12-07", 0, 1440);
  assert.deepEqual(seen.map(d => d.stop), [0, 2]);
  const legs = async (from: number, to: number) => (await plan({ label: "", stops: [{ stop: from, walk: 0 }] }, { label: "", stops: [{ stop: to, walk: 0 }] }, "2026-12-07", 420)).length;
  assert.deepEqual([await legs(0, 1), await legs(0, 2), await legs(1, 3), await legs(2, 3), await legs(0, 3)], [1, 0, 0, 1, 1]);
  serve("mem://", small);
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
  const lines = { c0: pattern([0, 1], "P1", [["a", 480, 10]]), c1: pattern([1, 2], "P2", [["b", 495, 10]]),
    c2: pattern([2, 3], "P3", [["c", 510, 10]]), c3: pattern([3, 4], "P4", [["d", 525, 10]]) };
  serve("chain://", { "version.json": versionFile("chain", "tec"), ...network("tec", "2026-12-07", { S: "1" }, lines,
    // Stops 0..4 every 5 km eastwards: nobody walks between them.
    [{ f: 0, id: ["P0", "P1", "P2", "P3", "P4"], n: ["P0", "P1", "P2", "P3", "P4"], g: [0, 0, 0, 0, 0], q: [],
      y: [5000000, 0, 0, 0, 0], x: [400000, 7000, 7000, 7000, 7000], r: [0, 1, 2, 3, 4], l: [["c0"], ["c0", "c1"], ["c1", "c2"], ["c2", "c3"], ["c3"]] }]) });
  try {
    const [j] = await plan({ label: "P0", stops: [{ stop: 0, walk: 0 }] }, { label: "P4", stops: [{ stop: 4, walk: 0 }] }, "2026-12-07", 7 * 60);
    assert.deepEqual(j.legs.map(l => l.trip.id), ["a", "b", "c", "d"]);
    assert.equal(j.transfers.length, 3);
    assert.equal(j.arrive, 535);
  } finally {
    serve("mem://", small);
  }
});
