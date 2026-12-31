// The Worker of the test site, with made-up answers of Belgian Mobility: nothing leaves the machine.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { feed, varint } from "../../cloudflare/test/helpers.mjs";
import { compactAlerts, compactTrips, directTrips, shortTrip, stibAlerts, stibPaths, stibVehicles, stibWaiting } from "../feeds.mjs";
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

// De Lijn's own feed: the same without prefixes, trips and vehicles together (entity = 2, vehicle = 4, position = 2).
const OWN = trip => feed(Math.floor(Date.now() / 1000), [{ tripId: trip, startDate: "20261230", stops: [{ sequence: 4, stopId: "103251", departure: { delay: 120, time: Math.floor(Date.now() / 1000) + 90 } }] }]);
const own = trip => Uint8Array.from([...OWN(trip), ...field(2, [...field(1, "v"), ...field(4, [...field(1, field(1, trip)), ...field(2, [0x0d, 0, 0, 0, 0])])])]);
test("De Lijn's own feed gives the same answer, and is refused when its trips are not those of the timetable", () => {
  const now = Math.floor(Date.now() / 1000), { answer, trips, positions } = directTrips(own(TRIP.replace("gt:delijn:", "")), now);
  assert.deepEqual([answer.u, trips, positions], [[["1975_116", "20261230", 0, [[4, "103251", 90, 120]]]], 1, 1]);
  assert.throws(() => directTrips(own("another-name"), now), /unusable/);
  assert.throws(() => directTrips(feed(now, []), now), /unusable/);
  assert.throws(() => directTrips(own(TRIP), now + 3600), /too old/);
});

// ---------- the Worker ----------
let asked, status, lijn;
globalThis.fetch = async (url, options) => {
  asked.push([url, options.headers]);
  if (url.startsWith("https://api.delijn.be/")) return typeof lijn === "number" ? new Response("no", { status: lijn }) : new Response(lijn);
  if (status !== 200) return new Response("no", { status, headers: { "Retry-After": "40" } });
  if (url.includes("delijn/rt/trip-update")) return new Response(OWN(TRIP));
  return new Response(url.includes("stopsByLine") ? LINES : url.includes("StopDetails") ? STOPS : url.includes("VehiclePositions") ? VEHICLES([{ pointId: "20", directionId: "30", distanceFromPoint: 0 }])
    : bytes({ results: [] }));
};
beforeEach(() => { asked = []; status = 200; lijn = 500; });

function environment(secrets = {}) {
  const map = new Map();
  let waiting;
  const env = { ...secrets, ASSETS: { fetch: async () => new Response("page") } };
  const object = new NetworksRelay({ storage: { get: async key => map.get(key), put: async (key, value) => { map.set(key, structuredClone(value)); } },
    blockConcurrencyWhile: run => { waiting = run(); } }, env);
  env.NETWORKS = { idFromName: name => name, get: () => ({ fetch: async request => { await waiting; return object.fetch(request); } }) };
  return env;
}
const get = (env, path, init) => worker.fetch(new Request(`https://test.example${path}`, init), env);

test("everything but /v1/ is a file of the site", async () => {
  const env = environment();
  assert.equal(await (await get(env, "/app/")).text(), "page");
  assert.equal((await get(env, "/v1/tec/alert")).status, 404);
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

test("the key goes in a header, to the subscription, and never comes back; 8 calls a minute and 4000 a day at most", async t => {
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
    t.mock.timers.tick(29_000);
    most = Math.max(most, asked.length - before);
  }
  assert.ok(most <= 8, `${most} in a minute`);
  assert.equal(asked.length, 4000);
});

test("with its own key, De Lijn's trips do not count against Belgian Mobility", async () => {
  lijn = own(TRIP);
  const env = environment({ BMC_API_KEY: "secret-key", DELIJN_API_KEY: "secret-lijn" });
  const { u } = await (await get(env, "/v1/delijn/trip-update")).json();
  assert.equal(u[0][0], "1975_116");
  await get(env, "/v1/delijn/trip-update");
  assert.deepEqual(asked, [["https://api.delijn.be/gtfs/v3/realtime?canceled=true&delay=true&position=true", { "Ocp-Apim-Subscription-Key": "secret-lijn" }]]);
  const text = await (await get(env, "/v1/status")).text(), about = JSON.parse(text);
  assert.equal(about.calls_24h, 0);
  assert.deepEqual([about.delijn.ok, about.delijn.trips, about.delijn.positions], [true, 1, 1]);
  assert.ok(!text.includes("secret"));
  // Its alerts are not there.
  await get(env, "/v1/delijn/alert");
  assert.ok(asked[1][0].endsWith("/gtfs/feed/delijn/rt/alert?format=protobuf") && !("Ocp-Apim-Subscription-Key" in asked[1][1]));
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
