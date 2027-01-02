import assert from "node:assert/strict";
import test from "node:test";
import { allStill, mapMoved, moving, still, watchMotion } from "./calm.ts";
import { epochOf } from "./time.ts";

test("vehicles wait for the map to stop, across a series of flicks; the lists of the page do not", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const panel = new EventTarget(), map = new EventTarget(), settle = () => new Promise(resolve => setImmediate(resolve));
  watchMotion(panel as HTMLElement, map as HTMLElement);
  const done: string[] = [], over = new AbortController(), here = new AbortController().signal;
  map.dispatchEvent(new Event("touchstart"));
  allStill().then(() => done.push("vehicles"));
  allStill(over.signal).then(() => done.push("taken over"));
  still(here).then(() => done.push("list"));
  await settle();
  assert.deepEqual(done, ["list"]);
  over.abort();
  await settle();
  assert.deepEqual(done, ["list", "taken over"]);
  for (let flick = 0; flick < 5; flick++) {
    map.dispatchEvent(new Event("touchstart"));
    t.mock.timers.tick(100);
    map.dispatchEvent(new Event("touchend"));
    mapMoved();
    t.mock.timers.tick(350);
  }
  await settle();
  assert.equal(done.length, 2);
  assert.equal(moving(), true);
  t.mock.timers.tick(400);
  await settle();
  assert.deepEqual(done, ["list", "taken over", "vehicles"]);
  // The list waits for its own page, until it is left.
  const left = new AbortController();
  panel.dispatchEvent(new Event("scroll"));
  still(left.signal).then(() => done.push("left"));
  await settle();
  assert.equal(done.length, 3);
  left.abort();
  await settle();
  assert.equal(done.length, 4);
  t.mock.timers.tick(400);
});

test("the time of a stop is the same once its day is remembered, on the days the clocks change too", () => {
  for (const [date, utc] of [["2026-12-14", "2026-12-14T09:00:00Z"], ["2026-07-01", "2026-07-01T08:00:00Z"], ["2026-03-29", "2026-03-29T08:00:00Z"], ["2026-10-25", "2026-10-25T09:00:00Z"]]) {
    for (let i = 0; i < 2; i++) assert.equal(epochOf(date, 600), Date.parse(utc), date);
  }
});
