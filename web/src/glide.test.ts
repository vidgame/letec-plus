import assert from "node:assert/strict";
import { test } from "node:test";
import { Glide } from "./glide.ts";

test("a vehicle slides to its new place, carries on when told the same one, and turns from where it is", () => {
  const g = new Glide();
  g.to([["a", [4, 51], 20_000]], 0);
  assert.deepEqual(g.at("a", 0), [4, 51]);
  assert.deepEqual(g.moving(0, 1000), [], "nowhere to come from");
  g.to([["a", [4.01, 51], 20_000]], 20_000);
  assert.deepEqual(g.at("a", 20_000), [4, 51]);
  g.to([["a", [4.01, 51], 20_000]], 30_000); // the map drawn again half way
  assert.deepEqual(g.at("a", 30_000)!.map(x => +x.toFixed(4)), [4.005, 51]);
  g.to([["a", [4.005, 51.01], 20_000]], 30_000);
  assert.deepEqual(g.at("a", 40_000)!.map(x => +x.toFixed(4)), [4.005, 51.005]);
  assert.deepEqual(g.moving(49_000, 51_000), [["a", [4.005, 51.01]]], "drawn once more where it stops");
  assert.deepEqual(g.moving(51_000, 52_000), []);
});

test("a correction is not a drive, and a vehicle gone is forgotten", () => {
  const g = new Glide();
  g.to([["a", [4, 51], 20_000], ["b", [4, 51], 20_000]], 0);
  g.to([["a", [4.2, 51], 20_000]], 1000);
  assert.deepEqual([g.at("a", 1000), g.at("b", 1000)], [[4.2, 51], undefined]);
});
