// Unit tests of the pure helpers (time, search, distances, journeys, favourites, follow-up steps, live times).
// Run with: npm test.
import assert from "node:assert/strict";
import { test } from "node:test";

// A minimal localStorage for the favourites, before anything reads it.
const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
  clear: () => store.clear(),
};

const { addDays, brusselsNow, clock, compactDate, daysBetween, epochOf } = await import("./time.ts");
const { calendarRange, directions, distanceMeters, fold, nearby, placeCentre, runs, searchPlaces, serviceDays } = await import("./data.ts");
const { dominantOnly, journeyKey, journeyMargin, journeyWalk, saveJourney, sortJourneys, walkMinutes } = await import("./planner.ts");
const fav = await import("./favourites.ts");
const { stepsOf } = await import("./follow.ts");
const { liveTimes, updateKey } = await import("./realtime.ts");
const { gpsLive } = await import("./gps.ts");
const { searchAddresses } = await import("./places.ts");

type Journey = import("./planner.ts").Journey;
type Stops = import("./data.ts").Stops;

// ---------------------------------------------------------------- time
test("dates: day differences, leap years and compact form", () => {
  assert.equal(daysBetween("2026-01-01", "2026-12-31"), 364);
  assert.equal(daysBetween("2024-02-28", "2024-03-01"), 2);
  assert.equal(daysBetween("2026-03-29", "2026-03-30"), 1, "no 23-hour day in calendar arithmetic");
  assert.equal(daysBetween("2026-12-31", "2026-01-01"), -364);
  assert.equal(addDays("2024-02-28", 1), "2024-02-29");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(compactDate("2026-12-07"), "20261207");
});

test("clock wraps past midnight and before it", () => {
  assert.equal(clock(0), "00:00");
  assert.equal(clock(1439), "23:59");
  assert.equal(clock(1440 + 61), "01:01");
  assert.equal(clock(-1), "23:59");
  assert.equal(clock(59.6), "01:00", "rounded to the minute");
});

test("service-day times follow daylight saving changes", () => {
  // Spring forward (29 March 2026): GTFS times count from noon minus 12 h, so 08:00 is at UTC+2.
  assert.equal(new Date(epochOf("2026-03-29", 8 * 60)).toISOString(), "2026-03-29T06:00:00.000Z");
  // Fall back (25 October 2026): 08:00 is at UTC+1.
  assert.equal(new Date(epochOf("2026-10-25", 8 * 60)).toISOString(), "2026-10-25T07:00:00.000Z");
  assert.equal(epochOf("2026-12-07", 24 * 60), epochOf("2026-12-08", 0));
  assert.deepEqual(brusselsNow(Date.parse("2026-07-01T21:59:30Z")), { date: "2026-07-01", minutes: 23 * 60 + 59, seconds: 86370 });
});

// ---------------------------------------------------------------- search and distances
const stopsFixture = (): Stops => ({
  id: ["s0", "s1", "s2", "s3"],
  name: ["Charleroi Gare du Sud A", "Charleroi Gare du Sud B", "Namur Gare", "Gosselies Place"],
  lat: Float64Array.from([50.4040, 50.4042, 50.4690, 50.4700]),
  lon: Float64Array.from([4.4380, 4.4384, 4.8620, 4.4330]),
  routes: [[0], [1], [2], [0]],
  place: Int32Array.from([0, 0, 1, 2]),
  placeName: ["Charleroi Gare du Sud", "Namur Gare", "Gosselies Place"],
  placeStops: [[0, 1], [2], [3]],
  placeSearch: ["charleroi gare du sud", "namur gare", "gosselies place"],
});

test("fold removes accents, case and punctuation", () => {
  assert.equal(fold("Liège-Guillemins"), "liege guillemins");
  assert.equal(fold("  ÉCOLE   d'Été  "), "ecole d ete");
  assert.equal(fold("Ça-va?"), "ca va");
  assert.equal(fold("---"), "");
});

test("distances are close to the real ones and symmetric", () => {
  const d = distanceMeters(50.4040, 4.4380, 50.4690, 4.8620); // Charleroi → Namur, about 31 km
  assert.ok(d > 30_000 && d < 32_000, String(d));
  assert.equal(distanceMeters(50, 4, 50, 4), 0);
  assert.ok(Math.abs(distanceMeters(50, 4, 50.001, 4) - 111.2) < 1);
  assert.ok(Math.abs(d - distanceMeters(50.4690, 4.8620, 50.4040, 4.4380)) < 1e-6);
});

