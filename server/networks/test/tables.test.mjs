// The tables the relay sends (docs/temps-reel.md). That the app gets back what was sent is checked in web/src/tables.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { feed } from "../../cloudflare/test/helpers.mjs";
import { tecRuns, tecTrips } from "../feeds.mjs";
import * as tables from "../tables.mjs";

test("whole, then only what changed", () => {
  const old = tables.table([["b", 10, "x"], ["a", 5, null], ["c", 1, "y"]]), now = tables.table([["a", 5, "z"], ["c", 3, "y"], ["d", 7, null]]);
  assert.deepEqual(tables.whole(old), { k: ["a", "b", "c"], c: [[5, 10, 1], [null, "x", "y"]] });
  assert.deepEqual(tables.changes(now, old), { g: [1], d: [[0, 2], ["z"]], k: ["d"], c: [[7], [null]] });
  assert.deepEqual(tables.changes(old, now), { g: [2], d: [[0, -2], [[null]]], k: ["b"], c: [[10], ["x"]] });
  assert.deepEqual(tables.changes(old, old), {});
  assert.deepEqual([tables.changes([], old), tables.changes(old, [])], [{ g: [0, 1, 2] }, tables.whole(old)]);
});

test("the last states are kept; an app that has another one gets everything", () => {
  const states = new tables.States(3), ids = [];
  for (let i = 0; i < 5; i++) { states.add(100 + i, { x: [["a", i]] }); ids.push(states.list[0].id); }
  assert.ok(ids.every((id, i) => !i || id > ids[i - 1]));
  const ask = since => JSON.parse(states.answer(since));
  assert.deepEqual(ask(ids[2]), { id: ids[4], t: 104, since: ids[2], new: { x: { d: [[2]] } } });
  assert.deepEqual([ask(ids[1]), ask(undefined), ask(NaN)].map(x => x.all), Array(3).fill({ x: { k: ["a"], c: [[4]] } }));
  states.add(200, { x: [["a", 4]] });
  assert.deepEqual(ask(ids[4]), { id: ids[4], t: 200, since: ids[4] }, "nothing new but the time");
});

test("the stops of a TEC trip, as runs", () => {
  const stop = (sequence, x) => ({ sequence, relationship: 0, arrival: null, departure: null, ...x }), late = delay => ({ departure: { delay, time: 1 } });
  const runs = (stops, delay = null, relationship = 0) => tecRuns({ trip: { relationship }, delay, stops });
  assert.equal(runs([stop(1, { relationship: 2 }), stop(2, { relationship: 2 }), stop(3, late(240)), stop(4, { arrival: { delay: 240 } }), stop(5, { relationship: 1 }), stop(6, late(-60)), stop(7, {})]), "2n 2:4 1s 1:-1 1?");
  assert.equal(runs([stop(3, late(90)), stop(7, late(90))], 120), "d2 @3 1:1.5 @7 1:1.5");
  assert.deepEqual([runs([], 120), runs([]), runs([stop(1, late(0))], null, 3)], ["d2", "", "c"]);
});

test("TEC trips: the newest of two, and lists of stops named once", () => {
  const trip = (n, ...stops) => ({ tripId: `gt:tec:${n}`, startDate: "20261230", stops: stops.map((s, i) => ({ sequence: i + 1, stopId: `gs:tec:${s}`, departure: { delay: 0, time: 1 } })) });
  const { t, u } = tecTrips(feed(50, [trip(1, "a", "b"), trip(2, "a", "b"), trip(3, "a", "c"), trip(1, "a", "b", "d")])), made = tables.tecTrips({ u });
  assert.equal(t, 50);
  assert.deepEqual(made.s.map(r => r[0]), ["a b", "a b d", "a c"]);
  const listOf = Object.fromEntries(made.s.map(([list, name]) => [name, list]));
  assert.deepEqual(made.u.map(([key, runs, name]) => [key, runs, listOf[name]]), [["1|20261230", "3:0", "a b d"], ["2|20261230", "2:0", "a b"], ["3|20261230", "2:0", "a c"]]);
});

test("De Lijn on the map: positions, trips under way without one, and trips cancelled", () => {
  const trip = (id, late, ...times) => [id, "20261230", 0, times.map((s, i) => [i + 1, String(i + 1), s, late])];
  const made = tables.lijnMap({ t: 1000, u: [trip("5_10", 130, -60, 60, 200), trip("5_12", 0, -30, 90, 200, 300), trip("7_1", 0, 900, 1000), ["8_1", "20261230", 1, []]] },
    [["7_3", "20261231", 51.00004, 4.5, 3], ["5_10", "20261230", 51.2, 4.4, 5]]);
  assert.deepEqual(made.v, [["5_10|20261230", 512000, 44000, 2], ["7_3|20261231", 510000, 45000, null]]);
  // With the stops around now; the one that leaves in a quarter of an hour is not on the road.
  assert.deepEqual(made.u, [["5_12|20261230", "1 1 0 970;2 2 0 1090;3 3 0 1200"]]);
  assert.deepEqual(made.c, [["8_1|20261230"]]);
});
