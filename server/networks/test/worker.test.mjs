// The Worker of the test site, with made-up answers of Belgian Mobility: nothing leaves the machine.
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { feed, varint } from "../../cloudflare/test/helpers.mjs";
import { compactAlerts, compactTrips, direct, shortTrip, stibAlerts, stibPaths, stibVehicles, stibWaiting } from "../feeds.mjs";
import worker, { NetworksRelay } from "../worker.mjs";

const bytes = value => new TextEncoder().encode(JSON.stringify(value));
const LINES = bytes({ results: [
  { lineid: "71", points: JSON.stringify([{ id: "0010F", order: 1 }, { id: "20", order: 2 }, { id: "30", order: 3 }]) },
  { lineid: "71", points: JSON.stringify([{ id: "31", order: 1 }, { id: "21", order: 2 }, { id: "11", order: 3 }]) },
] });
const STOPS = bytes({ results: [["0010F", 50.80], ["20", 50.81], ["30", 50.82], ["31", 50.82], ["21", 50.81], ["11", 50.80]]
  .map(([id, latitude]) => ({ id, gpscoordinates: JSON.stringify({ latitude, longitude: 4.35 }) })) });
const VEHICLES = vehiclepositions => bytes({ results: [{ lineid: "71", vehiclepositions: JSON.stringify(vehiclepositions) }] });
const NOW = 1_798_652_806;

test("STIB vehicles stand between their last stop and the next one, on the way to their terminus", () => {
  const { v } = stibVehicles(VEHICLES([
    { pointId: "10", directionId: "30", distanceFromPoint: 556 }, // half of 1112 m
    { pointId: "21", directionId: "11", distanceFromPoint: 5000 }, // no further than the next stop
    { pointId: "0020", directionId: "99", distanceFromPoint: 0 }, // terminus unknown
    { pointId: "77", directionId: "30", distanceFromPoint: 0 }, // stop unknown: nowhere to draw it
  ]), NOW, stibPaths(LINES, STOPS));
  assert.deepEqual(v.map(x => [x[0], +x[1].toFixed(3), x[3]]), [["71", 50.805, "10"], ["71", 50.8, "21"], ["71", 50.81, "20"]]);
});

test("STIB waiting times: real passages only, by destination", () => {
  const at = seconds => new Date((NOW + seconds) * 1000).toISOString();
  const waiting = stibWaiting(bytes({ results: [{ pointid: "0010F", lineid: "71", passingtimes: JSON.stringify([
    { destination: { fr: "DELTA" }, expectedArrivalTime: at(600) }, { destination: { fr: "DELTA" }, expectedArrivalTime: at(120) },
    { destination: { fr: "DELTA" }, expectedArrivalTime: at(60), message: { fr: "Temps théorique" } },
    { destination: { fr: "FLAGEY" }, expectedArrivalTime: at(90), message: { fr: "Ne pas embarquer" } },
  ]) }] }), NOW);
  assert.deepEqual(waiting, { t: NOW, p: { 10: [["71", [120, 600], "DELTA"]] } });
});

test("STIB messages repeated stop by stop become one", () => {
  const message = (line, point) => ({ content: JSON.stringify([{ type: "Description", text: [{ fr: "Travaux à Flagey. Prenez le 81.", nl: "Werken aan Flagey. Neem de 81.", en: "" }] }]),
    lines: JSON.stringify([{ id: line }]), points: JSON.stringify([{ id: point }]) });
  assert.deepEqual(stibAlerts(bytes({ results: [message("71", "0010F"), message("71", "20"), message("38", "20")] }), NOW).a,
    [{ h: { fr: "Travaux à Flagey.", nl: "Werken aan Flagey." }, d: { fr: "Travaux à Flagey. Prenez le 81.", nl: "Werken aan Flagey. Neem de 81." }, l: ["71", "38"], s: ["10", "20"] }]);
});

