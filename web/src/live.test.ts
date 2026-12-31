// The live data of the STIB and De Lijn, matched with a small timetable (live.ts), and the choice of networks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fullStopId, fullTripId, meta, newerVersion, route, searchPlaces, searchText, setDataBase, stops, version } from "./data.ts";
import { lijnPlaces, lijnPositions, lijnUpdates, lijnVehicles, notices, pair, stibDelays, stibUpdates, stibVehicles, stopNumber, tripOfVehicle } from "./live.ts";
import { DayTrips } from "./estimates.ts";
import { chosenNetworks, networkOfId, runsAround } from "./networks.ts";
import type { TripUpdate, Vehicle } from "./gtfsrt.ts";
import { realTimes, tripLive, type LiveAnswers } from "./ontime.ts";
import { placeFromPlace, plan, sortJourneys, worthShowing, type Journey, type Leg } from "./planner.ts";
import { liveTimes } from "./realtime.ts";
import { FORECAST, RIDE, USUAL } from "./delays.ts";
import { backFrom, changeRisks, firstRisk, isRisky, journeyRisk, nextAfter, oneIn, outlook, periodOf, readyAt, type Ride } from "./risk.ts";
import { epochOf } from "./time.ts";

const DAY = "2026-12-07", at = (minutes: number) => epochOf(DAY, minutes) / 1000;
/** Three stops, a trip every ten minutes from 08:00, five minutes between stops. */
const network = (id: string, gtfs: string, ids: string[], names: string[], line: string, tail: string, extra = {}) => {
  const part = { g: [[5, 5]], k: ["S"], p: [{ h: names[2], d: 0, s: [0, 1, 1], k: [0, 4], n: [101, 1, 1, 1], t: [480, 10, 10, 10], g: [0, 0, 0, 0] }] };
  const where = { f: 0, id: ids, n: names, g: [0, 0, 0], q: [], y: [5080000, 1000, 1000], x: [435000, 0, 0], r: [0, 0, 0], l: [[line]] };
  return {
    [`${id}/index-${id}00000000.json`]: { trip: `gt:${gtfs}:`, stop: `gs:${gtfs}:`, route: `gr:${gtfs}:`, edition: "$^", day0: DAY, services: { [tail]: "11" },
      routes: [[line.slice(-2), "", "000000", "FFFFFF", 3, line, `${id}r`]], stops: [`${id}s`], bundles: { routes: "b", stops: "b" }, ...extra },
    [`${id}/${id}r.json`]: { ...part, k: [tail] }, [`${id}/${id}s.json`]: where,
  };
};
const entry = (id: string) => ({ id, name: id, published: DAY, index: `${id}00000000` });
const files: Record<string, unknown> = {
  "version.json": { format: 2, v: "all", published: DAY, networks: ["tec", "stib", "delijn"].map(entry) },
  ...network("tec", "tec", ["A", "B", "C"], ["GAND", "MONS Gare", "C"], "r1", "W"),
  ...network("stib", "stibmivb", ["0010F", "20", "30"], ["Flagey", "Gare du Midi", "Delta"], "71", "S", { nl: { "Gare du Midi": "Zuidstation" } }),
  ...network("delijn", "delijn", ["101", "102", "103"], ["Gent Sint-Pietersstation", "Korenmarkt", "Zuid"], "2001", "385"),
};
let asked: string[] = [];
const serve = (...only: string[]) => {
  asked = [];
  globalThis.fetch = (async (url: string) => {
    const name = String(url).slice("mem://".length).replace("?check", "");
    asked.push(name);
    return files[name] ? new Response(JSON.stringify(files[name])) : new Response("", { status: 404 });
  }) as typeof fetch;
  setDataBase("mem://", only);
};

test("only the networks chosen are read, and only they make a new timetable", async () => {
  assert.deepEqual(chosenNetworks(), ["tec"]);
  serve("tec");
  assert.deepEqual((await meta()).networks.map(n => n.id), ["tec"]);
  await stops();
  assert.ok(asked.every(name => name === "version.json" || name.startsWith("tec/")), asked.join());
  const before = files["version.json"], entries = (stib: string, tec: string) => ({ format: 2, v: stib + tec, published: DAY, networks: [{ ...entry("tec"), index: tec }, { ...entry("stib"), index: stib }] });
  files["version.json"] = entries("newstib00000", "tec00000000");
  assert.equal(await newerVersion(), false);
  files["version.json"] = entries("stib00000000", "newtec000000");
  assert.equal(await newerVersion(), true);
  files["version.json"] = before;
  // All of them: the version published itself.
  serve("tec", "stib", "delijn");
  assert.equal((await version()).v, "all");
});

