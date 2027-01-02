// Short addresses of the lines (lines.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { lineAddresses, numberSlug, type Lines } from "./lines.ts";

const lines = (...list: [network: number, short: string, code: string][]): Lines => ({
  networks: [{ id: "tec", route: "gr:tec:", edition: /-\d+$/ }, { id: "stib", route: "gr:stib:", edition: /-\d+$/ }],
  routes: list.map(([network, short, code]) => ({ network, short, id: `gr:${network ? "stib" : "tec"}:${code}` })),
});

test("a line's address: network, zone, number", () => {
  const m = lines([0, "8", "L0008-24117"], [0, "8", "H1080-22681"], [0, "8/", "H1081-22681"], [0, "8", "H4008-22717"], [0, "10/2", "X9102-1"], [0, "25", "H2025-24310"], [1, "8", "8"]);
  const { of, find } = lineAddresses(m);
  assert.deepEqual(of, ["tec/liege/8", "tec/mons/8", "tec/mons/8-barre", "tec/tournai/8", "tec/luxembourg/10-2", "tec/la-louviere/25", "stib/8"]);
  of.forEach((address, i) => assert.deepEqual(find(address!), [i]));
  assert.deepEqual(find("tec/8"), [0, 1, 3]);
  assert.deepEqual(find("TEC/Liege/8/"), [0]);
  assert.deepEqual(find("tec/l0008"), [0]);
  assert.deepEqual(["tec/liege/9", "tec", "tec/liege", "lijn/8"].flatMap(find), []);
});

test("De Lijn's lines go by province", () => {
  const m = { networks: [{ id: "delijn", route: "gr:delijn:", edition: /$^/ }], routes: [["1", "1001"], ["1", "2001"], ["R40", "2940"]].map(([short, id]) => ({ network: 0, short, id: `gr:delijn:${id}` })) };
  assert.deepEqual(lineAddresses(m).of, ["delijn/antwerpen/1", "delijn/oost-vlaanderen/1", "delijn/oost-vlaanderen/r40"]);
  assert.deepEqual(lineAddresses(m).find("delijn/1"), [0, 1]);
});

test("the address stays when the timetable has a new edition", () => {
  assert.deepEqual(lineAddresses(lines([0, "8", "L0008-24999"])).of, ["tec/liege/8"]);
  // Both editions published at once: the address opens the first, the other keeps its long one.
  const both = lineAddresses(lines([0, "8", "L0008-24117"], [0, "8", "L0008-24999"]));
  assert.deepEqual(both.of, ["tec/liege/8", undefined]);
  assert.deepEqual(both.find("tec/liege/8"), [0]);
});

test("two lines of one number in one zone go by their codes", () => {
  const { of, find } = lineAddresses(lines([0, "8", "L0008-1"], [0, "8", "L1008-1"]));
  assert.deepEqual(of, ["tec/l0008", "tec/l1008"]);
  assert.deepEqual(find("tec/liege/8"), [0, 1]);
  assert.deepEqual(find("tec/l1008"), [1]);
});

test("line numbers fit in an address", () => {
  assert.deepEqual(["M1", "10/2", "8/", "29'", "Été 3", "/"].map(numberSlug), ["m1", "10-2", "8-barre", "29-prime", "ete-3", "barre"]);
});