const TRIP = "gt:delijn:1975_116_34_3ANFEST-01_1128-9502HBK1281_4638_6f1c45da15ad31bf3ab08e848e799bef5a8b8e50dabb853b282a4ccfd0fa375c";
test("De Lijn trips keep their stops with data, under a short id", () => {
  assert.equal(shortTrip(TRIP), "1975_116");
  const { u } = compactTrips(feed(NOW, [
    { tripId: TRIP, startDate: "20261230", stops: [{ sequence: 1, stopId: "gs:delijn:103251", departure: { delay: -60, time: NOW - 30 } },
      { sequence: 2, stopId: "gs:delijn:107395", relationship: 2 }, { sequence: 3, stopId: "gs:delijn:108570", relationship: 1 }] },
    { tripId: TRIP.replace("_116_", "_117_"), startDate: "20261230", relationship: 3 },
    { tripId: TRIP.replace("_116_", "_118_"), startDate: "20261230", stops: [{ sequence: 1, stopId: "gs:delijn:103251", departure: { delay: 0, time: NOW + 3000 } }] },
    { tripId: TRIP.replace("_116_", "_119_"), startDate: "20261230", stops: [{ sequence: 1, stopId: "gs:delijn:103251", relationship: 2 }] },
  ]), NOW);
  assert.deepEqual(u, [["1975_116", "20261230", 0, [[1, "103251", -30, -60], [3, "108570"]]], ["1975_117", "20261230", 1, []]]);
});

const field = (n, value) => typeof value === "number" ? [...varint(n * 8), ...varint(value)]
  : (b => [...varint(n * 8 + 2), ...varint(b.length), ...b])(typeof value === "string" ? [...new TextEncoder().encode(value)] : value);
const translated = said => Object.entries(said).flatMap(([lang, text]) => field(1, [...field(1, text), ...field(2, lang)]));
const alert = (route, stop, period = [NOW - 60, 0]) => field(2, [...field(1, "x"), ...field(5, [
  ...field(1, [...field(1, period[0]), ...(period[1] ? field(2, period[1]) : [])]), ...field(5, [...field(2, route), ...field(5, stop)]),
  ...field(8, translated({ nl: "https://www.delijn.be/nl/" })), ...field(10, translated({ de: "Bauarbeiten", nl: "Werken", fr: "Travaux", en: "Works", })),
  ...field(11, translated({ nl: "Lijn 9: Werken -> Geen bediening", fr: "Ligne 9: Travaux -> Pas de desserte", de: "Linie 9: Bauarbeiten -> Keine" }))])]);
test("De Lijn alerts: those in force, one for all their stops, never in German", () => {
  const list = Uint8Array.from([...field(1, [...field(1, "2.0"), ...field(3, NOW)]), ...alert("gr:delijn:10090", "gs:delijn:1"), ...alert("gr:delijn:10091", "gs:delijn:2"),
    ...alert("gr:delijn:10090", "gs:delijn:3", [NOW - 90, NOW - 60])]);
  const { a } = compactAlerts(list, NOW);
  assert.deepEqual(a, [{ h: { nl: "Werken", fr: "Travaux", en: "Works" }, d: { nl: "Geen bediening", fr: "Pas de desserte" }, u: { nl: "https://www.delijn.be/nl/" },
    from: NOW - 60, l: ["1009"], s: ["1", "2"] }]);
});

// De Lijn's own feed: trips and vehicles together (entity = 2, vehicle = 4).
const seconds = () => Math.floor(Date.now() / 1000);
const OWN = trip => feed(seconds(), [{ tripId: trip, startDate: "20261230", stops: [{ sequence: 4, stopId: "103251", departure: { delay: 120, time: seconds() + 90 } }] }]);
const float = (n, value) => [...varint(n * 8 + 5), ...new Uint8Array(new Float32Array([value]).buffer)];
const vehicle = ({ trip, day = "20261230", id = "5001", lat = 51.2, lon = 4.4, age = 5 }) => field(2, [...field(1, "v"), ...field(4, [
  ...field(1, [...field(1, trip), ...(day ? field(3, day) : [])]), ...field(2, [...float(1, lat), ...float(2, lon), ...float(3, 90)]), ...field(5, seconds() - age), ...field(8, field(1, id))])]);