test("ids tell their network, and a network is only suggested where it runs", () => {
  assert.deepEqual(["stib:0010F", "gr:stibmivb:71", "delijn:1", "gr:delijn:2001", "gr:tec:L1-2", "Lgeb123"].map(networkOfId), ["stib", "stib", "delijn", "delijn", "tec", "tec"]);
  assert.deepEqual(["tec", "stib", "delijn"].filter(id => runsAround(id, 50.84, 4.35)), ["tec", "stib", "delijn"]);
  assert.deepEqual(["tec", "stib", "delijn"].filter(id => runsAround(id, 50.41, 4.44)), ["tec"]);
});

test("stops are found by either name, in every network", async () => {
  serve("tec", "stib", "delijn");
  const s = await stops(), found = (q: string) => searchPlaces(s, q).map(p => s.id[s.placeStops[p][0]]).sort();
  assert.deepEqual(found("gent"), ["A", "delijn:101"]);
  assert.deepEqual(found("gand gare"), ["delijn:101"]);
  assert.deepEqual(found("bergen"), ["B"]);
  assert.deepEqual(found("zuidstation"), ["stib:20"]);
  assert.deepEqual(found("midi"), ["delijn:103", "stib:20"]);
  assert.equal(searchText(["Rue de la Montagne"]), "rue de la montagne");
});

test("times announced go with the closest passages, in order", () => {
  assert.deepEqual(pair([600, 1200], [540, 1140, 1740]), [0, 1]);
  // The first scheduled one has gone; nothing announced this early or late has a passage.
  assert.deepEqual(pair([1200], [0, 1170]), [1]);
  assert.deepEqual(pair([100, 5000], [600]), [-1, -1]);
  assert.deepEqual(pair([], [600]), []);
});

test("STIB: waiting times become delays, vehicles find their trip", async () => {
  serve("stib");
  const [m, s, line] = await Promise.all([meta(), stops(), route(0)]);
  assert.deepEqual(["0010F", "20", "0470G", "0"].map(stopNumber), ["10", "20", "470", "0"]);
  // 08:04: the 08:00 is 2 min late (due 08:05 at stop 20, announced 08:07), the 08:10 on time at the first stop.
  const updates = stibUpdates(m, s, [line], { t: at(484), p: { 20: [["71", [180], "DELTA"], ["95", [60], "X"]], 10: [["71", [360], "DELTA"]] } });
  assert.deepEqual(updates.map(u => [u.trip.tripId, u.stops.map(x => [x.sequence, x.stopId, x.departure!.delay])]).sort(),
    [["gt:stibmivb:101-S", [[2, "gs:stibmivb:20", 120]]], ["gt:stibmivb:102-S", [[1, "gs:stibmivb:0010F", 0]]]]);
  const ids = ["gs:stibmivb:0010F", "gs:stibmivb:20", "gs:stibmivb:30"];
  const live = liveTimes(updates.find(u => u.trip.tripId.includes("101")), ids, [480, 485, 490], DAY, at(484) * 1000);
  // The last stop has no time of its own: the delay before it, as an estimate.
  assert.deepEqual(live.map(x => x && [x.minutes, !!x.carried]), [undefined, [487, false], [492, true]]);
  const [v, twin] = stibVehicles(m, { t: at(496), v: [["71", 50.81, 4.35, "20", "30"], ["71", 50.81, 4.35, "20", "30"]] });
  assert.notEqual(v.id, twin.id);
  assert.equal(v.trip.routeId, "gr:stibmivb:71");
  const p = tripOfVehicle(m, s, line, v, at(496));
  assert.deepEqual([p?.trip.id, p?.position, p?.date], ["102-S", 1, DAY]);
});

