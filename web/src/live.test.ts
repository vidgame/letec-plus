// The live data of the STIB and De Lijn, matched with a small timetable (live.ts), and the choice of networks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fullTripId, meta, newerVersion, route, searchPlaces, searchText, setDataBase, stops, version } from "./data.ts";
import { lijnUpdates, lijnVehicles, notices, pair, stibUpdates, stibVehicles, stopNumber, tripOfVehicle } from "./live.ts";
import { DayTrips } from "./estimates.ts";
import { chosenNetworks, networkOfId, runsAround } from "./networks.ts";
import { realTimes, type LiveAnswers } from "./ontime.ts";
import { placeFromPlace, plan, sortJourneys, type Journey } from "./planner.ts";
import { liveTimes } from "./realtime.ts";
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

test("the journey advised leaves time to change, unless that costs too much", () => {
  const journey = (arrive: number, wait: number): Journey => ({ legs: [], depart: 480, arrive, walkStart: 0, walkEnd: 0, transferWalk: 0, transfers: [{ walk: 0, meters: 0, wait }] });
  const best = (...list: Journey[]) => sortJourneys(list, "best")[0].arrive;
  assert.equal(best(journey(520, 1), journey(526, 7)), 526);
  assert.equal(best(journey(520, 1), journey(530, 11)), 520);
  assert.equal(best(journey(520, 5), journey(521, 20)), 520);
});