const own = (trip, ...vehicles) => Uint8Array.from([...OWN(trip), ...(vehicles.length ? vehicles : [{ trip }]).flatMap(vehicle)]);
const BARE = TRIP.replace("gt:delijn:", "");
test("De Lijn's own feed gives the same trips, and is refused when they are not those of the timetable", () => {
  const { trips, vehicles, positions } = direct(own(BARE), seconds());
  assert.deepEqual([trips.u, positions], [[["1975_116", "20261230", 0, [[4, "103251", 90, 120]]]], 1]);
  assert.deepEqual(vehicles, [["1975_116", "20261230", 51.2, 4.4, 5]]);
  assert.throws(() => direct(own("another-name"), seconds()), /unusable/);
  assert.throws(() => direct(feed(seconds(), []), seconds()), /unusable/);
  assert.throws(() => direct(own(TRIP), seconds() + 3600), /too old/);
});

test("De Lijn vehicles: recent, in Flanders, one place each, on the trip under way", () => {
  const later = BARE.replace("_116_", "_118_"), now = seconds();
  const trips = feed(now, [{ tripId: BARE, startDate: "20261230", stops: [{ sequence: 4, stopId: "1", departure: { delay: 0, time: now - 30 } }, { sequence: 5, stopId: "2", departure: { delay: 0, time: now + 60 } }] },
    { tripId: later, startDate: "20261230", stops: [{ sequence: 1, stopId: "2", departure: { delay: 60, time: now + 900 } }] },
    { tripId: BARE.replace("_116_", "_119_"), startDate: "20261230", relationship: 3 }]);
  const bytes = Uint8Array.from([...trips, ...[
    { trip: later, age: 1 }, { trip: BARE, day: "", age: 8 }, // the same vehicle, its next trip announced; the day comes from the trips
    { trip: BARE, id: "5002", age: 40 }, // another one on the same trip, seen earlier
    { trip: later, id: "5003", age: 400 }, { trip: later, id: "5004", lat: 0, lon: 0 },
    { trip: BARE.replace("_116_", "_119_"), id: "5005" }, { trip: "depot", id: "5006" }].flatMap(vehicle)]);
  const { vehicles, positions } = direct(bytes, now);
  assert.equal(positions, 7);
  assert.deepEqual(vehicles, [["1975_116", "20261230", 51.2, 4.4, 8]]);
});

// ---------- the Worker ----------
let asked, status, lijn;
/** The address, or a part of it, that does not work. */
let broken;
/** What the TEC's relay answers, by feed. */
let tec;
const TEC_TRIP = "gt:tec:56769131-H_2026";
globalThis.fetch = async (url, options) => {
  asked.push([url, options.headers]);
  if (url.startsWith("https://api.delijn.be/")) return typeof lijn === "number" ? new Response("no", { status: lijn }) : new Response(lijn);
  if (broken && url.includes(broken)) return new Response("no", { status: 500 });
  if (status !== 200) return new Response("no", { status, headers: { "Retry-After": "40" } });
  if (url.includes("delijn/rt/trip-update")) return new Response(OWN(TRIP));
  if (url.includes("delijn/rt/alert")) return new Response(feed(NOW, []));
  return new Response(url.includes("stopsByLine") ? LINES : url.includes("StopDetails") ? STOPS : url.includes("VehiclePositions") ? VEHICLES([{ pointId: "20", directionId: "30", distanceFromPoint: 0 }])
    : bytes({ results: [] }));
};
beforeEach(() => {
  asked = []; status = 200; lijn = 500; broken = "";
  tec = () => new Response(feed(NOW, [{ tripId: TEC_TRIP, startDate: "20261230", stops: [{ sequence: 1, stopId: "gs:tec:a", relationship: 2 }, { sequence: 2, stopId: "gs:tec:b", departure: { delay: 60, time: NOW } }] }]));
});