test("STIB: the vehicle closest to a stop is the first one announced there", async () => {
  serve("stib");
  const s = await stops(), stops3 = [0, 1, 2], now = at(482);
  const update = (trip: string, seconds: number, delay: number) => ({ trip: { tripId: trip, startDate: "20261207", routeId: "gr:stibmivb:71", canceled: false }, sparse: true,
    stops: [{ sequence: 2, stopId: "gs:stibmivb:20", skipped: false, noData: false, departure: { time: now + seconds, delay } }] });
  const vehicle = (id: string, f: number) => ({ id: `stib|71|10|30|${id}`, label: "", trip: { tripId: "", startDate: "", routeId: "gr:stibmivb:71", canceled: false },
    lat: s.lat[0] + f * (s.lat[1] - s.lat[0]), lon: s.lon[0] + f * (s.lon[1] - s.lon[0]) });
  const list = [vehicle("0", 0.1), vehicle("1", 0.8), vehicle("2", 0)];
  const delays = stibDelays(s, list, [{ stops: stops3 }], [update("b", 240, 180), update("a", 60, -60), update("c", 900, 600)], now);
  // The third is announced too far ahead to be the one of the vehicle: nothing is said of it.
  assert.deepEqual([...delays].sort(), [["stib|71|10|30|0", 180], ["stib|71|10|30|1", -60]]);
  assert.equal(stibDelays(s, [{ ...list[0], id: "stib|71|30|30|0" }], [{ stops: stops3 }], [update("a", 60, 0)], now).size, 0, "at the end of its line");
});

test("De Lijn: short trip ids, and vehicles between two stops", async () => {
  serve("delijn");
  const [m, s, line] = await Promise.all([meta(), stops(), route(0)]);
  const data = { t: at(482), u: [["2001_101", "20261207", 0, [[1, "101", -60, 60], [2, "102", 180, 0], [3, "103"]]], ["2001_102", "20261207", 1, []]] } as Parameters<typeof lijnUpdates>[1];
  assert.equal(fullTripId(m, m.routes[0], line.patterns[0].trips[0]), "gt:delijn:2001_101");
  const [first, second] = lijnUpdates(m, data);
  assert.deepEqual([first.trip.tripId, first.trip.routeId, second.trip.canceled], ["gt:delijn:2001_101", "gr:delijn:2001", true]);
  const live = liveTimes(first, ["gs:delijn:101", "gs:delijn:102", "gs:delijn:103"], [480, 485, 490], DAY, at(482) * 1000);
  assert.deepEqual(live.map(x => x && [x.minutes, x.skipped]), [[481, false], [485, false], [490, true]]);
  const [v, ...others] = lijnVehicles(m, s, data, at(483));
  assert.equal(others.length, 0);
  assert.deepEqual([+v.lat.toFixed(4), v.estimated, v.stopSequence, v.delay], [50.805, true, 2, 0]);
  assert.equal(lijnVehicles(m, s, data, at(490)).length, 0, "arrived");
  // Where it says it is, with the delay of its trip; too long ago is nowhere.
  const places = { id: 1, t: at(483), rows: [[2001, 101, 20261207, 508100, 43100, 0]], u: [], c: [] } as Parameters<typeof lijnPositions>[1];
  assert.equal(lijnPositions(m, places, at(487)).length, 0);
  assert.deepEqual(lijnPositions(m, places, at(483) + 15).map(x => [x.id, x.lat, x.estimated, x.delay, x.trip.tripId, x.trip.routeId]), [[v.id, 50.81, undefined, 0, "gt:delijn:2001_101", "gr:delijn:2001"]]);
});

