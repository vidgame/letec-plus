// Run with: node --test server/cloudflare/test/*.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { TecRelay } from "../worker.mjs";
import { feed, sqlStorage } from "./helpers.mjs";

// crypto.subtle.timingSafeEqual only exists on Cloudflare.
crypto.subtle.timingSafeEqual ??= (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

// `storage` reuses the storage of an earlier relay: a new instance of the same Durable Object.
function relay(stored = {}, env = {}, storage = { values: new Map(Object.entries(stored)), sql: sqlStorage() }) {
  let alarm = null;
  const values = storage.values;
  let ready;
  const state = {
    storage: {
      sql: storage.sql,
      get: async keys => new Map(keys.map(key => [key, values.get(key)])),
      put: async (key, value) => typeof key === "string" ? values.set(key, value) : Object.entries(key).forEach(([k, v]) => values.set(k, v)),
      getAlarm: async () => alarm,
      setAlarm: async at => { alarm = at; },
    },
    blockConcurrencyWhile: fn => (ready = fn()),
  };
  const object = new TecRelay(state, { BMC_API_KEY: "key", LETEC_HISTORY_TOKEN: "t".repeat(32), ...env });
  return { object, ready: () => ready, alarm: () => alarm, storage };
}

test("collection is on by default with a Belgian Mobility key, and stays off once switched off", async () => {
  const on = relay();
  await on.ready();
  assert.ok(on.alarm());
  const off = relay({ settings: { collect_delays: false } });
  await off.ready();
  assert.equal(off.alarm(), null);
  const noKey = relay({}, { BMC_API_KEY: "" });
  await noKey.ready();
  assert.equal(noKey.alarm(), null);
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
  object.delays.flush({ all: true });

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
  assert.equal(alarm(), null, "not armed: a key saved in /admin arms it");
  await object.alarm();
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(alarm(), null);
});

test("trips in progress survive a restart of the Durable Object", async t => {
  const now = Math.floor(Date.now() / 1000);
  const today = new Date().toISOString().slice(0, 10).replaceAll("-", ""); // not purged
  const running = feed(now - 1200, [{ tripId: "T1", startDate: today, routeId: "R1", stops: [
    { sequence: 1, stopId: "S1", arrival: { delay: 60, time: now - 1500 } },
    { sequence: 2, stopId: "S2", arrival: { delay: 120, time: now - 1300 } },
  ] }]);
  let body = running;
  t.mock.method(globalThis, "fetch", async () => new Response(body, { status: 200 }));
  const first = relay({ settings: { collect_delays: true, min_interval_seconds: 0 } });
  await first.ready();
  await first.object.alarm();
  assert.equal(first.object.delays.status().inMemory, 1);
  assert.ok(first.storage.values.get("delay_live"), "saved after the snapshot");

  // Cloudflare restarts the object: a new instance on the same storage, then T1 has left the feed for 20 min.
  const second = relay({}, {}, first.storage);
  await second.ready();
  assert.equal(second.object.restored, 1);
  body = feed(now, []);
  await second.object.alarm();
  const status = await (await second.object.fetch(new Request("https://relay/history/status"))).json();
  assert.equal(status.trips, 1, "written once gone");
  assert.equal(status.inMemory, 0);
  const row = second.object.delays.page()[0];
  assert.equal(row.trip_id, "T1");
  assert.deepEqual(JSON.parse(row.stops).map(stop => stop[3]), [60, 120]);
});

test("a refused call is tried again within a minute", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  const { object, ready, alarm } = relay({ settings: { collect_delays: true } });
  await ready();
  const before = Date.now();
  await object.alarm();
  assert.ok(alarm() - before <= 61_000, "retry soon");
  const status = await (await object.fetch(new Request("https://relay/history/status"))).json();
  assert.equal(status.last_attempt.status, 503);
});

test("public status, and history for a GitHub Actions token from the main branch", async t => {
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", publicKey)), kid: "k1" };
  const keyFetch = t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url, "https://token.actions.githubusercontent.com/.well-known/jwks");
    return Response.json({ keys: [jwk] });
  });
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const sign = async (claims, kid = "k1") => {
    const body = `${encode({ alg: "RS256", kid })}.${encode(claims)}`;
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(body));
    return `${body}.${Buffer.from(signature).toString("base64url")}`;
  };
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: "https://token.actions.githubusercontent.com", aud: "letec-relay", exp: now + 300,
    repository: "vidgame/letec-plus", ref: "refs/heads/main" };
  const { object, ready } = relay({ settings: { collect_delays: true } },
    { LETEC_HISTORY_TOKEN: "", LETEC_HISTORY_REPOSITORY: "vidgame/letec-plus" });
  await ready();
  const get = async (token, path = "/history/trips") =>
    object.fetch(new Request(`https://relay${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }));

  const status = await (await get(null, "/history/status")).json();
  assert.equal(status.collecting, true);
  assert.equal(status.trips, 0);
  assert.equal((await get(await sign(claims))).status, 200);
  assert.equal((await get(await sign({ ...claims, ref: "refs/heads/feature" }))).status, 401);
  assert.equal((await get(await sign({ ...claims, repository: "someone/fork" }))).status, 401);
  assert.equal((await get(await sign({ ...claims, aud: "other" }))).status, 401);
  assert.equal((await get(await sign({ ...claims, exp: now - 600 }))).status, 401);
  const forged = (await sign(claims)).split(".");
  forged[1] = encode({ ...claims, repository: "vidgame/letec-plus", ref: "refs/heads/main", extra: 1 });
  assert.equal((await get(forged.join("."))).status, 401);
  assert.equal((await get("t".repeat(32))).status, 401, "no static token configured");
  // Unknown key ids do not make the relay fetch GitHub's keys on every request.
  const fetches = keyFetch.mock.callCount();
  for (const kid of ["k2", "k3", "k4"]) assert.equal((await get(await sign(claims, kid))).status, 401);
  assert.equal(keyFetch.mock.callCount(), fetches);
});

test("browsers get CORS (and gzip when it helps), the app gets the same response as before", async t => {
  const now = Math.floor(Date.now() / 1000);
  const trips = Array.from({ length: 40 }, (_, i) => ({ tripId: `T${i}`, startDate: "20251206", routeId: "R1", stops: [
    { sequence: 1, stopId: "S1", arrival: { delay: 45, time: now } },
  ] }));
  t.mock.method(globalThis, "fetch", async () => new Response(feed(now, trips), { status: 200 }));
  const { object, ready } = relay({ settings: { collect_delays: false } });
  await ready();
  const url = "https://relay/v1/tec/trip-update";
  const app = await object.fetch(new Request(url));
  assert.equal(app.status, 200);
  assert.equal(app.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(app.headers.get("Content-Encoding"), null);
  const browser = await object.fetch(new Request(url, { headers: { Origin: "https://vidgame.github.io", "Accept-Encoding": "gzip" } }));
  assert.equal(browser.status, 200);
  assert.equal(browser.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(browser.headers.get("Content-Encoding"), "gzip");
  const { default: worker } = await import("../worker.mjs");
  const preflight = await worker.fetch(new Request(url, { method: "OPTIONS" }), {});
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "*");
});