/** `map`: what is stored, to start again with after a sleep. */
function environment(secrets = {}, map = new Map()) {
  let waiting;
  const env = { ...secrets, ASSETS: { fetch: async () => new Response("page") }, TEC: { fetch: async (url, options) => { asked.push([url, options.headers]); return tec(url); } } };
  const object = new NetworksRelay({ storage: { get: async key => map.get(key), put: async (key, value) => { map.set(key, structuredClone(value)); },
    getAlarm: async () => map.get("alarm") ?? null, setAlarm: async at => { map.set("alarm", at); } },
    blockConcurrencyWhile: run => { waiting = run(); } }, env);
  env.wake = async () => { await waiting; return object.alarm(); };
  env.NETWORKS = { idFromName: name => name, get: () => ({ fetch: async request => { await waiting; return object.fetch(request); } }) };
  return env;
}
const get = (env, path, init) => worker.fetch(new Request(`https://test.example${path}`, init), env);

test("everything but /v1/ and /v2/ is a file of the site", async () => {
  const env = environment();
  assert.equal(await (await get(env, "/app/")).text(), "page");
  for (const path of ["/v1/tec/alert", "/v2/tec", "/v2/tec/other", "/v1/delijn/vehicle-position", "/v2/status"]) assert.equal((await get(env, path)).status, 404, path);
  assert.equal((await get(env, "/v1/stib/alert", { method: "POST" })).status, 405);
  assert.equal(asked.length, 0);
});

test("one call upstream for everyone, kept for a while; paths are read once", async () => {
  const env = environment();
  const answers = await Promise.all([1, 2, 3].map(() => get(env, "/v1/stib/vehicle-position").then(r => r.json())));
  assert.deepEqual(answers[2].v, [["71", 50.81, 4.35, "20", "30"]]);
  assert.equal(asked.length, 3);
  assert.ok(asked.every(([url, headers]) => url.startsWith("https://api-management-discovery-production.") && !("bmc-partner-key" in headers)));
  await get(env, "/v1/stib/vehicle-position");
  assert.equal(asked.length, 3);
});

test("STIB vehicles stay when the paths cannot be read again: those of the day before, asked for once an hour", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW * 1000 });
  const env = environment({ BMC_API_KEY: "secret-key" });
  broken = "stopsByLine";
  assert.equal((await get(env, "/v1/stib/vehicle-position")).status, 503, "no paths at all yet");
  broken = "";
  t.mock.timers.tick(60_000);
  assert.equal((await get(env, "/v1/stib/vehicle-position")).status, 200);
  const reads = () => asked.filter(([url]) => url.includes("stopsByLine")).length;
  for (broken of ["stopsByLine", "StopDetails"]) {
    t.mock.timers.tick(25 * 3600_000);
    const before = reads();
    for (let i = 0; i < 10; i++) {
      const answer = await get(env, "/v1/stib/vehicle-position");
      assert.equal(answer.status, 200, broken);
      assert.deepEqual((await answer.json()).v, [["71", 50.81, 4.35, "20", "30"]]);
      t.mock.timers.tick(31_000);
    }
    assert.equal(reads(), before + 1);
  }
  broken = "";
  t.mock.timers.tick(3600_000);
  const before = reads();
  for (let i = 0; i < 2; i++) { await get(env, "/v1/stib/vehicle-position"); t.mock.timers.tick(31_000); }
  assert.equal(reads(), before + 1, "read again once it works, then kept for the day");
});

test("the key goes in a header, to the subscription, and never comes back; 8 calls a minute and 6000 a day at most", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW * 1000 });
  const env = environment({ BMC_API_KEY: "secret-key" });
  await get(env, "/v1/delijn/trip-update");
  assert.equal(asked[0][0], "https://api-management-opendata-production.azure-api.net/api/gtfs/feed/delijn/rt/trip-update?format=protobuf");
  assert.equal(asked[0][1]["bmc-partner-key"], "secret-key");
  const about = await (await get(env, "/v1/status")).text();
  assert.ok(about.includes('"access":"key"') && !about.includes("secret"));
  let most = 0;
  for (let at = 0; at < 24 * 60; at++) {
    const before = asked.length;
    for (const path of ["stib/vehicle-position", "stib/trip-update", "stib/alert", "delijn/trip-update", "delijn/alert"]) await get(env, `/v1/${path}`);
    t.mock.timers.tick(30_000);
    for (const path of ["stib/vehicle-position", "stib/trip-update", "delijn/trip-update"]) await get(env, `/v1/${path}`);
    t.mock.timers.tick(30_000);
    most = Math.max(most, asked.length - before);
  }
  assert.ok(most <= 8, `${most} in a minute`);
  assert.equal(asked.length, 6000);
});