test("De Lijn's vehicles: what the relay sends (server/networks/feeds.mjs) gives back what it had, change after change", async () => {
  const { placesSince } = await import(new URL("../../server/networks/feeds.mjs", import.meta.url).href);
  let seed = 7;
  const random = (n: number) => (seed = seed * 48271 % 2147483647) % n;
  const state = (id: number, before?: { rows: number[][] }) => {
    const rows = new Map((before?.rows ?? []).filter(() => random(10)).map(([l, n, d, y, x, late]) => [`${l},${n},${d}`, [l, n, d, y + random(9) - 4, x + random(9) - 4, random(3) ? late : random(2) ? null : random(9) - 3]]));
    for (let i = random(40); i >= 0; i--) { const [l, n, d] = [1 + random(30), random(300), 20261207 + Number(!random(9))]; rows.set(`${l},${n},${d}`, [l, n, d, 508000 + random(9000), 30000 + random(9000), random(5)]); }
    return { id, t: 1000 + id, rows: [...rows.values()].sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!) as number[][], u: id % 2 ? [["1_1", "20261207", 0, []]] : [], c: id % 3 ? [["2_2", "20261207"]] : [] };
  };
  const wire = (x: unknown) => JSON.parse(JSON.stringify(x));
  let relay = state(1), app = lijnPlaces(wire(placesSince(relay)));
  assert.deepEqual(app, relay);
  for (let id = 2; id < 60; id++) {
    const next = state(id, relay);
    app = lijnPlaces(wire(placesSince(next, relay)), app);
    assert.deepEqual(app, next);
    relay = next;
  }
  assert.equal(lijnPlaces(wire(placesSince(relay, relay)), app), app);
  assert.throws(() => lijnPlaces(wire(placesSince(state(61, relay), relay)), { ...app, id: 5 }), /another state/);
});

test("disruptions: in the language of the app, on the lines and stops of their network", async () => {
  serve("tec", "stib", "delijn");
  const [m, s] = await Promise.all([meta(), stops()]);
  const [a] = notices(m, s, "delijn", { t: 0, a: [{ h: { nl: "Werken" }, d: { nl: "Omleiding", fr: "Déviation" }, u: { nl: "https://www.delijn.be/nl/" }, l: ["2001"], s: ["102", "9"], from: 5 }] });
  assert.deepEqual([a.header, a.description, a.url, a.routes, a.stops, a.stopNames, a.periods, a.network],
    ["Werken", "Déviation", "https://www.delijn.be/nl/", ["gr:delijn:2001"], ["gs:delijn:102"], ["Korenmarkt"], [[5, 0]], "delijn"]);
  assert.deepEqual(notices(m, s, "stib", { t: 0, a: [{ h: { fr: "Travaux" }, d: {}, l: ["71"], s: ["10"] }] })[0].stops, ["gs:stibmivb:0010F"]);
});

test("a whole trip from its live times: the last delay goes on, nothing runs backwards", () => {
  const at = (minutes: number, delay: number) => ({ minutes, delay, cancelled: false, skipped: false });
  assert.equal(realTimes([480, 485, 490], [undefined, undefined, undefined]), undefined);
  assert.deepEqual([...(realTimes([480, 485, 490], [undefined, at(489, 240), undefined]) as { times: Int32Array }).times], [480, 489, 494]);
  assert.deepEqual([...(realTimes([480, 481, 490], [at(486, 360), at(481, 0), undefined]) as { times: Int32Array }).times], [486, 486, 490]);
  assert.deepEqual(realTimes([480, 485], [at(480, 0), { ...at(485, 0), skipped: true }]), { times: Int32Array.from([480, 485]), skipped: new Set([1]) });
  assert.equal(realTimes([480], [{ ...at(480, 0), cancelled: true }]), "cancelled");
});

test("journeys are made of the buses as they run: late, cancelled, not stopping", async () => {
  serve("delijn");
  const s = await stops(), place = (name: string) => placeFromPlace(s.placeName.indexOf(name));
  const [from, to] = [await place("Gent Sint-Pietersstation"), await place("Zuid")];
  const go = async (u?: NonNullable<LiveAnswers["lijn"]>["u"]) => {
    const now = Date.now;
    Date.now = () => at(482) * 1000;
    try {
      const list = await plan(from, to, DAY, 482, { live: u && { tec: [], buses: [], lijn: { t: at(482), u } } });
      return list.filter(j => j.legs.length).map(j => [j.legs[0].trip.id, j.depart, j.arrive, j.legs[0].depart]);
    } finally { Date.now = now; }
  };
  assert.deepEqual((await go())[0], ["102-385", 490, 500, 490]);
  // The 08:00, five minutes late, can still be caught; the leg keeps the time of the timetable.
  assert.deepEqual((await go([["2001_101", "20261207", 0, [[1, "101", 180, 300]]]]))[0], ["101-385", 485, 495, 480]);
  assert.deepEqual((await go([["2001_102", "20261207", 1, []]]))[0][0], "103-385");
  assert.deepEqual((await go([["2001_102", "20261207", 0, [[1, "101", 480, 0], [3, "103"]]]]))[0][0], "103-385");
});