test("nearby stops are sorted and limited by the radius", () => {
  const s = stopsFixture();
  const near = nearby(s, 50.4041, 4.4381, 100);
  assert.deepEqual(near.map(n => n.stop), [0, 1]);
  assert.ok(near[0].meters <= near[1].meters);
  assert.deepEqual(nearby(s, 50.4041, 4.4381, 1), []);
  assert.equal(nearby(s, 50.4041, 4.4381, 10_000).length, 3, "Gosselies is 7 km away, Namur 30 km");
});

test("place search needs every word and ranks names starting with the query first", () => {
  const s = stopsFixture();
  assert.deepEqual(searchPlaces(s, "gare"), [0, 1], "neither starts with the word: the place with more stops first");
  assert.deepEqual(searchPlaces(s, "Charleroi gare"), [0]);
  assert.deepEqual(searchPlaces(s, "gare zzz"), []);
  assert.deepEqual(searchPlaces(s, "   "), []);
  assert.deepEqual(searchPlaces(s, "namur"), [1]);
  assert.deepEqual(searchPlaces(s, "sud"), [0]);
  assert.deepEqual(searchPlaces(s, "GOSSELIES"), [2]);
  assert.equal(searchPlaces(s, "a", 1).length, 1, "limit");
});

test("a place's centre is the mean of its stops", () => {
  const [lat, lon] = placeCentre(stopsFixture(), 0);
  assert.ok(Math.abs(lat - 50.4041) < 1e-9 && Math.abs(lon - 4.4382) < 1e-9);
});

// ---------------------------------------------------------------- calendar
const metaFixture = (services: string[]) => ({ published: "", day0: "2026-12-01", networks: [], services, routes: [] });

test("services run only on their days, never before day0 or past the calendar", () => {
  const m = metaFixture(["0110", "1"]);
  assert.equal(runs(m, 0, "2026-12-01"), false);
  assert.equal(runs(m, 0, "2026-12-02"), true);
  assert.equal(runs(m, 0, "2026-12-04"), false);
  assert.equal(runs(m, 0, "2026-12-10"), false, "past the end");
  assert.equal(runs(m, 1, "2026-11-30"), false, "before day0");
  assert.equal(runs(m, 9, "2026-12-01"), false, "unknown service");
});

test("calendar range spans the first and last running day", () => {
  assert.deepEqual(calendarRange(metaFixture(["0011", "0100000"])), { first: "2026-12-02", last: "2026-12-04" });
  assert.deepEqual(calendarRange(metaFixture(["000"])), { first: "2026-12-01", last: "2026-12-01" });
});

test("late-night searches also look at the previous service day", () => {
  assert.deepEqual(serviceDays("2026-12-07", 5 * 60), [{ date: "2026-12-07", shift: 0 }, { date: "2026-12-06", shift: 1440 }]);
  assert.deepEqual(serviceDays("2026-12-07", 6 * 60), [{ date: "2026-12-07", shift: 0 }]);
});

// ---------------------------------------------------------------- journeys
const leg = (trip: string, depart: number, arrive: number, from = 0, to = 1) => ({
  route: { index: 0, short: "1", long: "", color: "#000", text: "#fff", type: 3, id: "r" },
  pattern: { index: 0, route: 0, stops: Int32Array.from([0, 2, 3]), headsign: "", direction: 0, trips: [] },
  trip: { id: trip, service: 0, times: Int32Array.from([depart, arrive, arrive + 10]) },
  date: "2026-12-07", shift: 0, from, to, depart, arrive,
});
const journey = (depart: number, arrive: number, opts: Partial<Journey> & { waits?: number[]; walks?: number[] } = {}): Journey => {
  const waits = opts.waits ?? [];
  const transfers = waits.map((wait, i) => ({ wait, walk: opts.walks?.[i] ?? 0, meters: (opts.walks?.[i] ?? 0) * 75 }));
  const legs = opts.legs ?? Array.from({ length: waits.length + 1 }, (_, i) => leg(`t${depart}-${i}`, depart, arrive));
  return { legs, depart, arrive, walkStart: opts.walkStart ?? 0, walkEnd: opts.walkEnd ?? 0, transfers,
    transferWalk: transfers.reduce((a, t) => a + t.walk, 0) };
};