test("the test site keeps to its share of the key it has in common with the official one", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW * 1000 });
  const env = environment({ BMC_API_KEY: "secret-key", BMC_DAILY_CALLS: "200" });
  for (let at = 0; at < 2 * 60; at++) {
    for (const path of ["stib/vehicle-position", "stib/trip-update"]) await get(env, `/v1/${path}`);
    t.mock.timers.tick(30_000);
  }
  assert.equal(asked.length, 200);
});

test("only the Worker of the official site answers on its domain, and the calls of both stay within the key", async () => {
  const read = name => readFile(new URL(`../${name}`, import.meta.url), "utf8");
  const [trial, live] = [await read("wrangler.toml"), await read("wrangler.live.toml")];
  const patterns = text => [...text.matchAll(/pattern = "([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(patterns(trial), ["halte-test.norlide.com"]);
  assert.deepEqual(patterns(live), ["halte.norlide.com/v2/*", "halte.norlide.com/v1/status"]);
  assert.match(live, /^name = "halte-live"$/m);
  const share = Number(/^BMC_DAILY_CALLS = "(\d+)"$/m.exec(trial)[1]);
  assert.ok(share > 0 && 5760 + 6000 + share <= 12_000);
});

test("with its own key, De Lijn's trips do not count against Belgian Mobility", async () => {
  lijn = own(TRIP);
  const env = environment({ BMC_API_KEY: "secret-key", DELIJN_API_KEY: "secret-lijn" });
  const { u } = await (await get(env, "/v1/delijn/trip-update")).json();
  assert.equal(u[0][0], "1975_116");
  const both = await Promise.all(["trip-update", "vehicle-position"].map(x => get(env, `/v2/delijn/${x}`).then(r => r.json())));
  assert.deepEqual(both[1].all, { v: { k: ["1975_116|20261230"], c: [[512000], [44000], [2]] }, u: { k: [], c: [] }, c: { k: [], c: [] } });
  assert.match(both[0].all.u.c[0][0], /^4 103251 120 \d{10}$/);
  assert.deepEqual(asked, [["https://api.delijn.be/gtfs/v3/realtime?canceled=true&delay=true&position=true", { "Ocp-Apim-Subscription-Key": "secret-lijn" }]]);
  const text = await (await get(env, "/v1/status")).text(), about = JSON.parse(text);
  assert.equal(about.calls_24h, 0);
  assert.deepEqual([about.delijn.ok, about.delijn.trips, about.delijn.positions], [true, 1, 1]);
  assert.ok(!text.includes("secret"));
  // Its alerts are not there.
  await get(env, "/v1/delijn/alert");
  assert.ok(asked[1][0].endsWith("/gtfs/feed/delijn/rt/alert?format=protobuf") && !("Ocp-Apim-Subscription-Key" in asked[1][1]));
});

test("De Lijn's own API is read again after 8 s, once for the trips and the vehicles", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW * 1000 });
  lijn = own(TRIP);
  const env = environment({ BMC_API_KEY: "secret-key", DELIJN_API_KEY: "secret-lijn" });
  for (let i = 1; i <= 6; i++) {
    await Promise.all(["trip-update", "vehicle-position", "vehicle-position"].map(x => get(env, `/v2/delijn/${x}`)));
    assert.equal(asked.length, i);
    t.mock.timers.tick(10_000);
  }
  const ask = async since => (await get(env, `/v2/delijn/vehicle-position${since ? `?since=${since}` : ""}`)).json();
  const whole = await ask(), next = (t.mock.timers.tick(10_000), await ask(whole.id));
  assert.ok(whole.all && !next.all);
  assert.deepEqual([next.id, next.since, next.new, next.t > 0], [whole.id, whole.id, undefined, true], "the same again");
  assert.ok((await ask(12345)).all && (await ask("x")).all, "a state never seen, or forgotten");
  // It stops working: Belgian Mobility gives the trips, without any position.
  lijn = 500;
  t.mock.timers.tick(10_000);
  const without = await ask(next.id);
  assert.ok(asked.at(-1)[0].includes("delijn/rt/trip-update"));
  assert.deepEqual([without.id > next.id, without.since, without.new.v], [true, next.id, { g: [0] }]);
});