test("a vehicle whose delay is known stands where the delay puts it", async () => {
  serve("delijn");
  const [m, s] = await Promise.all([meta(), stops()]);
  await route(0);
  const day = new DayTrips(m, DAY);
  await day.add([0]);
  const late = (id: string) => id.endsWith("_101") ? { times: Int32Array.from([485, 490, 495]) } : undefined;
  const at487 = day.at(s, 487.5 * 60, undefined, late);
  assert.deepEqual(at487.map(e => [e.trip, e.position, e.delay, +e.lat.toFixed(3)]), [["101-385", 0, 300, 50.805]]);
  // Past its time in the timetable, still on its way.
  assert.deepEqual(day.at(s, 493 * 60, undefined, late).map(e => [e.trip, e.position, e.delay]), [["101-385", 1, 300], ["102-385", 0, undefined]]);
  assert.deepEqual(day.at(s, 485.5 * 60, undefined, () => "cancelled"), []);
});

/** Changes with their chance of being missed, and the arrival by the next way on. */
const trip = (depart: number, arrive: number, changes: [chance: number, back?: number][] = [], walk = 0): Journey => ({
  legs: Array.from({ length: changes.length + 1 }, () => ({ trip: {} }) as Journey["legs"][0]), depart, arrive, walkStart: walk, walkEnd: 0, transferWalk: 0,
  transfers: changes.map(([, back]) => ({ walk: 0, meters: 0, wait: 5, back })), outlook: outlook(arrive, arrive, changes.map(c => c[0]), changes.map(c => c[1])),
});
/** The arrivals of the journeys shown, the one advised first. */
const shownFor = (...list: Journey[]) => sortJourneys(worthShowing(list), "best").map(j => j.arrive);

test("a bus the network says nothing of, seen by its GPS: its delay all the same", async () => {
  serve("delijn");
  const [m, s] = await Promise.all([meta(), stops()]);
  const { pattern, trip: run } = await route(0).then(r => ({ pattern: r.patterns[0], trip: r.patterns[0].trips[0] }));
  const [a, b] = pattern.stops, now = epochOf(DAY, run.times[0] + 6);
  const bus = (extra = {}): Vehicle => ({ id: "1", label: "", lat: s.lat[a], lon: s.lon[a], trip: { tripId: "", startDate: "20261207", routeId: "", canceled: false }, ...extra });
  const update = (stop: object): TripUpdate => ({ trip: { tripId: "", startDate: "20261207", routeId: "", canceled: false }, stops: [{ sequence: 1, stopId: fullStopId(m, s, a), skipped: false, noData: false, ...stop }] });
  const at = (u?: TripUpdate, v?: Vehicle) => tripLive(m, s, pattern.stops, run.times, DAY, u, v, now)[1];
  assert.ok(b !== undefined);
  assert.deepEqual([at(update({ noData: true }), bus())?.delay, at(update({ noData: true }), bus())?.gps], [360, true]);
  assert.equal(at(update({ departure: { delay: 120 } }), bus())?.delay, 120, "its own forecast comes first");
  assert.equal(at(update({ noData: true })), undefined);
  assert.equal(at(update({ noData: true }), bus({ estimated: true })), undefined, "a position worked out from the timetable says nothing");
});

test("what to expect of a journey: the ways on after a missed change count, each with its chance", () => {
  const near = (a: number, b: number, by = 0.5) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);
  near(outlook(600, 601, [], []).mean, 601, 0);
  near(outlook(600, 600, [0.5], [630]).mean, 615);
  near(outlook(600, 600, [0.5, 0.5], [620, 660]).mean, 600 + 0.5 * 20 + 0.25 * 60, 1);
  near(outlook(600, 600, [0.5], [undefined]).mean, 720, 3);
  near(outlook(600, 600, [0.5, 0.5], [620, 660]).miss, 0.75, 1e-9);
  near(outlook(600, 600, [0.5], [660], { chance: 0.2, back: 630 }).mean, 600 + 0.2 * 30 + 0.8 * 0.5 * 60, 1);
  near(outlook(600, 600, [0.5], [660], { chance: 0.2, back: 630 }).miss, 0.6, 1e-9);
  assert.equal(outlook(600, 600, [], [], { chance: 0 }).mean, 600, "the last bus, taken at its first stop");
  assert.ok(outlook(600, 600, [0.5], [580]).mean >= 600, "never sooner for having missed it");
});