test("walking minutes round up", () => {
  assert.equal(walkMinutes(0), 0);
  assert.equal(walkMinutes(1), 1);
  assert.equal(walkMinutes(75), 1);
  assert.equal(walkMinutes(76), 2);
});

test("journey walk, margin and key", () => {
  const j = journey(600, 660, { walkStart: 3, walkEnd: 4, waits: [5, 2], walks: [1, 0] });
  assert.equal(journeyWalk(j), 8);
  assert.equal(journeyMargin(j), 2);
  assert.equal(journeyMargin(journey(600, 660)), Infinity);
  assert.equal(journeyKey(journey(600, 660, { legs: [] })), "walk:600");
  assert.equal(journeyKey(journey(600, 660)), "t600-0:2026-12-07:0:1");
});

test("dominated journeys are dropped, different trade-offs are kept", () => {
  const fast = journey(600, 640);
  const slower = journey(600, 650);           // same departure, later arrival: dominated
  const later = journey(610, 650);            // leaves later: kept
  const direct = journey(590, 645);           // no change either, but leaves earlier and arrives later than fast
  const change = journey(605, 635, { waits: [3] }); // arrives earliest but with a change: kept
  const kept = dominantOnly([fast, slower, later, direct, change]);
  assert.ok(kept.includes(fast) && kept.includes(later) && kept.includes(change));
  assert.ok(!kept.includes(slower));
  assert.ok(!kept.includes(direct));
  assert.deepEqual(dominantOnly([]), []);
});

test("journeys sort by each criterion without changing the input", () => {
  const a = journey(600, 650);
  const b = journey(605, 640, { waits: [5] });
  const c = journey(590, 660, { walkStart: 15 });
  const list = [a, b, c];
  assert.deepEqual(sortJourneys(list, "arrival"), [b, a, c]);
  assert.deepEqual(sortJourneys(list, "transfers"), [a, c, b]);
  assert.deepEqual(sortJourneys(list, "walk"), [b, a, c]);
  assert.deepEqual(sortJourneys(list, "margin"), [a, c, b]);
  assert.deepEqual(sortJourneys(list, "best"), [b, a, c], "10 minutes earlier is worth a change (5 minutes)");
  const close = journey(605, 647, { waits: [1] });
  assert.deepEqual(sortJourneys([a, close], "best"), [a, close], "3 minutes earlier is not");
  assert.deepEqual(sortJourneys(list, "arrival", 700), [b, a, c], "arrive-by: latest departure first");
  assert.deepEqual(list, [a, b, c]);
});

test("a saved journey keeps indexes and trip ids only", () => {
  const saved = saveJourney(journey(600, 650, { waits: [4], walkStart: 2 }), "v42");
  assert.equal(saved.v, "v42");
  assert.equal(saved.legs.length, 2);
  assert.deepEqual(saved.legs[0], { r: 0, p: 0, t: "t600-0", d: "2026-12-07", s: 0, f: 0, to: 1 });
  assert.equal(JSON.parse(JSON.stringify(saved)).walkStart, 2);
});

// ---------------------------------------------------------------- follow-up steps
test("follow-up steps: walk, board, ride, change on foot, walk to the destination, arrive", () => {
  const s = stopsFixture();
  const to = { label: "Maison", lat: 50.47, lon: 4.86 };
  const j = journey(600, 650, { walkStart: 3, walkEnd: 5, waits: [2, 4], walks: [0, 3] });
  const kinds = stepsOf(s, j, to).map(x => x.kind + (x.kind === "walk" ? `:${x.leg}:${x.minutes}` : ""));
  assert.deepEqual(kinds, ["walk:0:3", "board", "ride", "board", "ride", "walk:2:3", "board", "ride", "walk:-1:5", "arrive"]);
  const walkOnly = stepsOf(s, journey(600, 610, { legs: [], walkStart: 10 }), to);
  assert.deepEqual(walkOnly.map(x => x.kind), ["walk", "arrive"]);
  assert.equal(stepsOf(s, journey(600, 650), to).at(-2)?.kind, "ride", "no final walk when the stop is the destination");
});

