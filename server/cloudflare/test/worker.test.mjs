// Run with: node --test server/cloudflare/test/*.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { TecRelay } from "../worker.mjs";
import { feed, sqlStorage } from "./helpers.mjs";

// crypto.subtle.timingSafeEqual only exists on Cloudflare.
crypto.subtle.timingSafeEqual ??= (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

function relay(stored = {}, env = {}) {
  let alarm = null;
  const values = new Map(Object.entries(stored));
  let ready;
  const state = {
    storage: {
      sql: sqlStorage(),
      get: async keys => new Map(keys.map(key => [key, values.get(key)])),
      put: async (key, value) => typeof key === "string" ? values.set(key, value) : Object.entries(key).forEach(([k, v]) => values.set(k, v)),
      getAlarm: async () => alarm,
      setAlarm: async at => { alarm = at; },
    },
    blockConcurrencyWhile: fn => (ready = fn()),
  };
  const object = new TecRelay(state, { BMC_API_KEY: "key", LETEC_HISTORY_TOKEN: "t".repeat(32), ...env });
  return { object, ready: () => ready, alarm: () => alarm };
}

test("collection stays off by default", async () => {
  const { ready, alarm } = relay();
  await ready();
  assert.equal(alarm(), null);
});

test("each alarm reads trip-update once and stores finished trips", async t => {
  const now = Math.floor(Date.now() / 1000);
  const snapshot = feed(now, [{ tripId: "T1", startDate: "20251206", routeId: "R1", stops: [
    { sequence: 1, stopId: "S1", arrival: { delay: 45, time: now - 600 } },
  ] }]);
  const calls = [];
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    return new Response(snapshot, { status: 200 });
  });
  const { object, ready, alarm } = relay({ settings: { collect_delays: true } });
  await ready();
  assert.ok(alarm(), "armed at start");
  await object.alarm();
  await object.alarm(); // within the cache TTL: no second call, no second ingest
  assert.equal(calls.length, 1);
  assert.match(calls[0], /trip-update/);
  assert.equal(object.delays.status().inMemory, 1);
  object.delays.flush(now + 3600);

  const unauthorized = await object.fetch(new Request("https://relay/history/trips"));
  assert.equal(unauthorized.status, 401);
  const response = await object.fetch(new Request("https://relay/history/trips?since=20251201", {
    headers: { Authorization: `Bearer ${"t".repeat(32)}` },
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Letec-Next"), "20251206|T1");
  const [row] = (await response.text()).split("\n").map(line => JSON.parse(line));
  assert.deepEqual(JSON.parse(row.stops), [[1, "S1", "a", 45, now - 600, 0, 1]]);
});

test("no collection without a Belgian Mobility key", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 500 }));
  const { object, ready, alarm } = relay({ settings: { collect_delays: true } }, { BMC_API_KEY: "" });
  await ready();
  await object.alarm();
  assert.equal(fetch.mock.callCount(), 0);
  assert.ok(alarm(), "still re-armed, so it starts once a key is set");
});