test("a journey likely missed gives way to a surer one a little later", () => {
  // The first bus misses its connection 8 times in 10; the one 10 minutes after, 1 time in 10.
  assert.deepEqual(shownFor(trip(480, 520, [[0.8, 530]]), trip(490, 530, [[0.1, 540]])), [530]);
  assert.deepEqual(shownFor(trip(480, 520, [[0.8, 560]]), trip(480, 530, [[0.0, 560]])), [530]);
  // Nothing else to take: it stays.
  assert.deepEqual(shownFor(trip(480, 520, [[0.8, 640]])), [520]);
});

test("the next bus at the same change is not another journey, unless the first one is likely missed", () => {
  const start = { trip: { id: "a" }, date: DAY, from: 0 }, from = (j: Journey): Journey => ({ ...j, legs: [start as unknown as Journey["legs"][0], ...j.legs.slice(1)] });
  assert.deepEqual(shownFor(from(trip(480, 520, [[0.3, 535]])), from(trip(480, 535, [[0.02, 550]]))), [520]);
  assert.deepEqual(shownFor(from(trip(480, 520, [[0.8, 535]])), from(trip(480, 535, [[0.02, 550]]))), [535]);
});

test("being sure is not worth hours, nor many changes", () => {
  // Five hours more for 30 % less risk; the next bus is half an hour after.
  assert.deepEqual(shownFor(trip(480, 520, [[0.35, 550]]), trip(480, 820, [[0.05, 850]])), [520]);
  assert.deepEqual(shownFor(trip(480, 520, [[0.3, 550]]), trip(480, 522, Array.from({ length: 6 }, () => [0.01, 550] as [number, number]))), [520]);
  // A little risk with another bus soon after is better than waiting for a long time.
  assert.equal(shownFor(trip(480, 520, [[0.2, 530]]), trip(480, 545, [[0.02, 560]]))[0], 520);
  // The last bus: missing it costs the evening.
  assert.equal(shownFor(trip(1300, 1340, [[0.3, undefined]]), trip(1290, 1365, [[0.02, 1400]]))[0], 1365);
});

test("to arrive by a given time, the latest departure only if it is in time often enough", () => {
  const first = (by: number, ...list: Journey[]) => sortJourneys(list, "best", by)[0].depart;
  assert.equal(first(540, trip(490, 538, [[0.4, 570]]), trip(478, 526, [[0.05, 540]])), 478);
  assert.equal(first(540, trip(490, 530, [[0.4, 538]]), trip(470, 520, [[0.02, 530]])), 490);
  assert.equal(first(540, trip(490, 538, [[0.1, 550]]), trip(420, 460)), 490);
});

test("two hours longer on the way for the same arrival is never advised", () => {
  assert.equal(sortJourneys([trip(313, 721, [[0, 740]]), trip(429, 721, [[0.3, 740]])], "best")[0].depart, 429);
});

const ride = (board: number, alight: number, extra: Partial<Ride> = {}, ahead?: number): Ride =>
  ({ kind: "stib bus", period: "day", board: { at: board, since: 10, ahead }, alight: { at: alight, since: 10 + alight - board, ahead: ahead === undefined ? undefined : ahead + alight - board }, ...extra });

test("the measured lates: twenty values in order for every case", () => {
  const cases = (table: Record<string, number[][]>, kinds: string[], rows: number) => {
    assert.deepEqual(Object.keys(table).sort(), kinds.flatMap(k => ["day", "night", "peak"].map(p => `${k} ${p}`)).sort());
    for (const lists of Object.values(table)) {
      assert.equal(lists.length, rows);
      for (const list of lists) { assert.equal(list.length, 20); assert.deepEqual(list, [...list].sort((a, b) => a - b)); }
    }
  };
  const kinds = ["tec bus", "stib metro", "stib tram", "stib bus", "delijn tram", "delijn bus"];
  cases(USUAL, kinds, 4); cases(RIDE, kinds, 5); cases(FORECAST, ["tec", "stib", "delijn"], 4);
});