// ---------------------------------------------------------------- favourites
test("favourite lines and journeys toggle and survive bad stored data", () => {
  store.clear();
  assert.equal(fav.toggleFavouriteLine({ routeId: "r1", short: "1" }), true);
  assert.equal(fav.toggleFavouriteLine({ routeId: "r2", short: "2" }), true);
  assert.deepEqual(fav.favouriteLines().map(l => l.routeId), ["r2", "r1"], "newest first");
  assert.equal(fav.toggleFavouriteLine({ routeId: "r1", short: "1" }), false);
  assert.deepEqual(fav.favouriteLines().map(l => l.routeId), ["r2"]);

  // A new edition of a line's timetable changes its id: the favourite follows, once.
  fav.toggleFavouriteLine({ routeId: "r2-1", short: "2" });
  fav.renewFavouriteLines(id => id === "r2-1" ? "r2" : undefined);
  assert.deepEqual(fav.favouriteLines(), [{ routeId: "r2", short: "2" }]);

  const j = { from: { label: "A", ref: { kind: "stop" as const, stopId: "s0" } }, to: { label: "B", ref: { kind: "point" as const, lat: 50.4, lon: 4.4 } } };
  assert.equal(fav.toggleFavouriteJourney(j), true);
  assert.equal(fav.isFavouriteJourney({ ...j, to: { label: "autre nom", ref: { kind: "point", lat: 50.40001, lon: 4.40001 } } }), true, "same point within 1e-4°");
  assert.equal(fav.isFavouriteJourney({ ...j, to: { label: "B", ref: { kind: "point", lat: 50.41, lon: 4.4 } } }), false);
  assert.equal(fav.toggleFavouriteJourney(j), false);
  for (let i = 0; i < 40; i++) fav.toggleFavouriteJourney({ ...j, from: { label: `A${i}`, ref: { kind: "stop", stopId: `s${i}` } } });
  assert.equal(fav.favouriteJourneys().length, 30, "at most 30 journeys");
  fav.removeFavouriteJourney(0);
  assert.equal(fav.favouriteJourneys()[0].from.label, "A38");

  store.set("letec.favs", "{pas du json");
  assert.deepEqual(fav.favouriteStops(), []);
  store.set("letec.favs", JSON.stringify([{ stopId: "ok", name: "x" }, { stopId: 3 }, null]));
  assert.deepEqual(fav.favouriteStops(), [{ stopId: "ok", name: "x" }]);
  store.set("letec.favTrips", JSON.stringify([{ from: { label: "A", ref: { kind: "point", lat: "x", lon: 1 } }, to: j.to }]));
  assert.deepEqual(fav.favouriteJourneys(), [], "invalid reference dropped");
});

test("follow-up settings default to on and the detailed map to off", () => {
  store.clear();
  assert.deepEqual(fav.followSettings(), { alerts: true, automatic: true });
  fav.saveFollowSettings({ alerts: false, automatic: true });
  assert.deepEqual(fav.followSettings(), { alerts: false, automatic: true });
  store.set("letec.followSettings", "corrompu");
  assert.deepEqual(fav.followSettings(), { alerts: true, automatic: true });
  assert.equal(fav.detailedMap(), false);
  fav.setDetailedMap(true);
  assert.equal(fav.detailedMap(), true);
});

// ---------------------------------------------------------------- live times
const trip = { tripId: "t1", startDate: "20261207", routeId: "r", canceled: false };

test("live times: no update, cancelled trip, skipped stop and missing data", () => {
  const ids = ["a", "b", "c"], times = [600, 610, 620];
  assert.deepEqual(liveTimes(undefined, ids, times, "2026-12-07"), [undefined, undefined, undefined]);
  const cancelled = liveTimes({ trip: { ...trip, canceled: true }, stops: [] }, ids, times, "2026-12-07");
  assert.ok(cancelled.every(l => l?.cancelled));
  const live = liveTimes({ trip, stops: [
    { sequence: 1, stopId: "a", skipped: false, noData: false, departure: { delay: 120 } },
    { sequence: 2, stopId: "b", skipped: true, noData: false },
    { sequence: 3, stopId: "c", skipped: false, noData: true },
  ] }, ids, times, "2026-12-07");
  assert.deepEqual(live[0], { minutes: 602, delay: 120, cancelled: false, skipped: false });
  assert.equal(live[1]?.skipped, true);
  assert.equal(live[2], undefined);
});