test("without De Lijn's key there are no positions, only the trips of Belgian Mobility, read once", async () => {
  const env = environment({ BMC_API_KEY: "secret-key" }), answer = await (await get(env, "/v2/delijn/vehicle-position")).json();
  await get(env, "/v1/delijn/trip-update");
  assert.deepEqual([answer.all.v.k, asked.length], [[], 1]);
});

for (const [name, answer, error] of [["key refused", 401, 401], ["trips named otherwise", own("another-name"), "unusable: 0 of 1 trips"], ["unreadable", new Uint8Array([0x12, 0x7f, 1]), "unreachable or unreadable"]]) {
  test(`De Lijn's own API, ${name}: Belgian Mobility takes over, and it is left alone for a while`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW * 1000 });
    lijn = answer;
    const env = environment({ BMC_API_KEY: "secret-key", DELIJN_API_KEY: "secret-lijn" });
    const count = () => asked.filter(([url]) => url.startsWith("https://api.delijn.be/")).length;
    assert.equal((await get(env, "/v1/delijn/trip-update")).status, 200);
    assert.deepEqual([count(), asked.length], [1, 2]);
    assert.equal(JSON.parse(await (await get(env, "/v1/status")).text()).delijn.error, error);
    t.mock.timers.tick(31_000);
    assert.equal((await get(env, "/v1/delijn/trip-update")).status, 200);
    assert.deepEqual([count(), asked.length], [1, 3]);
    t.mock.timers.tick(900_000);
    await get(env, "/v1/delijn/trip-update");
    assert.equal(count(), 2);
  });
}

test("refused upstream: says when to ask again, and waits until then", async () => {
  const env = environment();
  status = 429;
  const first = await get(env, "/v1/stib/trip-update");
  assert.deepEqual([first.status, first.headers.get("Retry-After")], [503, "40"]);
  assert.equal((await get(env, "/v1/stib/trip-update")).status, 503);
  assert.equal(asked.length, 1);
});

test("without a key, no more than 80 calls a day", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW * 1000 });
  const env = environment();
  let refused;
  for (let i = 0; i < 90; i++) { refused = await get(env, "/v1/stib/trip-update"); t.mock.timers.tick(11 * 60_000 / 2 * 2); if (refused.status !== 200) break; }
  assert.equal(asked.length, 80);
  assert.equal(refused.status, 429);
});

// ---------- the TEC, through its own relay ----------
test("the TEC is read from its relay, without any key, and what it says is kept for a while", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW * 1000 });
  const env = environment({ BMC_API_KEY: "secret-key", DELIJN_API_KEY: "secret-lijn" });
  const ask = async (path, since = "") => (await get(env, `/v2/tec/${path}${since && `?since=${since}`}`)).json();
  const [one, two] = await Promise.all([ask("trip-update"), ask("trip-update")]);
  assert.deepEqual(one, two);
  assert.deepEqual([one.t, one.all.u.k, one.all.u.c[0], one.all.s.k], [NOW, ["56769131-H_2026|20261230"], ["1n 1:1"], ["a b"]]);
  assert.deepEqual(asked, [["https://letec-relay/v1/tec/trip-update", {}]]);
  t.mock.timers.tick(20_000);
  tec = () => new Response(feed(NOW + 20, [{ tripId: TEC_TRIP, startDate: "20261230", stops: [{ sequence: 1, stopId: "gs:tec:a", relationship: 2 }, { sequence: 2, stopId: "gs:tec:b", departure: { delay: 180, time: NOW } }] }]));
  const next = await ask("trip-update", one.id);
  assert.deepEqual([next.since, next.t, next.new], [one.id, NOW + 20, { u: { d: [["1n 1:3"], []] }, s: {} }]);
  const about = await (await get(env, "/v1/status")).json();
  assert.deepEqual([about.calls_24h, about.feeds["tec/trip-update"].ok, about.feeds["tec/trip-update"].entries], [0, true, 1]);
});