test("the chance of missing a change: less with time to spare, more far ahead and at rush hour", () => {
  const chance = (spare: number, ahead?: number, extra: Partial<Ride> = {}) =>
    journeyRisk([ride(580, 600, extra, ahead === undefined ? undefined : ahead - 20), ride(602 + spare, 610 + spare, extra, ahead)], [2]).total;
  for (const kind of ["tec bus", "stib metro", "delijn tram"]) for (const ahead of [2, 10, 20, undefined]) {
    for (let spare = -5; spare < 15; spare++) assert.ok(chance(spare, ahead, { kind }) >= chance(spare + 1, ahead, { kind }) - 1e-9);
  }
  assert.ok(chance(1, 2) < chance(1, 40));
  assert.ok(chance(4, undefined, { period: "peak" }) > chance(4, undefined, { period: "night" }));
  assert.ok(chance(3, undefined, { kind: "stib metro" }) < chance(3, undefined, { kind: "tec bus" }));
  assert.ok(chance(-20, 2) > 0.95);
  assert.equal(chance(3, undefined, { kind: "tec metro" }), chance(3, undefined, { kind: "tec bus" }), "not measured apart");
  assert.deepEqual([0.9, 0.5, 0.26, 0.1, 0.01].map(oneIn), [2, 2, 4, 10, 10]);
});

test("the risks of a whole journey add up, and lates are carried from vehicle to vehicle", () => {
  assert.deepEqual((({ changes, total }) => ({ changes, total }))(journeyRisk([ride(500, 520)], [])), { changes: [], total: 0 });
  const legs = [ride(500, 520), ride(523, 543), ride(546, 566)], all = journeyRisk(legs, [0, 0]);
  assert.equal(all.changes.length, 2);
  assert.ok(Math.abs(all.total - (1 - (1 - all.changes[0]) * (1 - all.changes[1]))) < 1e-12);
  assert.ok(all.total > Math.max(...all.changes));
  // Hardly any time for the first change: caught, the second vehicle was late, and gets off late.
  const tight = journeyRisk([ride(500, 524), ...legs.slice(1)], [0, 0]);
  assert.ok(tight.changes[1] > all.changes[1]);
  // Impossible, and still a number for what follows.
  const never = journeyRisk([ride(500, 700), ...legs.slice(1)], [0, 0]);
  assert.equal(never.total, 1);
  assert.ok(never.changes.every(x => x >= 0 && x <= 1));
});

test("rush hours, evenings and week-ends", () => {
  assert.deepEqual([["2026-12-07", 480], ["2026-12-07", 720], ["2026-12-07", 1000], ["2026-12-07", 1230], ["2026-12-05", 480], ["2026-12-04", 1445]].map(([d, t]) => periodOf(d as string, t as number)),
    ["peak", "day", "peak", "night", "day", "day"]);
});

test("a change is worth a warning by its chance, and by what missing it costs", () => {
  const risk = (chance: number, broken = false) => ({ chance, broken });
  assert.equal(isRisky(risk(0.3), 5), true);
  assert.equal(isRisky(risk(0.5), 1), false, "another one arrives just after");
  assert.equal(isRisky(risk(0.5), undefined), true);
  assert.equal(isRisky(risk(0.12), 10), false);
  assert.equal(isRisky(risk(0.12), 45), true);
  assert.equal(isRisky(risk(0.12), Infinity), true, "the last one of the day");
  assert.equal(isRisky(risk(0.12), undefined), false, "not looked up yet");
  assert.equal(isRisky(risk(0.05), Infinity), false);
  assert.equal(isRisky(risk(0, true), undefined), true);
});

test("the vehicle after the one of a leg, or none", async () => {
  serve("delijn");
  const [m, s] = await Promise.all([meta(), stops()]);
  const [from, to] = [await placeFromPlace(s.placeName.indexOf("Gent Sint-Pietersstation")), await placeFromPlace(s.placeName.indexOf("Zuid"))];
  const legs = (await plan(from, to, DAY, 482)).filter(j => j.legs.length).map(j => j.legs[0]);
  assert.deepEqual(await nextAfter(m, s, legs[0], DAY), { depart: 500, arrive: 510, lost: 10 });
  assert.equal(await nextAfter(m, s, legs.find(l => l.depart === 510)!, DAY), null, "08:30 is the last one");
});