test("live times: the delay at the last stop served is carried over the stops without data, while recent", () => {
  const ids = ["a", "b", "c", "d"], times = [600, 610, 620, 630], date = "2026-12-07";
  const update = (delay: number) => ({ trip, delay: -600, stops: [
    { sequence: 1, stopId: "a", skipped: false, noData: true },
    { sequence: 2, stopId: "b", skipped: false, noData: false, departure: { delay } },
    { sequence: 3, stopId: "c", skipped: true, noData: false },
    { sequence: 4, stopId: "d", skipped: false, noData: true },
  ] });
  const live = liveTimes(update(360), ids, times, date, epochOf(date, 626)); // served at 616, 10 minutes ago
  assert.equal(live[0], undefined, "nothing known before the first stop served");
  assert.deepEqual(live[1], { minutes: 616, delay: 360, cancelled: false, skipped: false });
  assert.equal(live[2]?.skipped, true);
  assert.deepEqual(live[3], { minutes: 636, delay: 360, cancelled: false, skipped: false, carried: true });
  assert.equal(liveTimes(update(360), ids, times, date, epochOf(date, 627))[3], undefined, "too old to say anything");
  assert.equal(liveTimes(update(-300), ids, times, date, epochOf(date, 610))[3]?.delay, -120, "an early bus waits");
});

test("live times: absolute times become delays, and the trip-wide delay fills gaps", () => {
  const date = "2026-12-07", times = [600, 610];
  const at = epochOf(date, 610) / 1000 - 30;
  const live = liveTimes({ trip, delay: 60, stops: [{ stopId: "b", skipped: false, noData: false, arrival: { time: at } }] }, ["a", "b"], times, date);
  assert.equal(live[0]?.delay, 60);
  assert.equal(live[1]?.delay, -30);
  assert.equal(updateKey("t1", date), "t1|20261207");
});

test("GPS estimate: delay carried to the stops ahead, ignored when stale or far away", () => {
  const s = { lat: Float64Array.from([50.0, 50.01, 50.02]), lon: Float64Array.from([4.0, 4.0, 4.0]) };
  const date = "2026-12-07", times = [600, 610, 620];
  const now = epochOf(date, 608); // halfway between stops 0 and 1 is due at 605: 3 minutes late
  const v = { id: "v", label: "", trip, lat: 50.005, lon: 4.0, timestamp: now / 1000 };
  const live = gpsLive(s, [0, 1, 2], times, date, v, now);
  assert.equal(live[0], undefined);
  assert.deepEqual(live[1], { minutes: 613, delay: 180, cancelled: false, skipped: false, gps: true });
  assert.equal(live[2]?.minutes, 623);
  assert.ok(gpsLive(s, [0, 1, 2], times, date, { ...v, timestamp: now / 1000 - 301 }, now).every(x => x === undefined), "stale position");
  assert.ok(gpsLive(s, [0, 1, 2], times, date, { ...v, lon: 4.1 }, now).every(x => x === undefined), "bus 7 km off the route");
  assert.ok(gpsLive(s, [0, 1, 2], times, date, v, epochOf(date, 720)).every(x => x === undefined), "hours late: another trip");
  assert.ok(gpsLive(s, [0, 1, 2], times, date, undefined, now).every(x => x === undefined));
});

// ---------------------------------------------------------------- address search
test("address search keeps places inside Belgium's box, deduplicates and caches", async () => {
  let calls = 0, lastUrl = "";
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    calls++; lastUrl = url;
    return new Response(JSON.stringify({ features: [
      { geometry: { coordinates: [4.44, 50.41] }, properties: { name: "Rue de la Montagne", street: "Rue de la Montagne", housenumber: "12", postcode: "6000", city: "Charleroi", country: "Belgique" } },
      { geometry: { coordinates: [4.44, 50.41] }, properties: { name: "Rue de la Montagne" } },
      { geometry: { coordinates: [2.35, 48.85] }, properties: { name: "Paris" } },
      { geometry: { coordinates: [4.5, 50.5] }, properties: {} },
      { geometry: {}, properties: { name: "Sans position" } },
    ] }), { status: 200 });
  }) as typeof fetch;
  try {
    assert.deepEqual(await searchAddresses("ab"), [], "fewer than 3 characters: no request");
    assert.equal(calls, 0);
    const found = await searchAddresses("  Montagne ");
    assert.equal(found.length, 1);
    assert.equal(found[0].address, "Rue de la Montagne 12 · 6000 Charleroi · Belgique");
    assert.ok(lastUrl.includes("q=Montagne&") && lastUrl.includes("bbox="));
    await searchAddresses("montagne");
    assert.equal(calls, 1, "cached, case-insensitive");
    globalThis.fetch = (async () => new Response("", { status: 503 })) as typeof fetch;
    await assert.rejects(searchAddresses("autre chose"), /Photon 503/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a direction of a line gathers its short trips, under the name of the usual one", () => {
  const pattern = (index: number, direction: number, headsign: string, trips: number) =>
    ({ index, route: 0, stops: Int32Array.of(1, 2), headsign, direction, trips: Array.from({ length: trips }, () => ({}) as never) });
  const ways = directions([pattern(0, 1, "GENAPPE", 34), pattern(1, 0, "JUMET", 122), pattern(2, 1, "BRUXELLES", 128)]);
  assert.deepEqual(ways.map(w => [w.main.headsign, w.patterns.map(p => p.index)]), [["JUMET", [1]], ["BRUXELLES", [0, 2]]]);
});