for (const [name, answer, error, wait] of [["busy", () => new Response("no", { status: 429, headers: { "Retry-After": "5" } }), 429, 5], ["another format", () => new Response("<html>"), "unreachable or unreadable", 30],
  ["stops without a number", () => new Response(feed(NOW, [{ tripId: TEC_TRIP, startDate: "20261230", stops: [{ stopId: "a", departure: { delay: 0, time: 1 } }] }])), "unusable: 0 of 1 stops numbered", 300],
  ["times without a delay", () => new Response(feed(NOW, [{ tripId: TEC_TRIP, startDate: "20261230", stops: [{ sequence: 1, stopId: "a", departure: { time: 1 } }] }])), "unusable: 0 of 1 stops with a delay", 300]])
  test(`the TEC's relay, ${name}: says so, and when to ask again`, async () => {
    tec = answer;
    const env = environment(), response = await get(env, "/v2/tec/trip-update");
    assert.deepEqual([response.status, response.headers.get("Retry-After")], [503, String(wait)]);
    const { feeds } = await (await get(env, "/v1/status")).json();
    assert.deepEqual([feeds["tec/trip-update"].ok, feeds["tec/trip-update"].error], [false, error]);
  });

test("the TEC's relay asks for a few seconds between two feeds: waited for here, unless a recent answer is at hand", async t => {
  const answer = tec, busy = () => new Response("", { status: 429, headers: { "Retry-After": "5" } });
  const wait = globalThis.setTimeout, waited = [];
  t.mock.method(globalThis, "setTimeout", (go, ms, ...rest) => { waited.push(ms); return wait(go, 0, ...rest); });
  let calls = 0;
  tec = () => ++calls === 1 ? busy() : answer();
  const env = environment();
  assert.equal((await get(env, "/v2/tec/trip-update")).status, 200);
  assert.deepEqual([calls, waited.includes(5000)], [2, true]);
  // Longer than that, or still busy: said at once, with when to come back.
  for (const [seconds, asked] of [["60", 1], ["5", 3]]) {
    calls = 0;
    tec = () => { calls++; return new Response("", { status: 429, headers: { "Retry-After": seconds } }); };
    const response = await get(environment(), "/v2/tec/trip-update");
    assert.deepEqual([response.status, response.headers.get("Retry-After"), calls], [503, seconds, asked]);
  }
});

test("the three feeds of the TEC asked for at once, with none at hand: all answer, the delays before the alerts", async t => {
  // The relay's own rule, one call upstream every 5 s, on a clock of this test: the order must not hang on the speed of the machine.
  const answer = tec, feeds = ["vehicle-position", "alert", "trip-update"], done = [], asleep = [];
  let now = 0, last = -Infinity;
  t.mock.method(globalThis, "setTimeout", (go, ms) => { asleep.push({ at: now + ms, go }); });
  tec = (...args) => {
    const left = last + 5000 - now;
    if (left > 0) return new Response("", { status: 429, headers: { "Retry-After": String(Math.ceil(left / 1000)) } });
    last = now;
    return answer(...args);
  };
  const env = environment();
  const all = Promise.all(feeds.map(async feed => {
    const { status } = await get(env, `/v2/tec/${feed}`);
    done.push(feed);
    return status;
  }));
  while (done.length < feeds.length) {
    // Time moves on once every feed has answered or waits; one sleeper at a time, the first due first.
    for (let turns = 0; done.length + asleep.length < feeds.length; turns++) {
      assert.ok(turns < 100_000, "a feed neither answers nor waits");
      await new Promise(resolve => setImmediate(resolve));
    }
    const next = asleep.sort((a, b) => a.at - b.at).shift();
    if (next) { now = next.at; next.go(); }
  }
  assert.deepEqual(await all, [200, 200, 200]);
  assert.deepEqual(done, ["vehicle-position", "trip-update", "alert"]);
});