test("first bus 30 minutes late: the way on leaves after the traveller gets to the change", async () => {
  serve("delijn");
  const [m, s] = await Promise.all([meta(), stops()]);
  const [from, to] = [await placeFromPlace(s.placeName.indexOf("Gent Sint-Pietersstation")), await placeFromPlace(s.placeName.indexOf("Zuid"))];
  // Vehicles leave the change at 08:00, 08:10, 08:20 and 08:30; the one planned is that of 08:00.
  const second = (await plan(from, to, DAY, 470)).map(j => j.legs[0]).find(l => l?.depart === 480)!;
  const first = { ...second, depart: 460, arrive: 475 }, transfers = [{ walk: 2, meters: 100, wait: 3, back: 500, backBy: 490 }];
  const there = (late: number) => changeRisks({ legs: [first, second], transfers },
    [{ dep: { minutes: 460 + late }, arr: { minutes: 475 + late } }, {}], DAY, 0, epochOf(DAY, 455)).changes[0];
  const late = there(30);
  assert.equal(late.broken, true);
  assert.ok(late.there >= 507 && late.there <= 510, `08:27, or a little later: ${late.there}`);
  assert.deepEqual(await nextAfter(m, s, second, DAY, late.there), { depart: 510, arrive: 520, lost: 30 }, "neither 08:10 nor 08:20, already gone");
  assert.equal(await nextAfter(m, s, second, DAY, there(40).there), null, "the last one has gone too");
  // The other way on, found at the search, had to be taken by 08:10.
  assert.equal(backFrom(transfers[0], late.there), undefined);
  assert.equal(backFrom(transfers[0], 490), 500, "just in time");
  // On time, the very next one, as before.
  assert.equal((await nextAfter(m, s, second, DAY, there(0).there))?.depart, 490);
});

const NOON = "2026-12-10", noon = epochOf(NOON, 720);
/** A bus leaving at 12:20 by the timetable, first stop of its trip or half an hour later. */
const firstLeg = (net: string, since = 0) => ({ route: { net, type: 3 }, trip: { times: [740 - since, 740, 760] }, from: 1, to: 2, depart: 740, arrive: 760, shift: 0 }) as unknown as Leg;
const liveAt = (dep: number) => ({ dep: { minutes: dep }, arr: { minutes: dep + 20 } });

test("a late bus may make up its delay: the stop is to be reached before, never before the timetable", () => {
  const ready = (net: string, dep: number, now = noon, walk = 0) => Math.round(readyAt(firstLeg(net), liveAt(dep), NOON, walk, now));
  assert.equal(ready("tec", 750), 744, "half an hour ahead: six minutes");
  assert.equal(ready("tec", 748), 744, "28 minutes ahead: four");
  assert.equal(ready("tec", 742), 740, "not before the timetable");
  assert.equal(ready("delijn", 750, epochOf(NOON, 746)), 749, "about to come: one minute");
  assert.equal(ready("stib", 750), 740, "the timetable for the STIB");
  assert.equal(ready("stib", 750, epochOf(NOON, 743), 4), 747, "no sooner than one can walk there");
  assert.equal(ready("tec", 737), 737, "early: at once");
  assert.equal(readyAt(firstLeg("tec"), {}, NOON, 0, noon), 740);
});

test("the first vehicle is part of the risk of a journey, a direct one too", () => {
  const start = firstRisk(firstLeg("delijn", 40), {}, NOON, 0, noon);
  assert.ok(start > 0 && start <= 0.2, `${start}`);
  assert.ok(firstRisk(firstLeg("delijn"), {}, NOON, 0, noon) <= start, "surer at the start of the line");
  assert.ok(firstRisk(firstLeg("delijn", 40), {}, NOON, 0, epochOf(NOON, 739)) > start, "just looked up: it may be gone");
  assert.equal(firstRisk(firstLeg("delijn", 40), {}, NOON, 0, epochOf(NOON, 900)), start, "in the past: as any other day");
  const direct = { legs: [firstLeg("delijn", 40)], transfers: [], walkStart: 0 };
  assert.ok(Math.abs(changeRisks(direct, [{}], NOON, 0, noon).total - start) < 1e-9);
  assert.equal(changeRisks(direct, [{}], NOON, 1, noon).total, 0, "behind the traveller");
});