// ---------------------------------------------------------------- vehicles without GPS
test("a GPS position replaces the timetable estimate of the same vehicle only", async () => {
  const { withoutLive } = await import("./estimates.ts");
  const at = (tripId: string, routeId: string, lat = 50.4, date = "2026-12-14") => ({ tripId, routeId, date, lat, lon: 4.44 });
  const bus = (tripId: string, routeId: string, lat = 50.4, startDate = "20261214") =>
    ({ id: "v", label: "", trip: { tripId, startDate, routeId, canceled: false }, lat, lon: 4.44 });
  const all = [at("a", "1"), at("b", "1", 50.42), at("c", "2")];
  const left = (live: ReturnType<typeof bus>[]) => withoutLive(all, live).map(e => e.tripId).join("");
  assert.equal(left([]), "abc", "no GPS at all: every estimate stays");
  assert.equal(left([bus("a", "1")]), "bc", "only its own trip, not the line's others");
  assert.equal(left([bus("a", "1", 50.4, "")]), "bc", "a feed without service day still matches");
  assert.equal(left([bus("a", "1", 50.6, "20261213")]), "abc", "the same trip of the day before is another vehicle");
  assert.equal(left([bus("", "1")]), "c", "a position without trip hides its line");
  assert.equal(left([bus("unknown", "1")]), "bc", "a trip missing from the timetable hides the estimate within 500 m");
  assert.equal(left([bus("unknown", "2", 50.42)]), "abc", "but not those of other lines, nor farther ones");
});