// ---------- kept ready ----------
const WARM = { WARM_SECONDS: "30" }, count = part => asked.filter(([url]) => url.includes(part)).length;

test("kept ready day and night: two calls a minute to the TEC's relay, and the rest within its share of the key", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW * 1000 });
  const map = new Map(), env = environment({ BMC_API_KEY: "secret-key", ...WARM }, map);
  await env.wake();
  asked = [];
  const ages = [];
  for (let i = 0; i < 120; i++) {
    t.mock.timers.tick(30_000);
    const before = count("letec-relay");
    await env.wake();
    assert.ok(count("letec-relay") - before <= 1, "never two of its feeds at once");
    assert.equal(map.get("alarm"), Date.now() + 30_000);
    const { ages: now } = await (await get(env, "/v1/status")).json();
    if (i > 5) ages.push(now["tec/vehicle-position"], now["tec/trip-update"], now["/v1/stib/vehicle-position"], now["/v1/stib/trip-update"]);
  }
  assert.ok(Math.max(...ages) <= 90, `${Math.max(...ages)} s old`);
  assert.ok(count("letec-relay") <= 120);
  assert.ok(count("azure-api.net") * 24 <= 4600, `${count("azure-api.net") * 24} a day`);
});

test("with a small share of the key, only what does not count is kept ready", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW * 1000 });
  lijn = own(TRIP);
  const env = environment({ BMC_API_KEY: "secret-key", BMC_DAILY_CALLS: "200", DELIJN_API_KEY: "secret-lijn", ...WARM });
  for (let i = 0; i < 10; i++) { await env.wake(); t.mock.timers.tick(30_000); }
  assert.deepEqual([count("azure-api.net"), count("letec-relay"), count("api.delijn.be")], [0, 10, 5]);
});

test("after a sleep: the stored answer is given without any call, and only what changed after it", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW * 1000 });
  const map = new Map(), ask = async (env, since = "") => (await get(env, `/v2/tec/trip-update${since && `?since=${since}`}`)).json();
  const one = await ask(environment(WARM, map));
  assert.ok(one.all);
  asked = [];
  t.mock.timers.tick(5_000);
  const same = await ask(environment(WARM, map), one.id);
  assert.deepEqual([same.id, same.all, asked.length], [one.id, undefined, 0]);
  t.mock.timers.tick(40_000);
  tec = () => new Response(feed(NOW + 45, [{ tripId: TEC_TRIP, startDate: "20261230", stops: [{ sequence: 1, stopId: "gs:tec:a", relationship: 2 }, { sequence: 2, stopId: "gs:tec:b", departure: { delay: 180, time: NOW } }] }]));
  const next = await ask(environment(WARM, map), one.id);
  assert.deepEqual([next.since, next.new.u.d, asked.length], [one.id, [["1n 1:3"], []], 1]);
});

test("a slow network: the recent answer after a second, the new one for the next who asks; an old answer is not given that way", async t => {
  const map = new Map(), env = environment(WARM, map);
  const first = await (await get(env, "/v2/tec/trip-update")).json();
  const answer = tec, now = Date.now();
  let arrive;
  tec = () => new Promise(resolve => { arrive = () => resolve(answer()); });
  t.mock.method(Date, "now", () => now + 40_000);
  const second = await (await get(env, "/v2/tec/trip-update")).json();
  assert.equal(second.t, first.t);
  t.mock.method(Date, "now", () => now + 200_000);
  let given = false;
  const third = get(env, "/v2/tec/trip-update").then(() => { given = true; });
  await new Promise(resolve => setTimeout(resolve, 1300));
  assert.equal(given, false);
  arrive();
  await third;
});
