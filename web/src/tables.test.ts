// What the relay sends (server/networks) read back by the app: nothing lost, change after change, and the TEC's feed gives
// the same whichever way it comes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeFeed } from "../e2e/gtfsrt.ts";
import { decodeFeed } from "./gtfsrt.ts";
import type { LijnTrips, Notices, StibVehicles, StibWaiting } from "./live.ts";
import * as read from "./tables.ts";

const relay = async (name: string) => await import(new URL(`../../server/networks/${name}.mjs`, import.meta.url).href);
const wire = (text: string) => JSON.parse(text) as read.TablesAnswer;
let seed = 7;
const random = (n: number) => (seed = seed * 48271 % 2147483647) % n;

test("tables: change after change, the app has what the relay has", async () => {
  const { States, table } = await relay("tables"), states = new States();
  const text = () => ["", "x", "3n 2:1", null][random(4)], number = () => random(5) ? random(1e6) : null;
  let rows: read.Row[] = [], app: read.Tables | undefined, late: read.Tables | undefined;
  for (let i = 0; i < 80; i++) {
    rows = rows.filter(() => random(8)).map(([key, a, b, c]) => [key, typeof a === "number" && random(3) ? a + random(9) - 4 : number(), random(4) ? b : text(), c]);
    for (let k = random(i % 20 ? 12 : 60); k > 0; k--) rows.push([`${random(40)}|${random(9)}`, number(), text(), 5]);
    const tables = { x: table(rows), only: table(rows.map(r => [r[0]])), none: i % 3 ? [] : [["a", 1]] };
    states.add(1000 + i, tables);
    app = read.readTables(wire(states.answer(app?.id)), app);
    assert.deepEqual([app.t, app.tables], [1000 + i, tables]);
    // Another one, that asks less often, sometimes after its state is forgotten.
    if (i % 7 === 0 || i === 60) { late = read.readTables(wire(states.answer(late?.id)), late); assert.deepEqual(late.tables, tables); }
    rows = tables.x;
  }
  assert.throws(() => read.readTables({ id: 9, t: 9, since: 5, new: {} }, app), /other tables/);
  assert.throws(() => read.readTables("<html>" as unknown as read.TablesAnswer), /not tables/);
});

test("the TEC: the same as from its own feed", async () => {
  const feeds = await relay("feeds"), tables = await relay("tables"), day = "20261214", T = 1_797_240_000;
  const through = (make: string, put: string, bytes: Uint8Array) => { const s = new tables.States(), x = feeds[make](bytes, T); s.add(x.t, tables[put](x)); return read.readTables(wire(s.answer())); };
  const trips = encodeFeed(T, { trips: [{ tripId: "gt:tec:12-A", startDate: day, delay: 60, stops: [{ sequence: 1, stopId: "gs:tec:a", delay: 0 }, { sequence: 2, stopId: "gs:tec:b", delay: -120 }, { sequence: 3, stopId: "gs:tec:c" }, { sequence: 4, stopId: "gs:tec:d" }] },
    { tripId: "gt:tec:13-A", startDate: day, canceled: true }, { tripId: "gt:tec:14-A", startDate: day, delay: 180 }] });
  const essential = (f: ReturnType<typeof decodeFeed>) => f.tripUpdates.map(u => [u.trip.tripId, u.trip.startDate, u.trip.canceled, u.stops.length ? undefined : u.delay, u.stops.map(s => [s.sequence, s.stopId, s.skipped, s.noData, s.departure?.delay])]);
  assert.deepEqual(essential(read.tecTrips(through("tecTrips", "tecTrips", trips))), essential(decodeFeed(trips)));
  const buses = encodeFeed(T, { vehicles: [{ id: "rv:tec:V1", label: "", tripId: "gt:tec:12-A", startDate: day, routeId: "gr:tec:M1-2", lat: 50.41234, lon: 4.44321, sequence: 3 }, { id: "rv:tec:V2", label: "", tripId: "gt:tec:13-A", startDate: day, routeId: "gr:tec:M1-2", lat: 50.5, lon: 4.5 }] });
  const near = (f: ReturnType<typeof decodeFeed>) => f.vehicles.map(v => ({ ...v, lat: v.lat.toFixed(4), lon: v.lon.toFixed(4) }));
  assert.deepEqual(near(read.tecVehicles(through("tecVehicles", "tecVehicles", buses))), near(decodeFeed(buses)));
  const works = encodeFeed(T, { alerts: [{ id: "z", header: "Travaux", description: "Rue barrée", routes: ["gr:tec:M1-2"], stops: ["gs:tec:a"], start: T - 100, end: T + 100 }, { id: "b", header: "Demain", description: "", start: T + 90_000 }, { id: "a", header: "Fini", description: "", start: 1, end: T - 5 }] });
  assert.deepEqual(read.tecAlerts(through("tecAlerts", "notices", works)).alerts, decodeFeed(works).alerts.filter(a => a.id === "z"));
});

test("the TEC: runs that skip stops, half minutes, stops with nothing to say", () => {
  const u = read.tecUpdate("1|20261214", "d2 @3 1:1.5 1? @7 1s", "c d g");
  assert.deepEqual([u.delay, u.stops.map(s => [s.sequence, s.stopId, s.departure?.delay, s.skipped])], [120, [[3, "gs:tec:c", 90, false], [4, "gs:tec:d", undefined, false], [7, "gs:tec:g", undefined, true]]]);
  assert.deepEqual(read.tecUpdate("1|20261214", "").stops, []);
  assert.throws(() => read.tecUpdate("1|20261214", "3x"), /run/);
});

test("the STIB and De Lijn: the same as before the tables", async () => {
  const tables = await relay("tables"), T = 1_797_240_000;
  const back = <T>(put: string, value: { t: number }, make: (x: read.Tables) => T) => { const s = new tables.States(); s.add(value.t, tables[put](value, [])); return make(read.readTables(wire(s.answer()))); };
  const vehicles: StibVehicles = { t: T, v: [["71", 50.81234, 4.38001, "20", "30"], ["71", 50.81, 4.38, "20", "30"], ["92", 50.8, 4.3, "5", "6"]] };
  assert.deepEqual(back("stibVehicles", vehicles, read.stibVehicles), vehicles);
  const waiting: StibWaiting = { t: T, p: { 10: [["71", [-20, 600, 1200], "DELTA"], ["92", [40], "A|B"]] } };
  assert.deepEqual(back("stibTimes", waiting, read.stibTimes), waiting);
  const trips: LijnTrips = { t: T, u: [["2001_1", "20261214", 0, [[1, "101", -60, 30], [2, "102"], [3, "103", 80, 0]]], ["2001_2", "20261214", 1, []]] };
  assert.deepEqual(back("lijnTrips", trips, read.lijnTrips), trips);
  const said: Notices = { t: T, a: [{ h: { fr: "Travaux" }, d: { fr: "Z" }, l: ["71"], s: ["10"] }, { h: { fr: "Autre" }, d: {}, l: [], s: [] }] };
  assert.deepEqual(back("notices", said, read.notices), said);
});