// ---------------------------------------------------------------- vehicles from afar
test("vehicles from afar: enough room between them, and a choice that holds while zooming and moving", async () => {
  const { ALL_ZOOM, drawnFrom, roomFor, tierOf, ZOOMS } = await import("./crowd.ts");
  // A made-up crowd around Charleroi, one in five with a live position.
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const list = Array.from({ length: 600 }, (_, i) => ({ id: `v${i}`, lat: 50.4 + (random() - 0.5) * 0.6, lon: 4.44 + (random() - 0.5) * 0.9, tier: i % 5 ? 3 : 2, trips: i % 7 * 20, line: String(i % 7 * 20) }));
  const from = drawnFrom(list);
  assert.equal(from.size, list.length);
  const at = (zoom: number) => list.filter(v => from.get(v.id)! <= zoom);
  const apart = (a: typeof list[0], b: typeof list[0], zoom: number) => {
    const world = 512 * 2 ** zoom, y = (v: typeof a) => Math.asinh(Math.tan(v.lat * Math.PI / 180)) / (2 * Math.PI);
    const [width, height] = roomFor(a, b, zoom);
    return Math.abs(a.lon - b.lon) / 360 * world >= width - 0.01 || Math.abs(y(a) - y(b)) * world >= height - 0.01;
  };
  const alone = drawnFrom(list.filter(v => v.tier === 2));
  assert.ok(list.every(v => v.tier !== 2 || alone.get(v.id) === from.get(v.id)), "estimates never hold a live position back");
  for (const zoom of ZOOMS) {
    const seen = at(zoom);
    assert.ok(seen.every((a, i) => seen.every((b, j) => j <= i || apart(a, b, zoom))), `room at zoom ${zoom}`);
    // And none left out that had room: a live one that waits touches one that is drawn.
    assert.ok(list.every(v => v.tier !== 2 || seen.includes(v) || seen.some(o => o.tier === 2 && !apart(v, o, zoom))), `room used at zoom ${zoom}`);
  }
  assert.ok(at(8).length > 5 && at(8).length < at(10).length && at(10).length < at(12).length, "more and more");
  assert.equal(at(ALL_ZOOM).length, list.length);
  // Whatever order they come in.
  assert.deepEqual([...drawnFrom([...list].reverse())].sort(), [...from].sort());
  // Ten seconds later, each some fifty metres on: nearly all the same ones.
  const moved = list.map(v => ({ ...v, lat: v.lat + (random() - 0.5) * 0.001, lon: v.lon + (random() - 0.5) * 0.001 }));
  const after = drawnFrom(moved, from);
  const lost = at(10).filter(v => after.get(v.id)! > 10).length;
  // Not none: two that really meet no longer have room for both.
  assert.ok(lost <= at(10).length * 0.02, `${lost} of ${at(10).length} replaced`);
  // A live position takes the room of an estimate.
  const pair = [{ id: "a", lat: 50.4, lon: 4.4, tier: 3, trips: 200, line: "1" }, { id: "b", lat: 50.4, lon: 4.4, tier: 2, trips: 5, line: "2" }];
  assert.deepEqual([...drawnFrom(pair)].sort(), [["a", ALL_ZOOM], ["b", 8]]);
  // A main line takes the room of a small one, even drawn already; between similar lines, who was there stays.
  const two = (trips: number) => [{ id: "a", lat: 50.4, lon: 4.4, tier: 2, trips: 100, line: "1" }, { id: "b", lat: 50.4, lon: 4.4, tier: 2, trips, line: "2" }];
  const seen = new Map([["a", ALL_ZOOM], ["b", 8]]);
  assert.equal(drawnFrom(two(10), seen).get("a"), 8);
  assert.equal(drawnFrom(two(95), seen).get("b"), 8);
  // The metro and the tram take the room of any bus: busier, live, drawn already. A bus next to them waits.
  assert.deepEqual([tierOf("metro", true), tierOf("tram", false), tierOf("tram", true), tierOf("bus", false), tierOf("bus", true)], [0, 0, 1, 2, 3]);
  for (const kind of ["metro", "tram"] as const) {
    const mixed = drawnFrom([{ id: "bus", lat: 50.4, lon: 4.4, tier: 2, trips: 400, line: "1" }, { id: "rail", lat: 50.4, lon: 4.4, tier: tierOf(kind, true), trips: 5, line: "M1" }], new Map([["bus", 8]]));
    assert.deepEqual([...mixed].sort(), [["bus", ALL_ZOOM], ["rail", 8]]);
  }
  // Nor does any bus, in a crowd, hold a metro back.
  const rail = list.map((v, i) => ({ ...v, tier: i % 20 === 0 ? 0 : v.tier })), all = drawnFrom(rail, from), only = drawnFrom(rail.filter(v => v.tier === 0), from);
  assert.ok([...only].every(([id, zoom]) => all.get(id) === zoom), "buses never hold a metro back");
});

test("vehicles from afar: the choice is kept while only the map moves", async () => {
  const { CHOICE_MS, keptChoice } = await import("./crowd.ts");
  let now = 0, made = 0;
  const choose = keptChoice((list, before) => { made++; return new Map(list.map(v => [v.id, (before.get(v.id) ?? 7) + 1])); }, () => now);
  const bus = (id: string, tier = 2) => ({ id, lat: 50.4, lon: 4.4, tier, trips: 10, line: "1" });
  assert.equal((await choose([bus("a"), bus("b")])).get("a"), 8);
  now = CHOICE_MS - 1;
  assert.equal((await choose([bus("a"), bus("b")])).get("a"), 8);
  await choose([bus("b")]);
  assert.equal(made, 1, "the same vehicles, or fewer: nothing to choose again");
  assert.equal((await choose([bus("a"), bus("b"), bus("c")])).get("c"), 8, "a new one gets its place at once");
  await choose([bus("a", 3), bus("b"), bus("c")]);
  assert.equal(made, 3, "one that is no longer live may have to give way");
  now += CHOICE_MS;
  assert.equal((await choose([bus("a", 3), bus("b"), bus("c")])).get("a"), 11, "they have moved: again, from the last choice");
  assert.equal(made, 4);
});
