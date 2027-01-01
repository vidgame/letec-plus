// The live data of the three networks under /v2/, as tables of which only what changed is sent (tables.mjs).
// docs/temps-reel.md explains all of it. Two Workers run this code, each with its own cache and count of calls: that of
// halte.norlide.com (wrangler.live.toml), and that of the test site, which serves its pages too (wrangler.toml).
//
// /v1/ gives the STIB and De Lijn whole each time, as before: for pages opened before /v2/ existed.
//
// Neither network publishes what the app reads for the TEC: the STIB has its own JSON, and De Lijn 2.8 MB of GTFS-RT
// where nine stops in ten say "no data". Both are cut down here to what the app shows, a few dozen KB for a whole
// network. The app always asks for the whole network: which stop or line someone looks at is never sent.
//
// The TEC keeps its relay (server/cloudflare), which the Android app and halte.norlide.com use too: this Worker reads it
// (service binding TEC) and makes its answers lighter, but never changes it. This one has its own BMC_API_KEY secret for
// the two others; without it, it uses the public access.
//
// With a DELIJN_API_KEY secret, the trips of De Lijn come from its own API, with the positions of its vehicles, more
// often and without using up the Belgian Mobility quota. Belgian Mobility, which has no positions, takes over for the
// trips whenever that one fails.
import { compactAlerts, compactTrips, direct, stibAlerts, stibPaths, stibVehicles, stibWaiting, tecAlerts, tecTrips, tecVehicles } from "./feeds.mjs";
import * as tables from "./tables.mjs";

const MB = 1024 ** 2;
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const STIB = "datasets/stibmivb", DE_LIJN = "gtfs/feed/delijn/rt";
/** `ttl`, in seconds: how long an answer is served again, with a key and without. */
const LIVE = { key: 30, free: 60 }, NEWS = { key: 900, free: 3600 };
/** The TEC's relay has its own cache (30 s, 10 min for the alerts): asked a little more often, so as not to add to it. */
const same = seconds => ({ key: seconds, free: seconds });
const FEEDS = new Map([
  ["/v1/stib/vehicle-position", { source: `${STIB}/rt/VehiclePositions`, limit: 2 * MB, ttl: LIVE, paths: true, make: stibVehicles }],
  ["/v1/stib/trip-update", { source: `${STIB}/rt/WaitingTimes`, limit: 8 * MB, ttl: LIVE, make: stibWaiting }],
  ["/v1/stib/alert", { source: `${STIB}/rt/TravellersInformation`, limit: 4 * MB, ttl: NEWS, make: stibAlerts }],
  ["/v1/delijn/trip-update", { source: `${DE_LIJN}/trip-update`, limit: 16 * MB, ttl: LIVE, make: compactTrips, direct: true }],
  ["/v1/delijn/alert", { source: `${DE_LIJN}/alert`, limit: 16 * MB, ttl: NEWS, make: compactAlerts }],
  // Not served as such: whoever wants them whole asks the TEC's relay.
  ["tec/vehicle-position", { tec: "/v1/tec/vehicle-position", limit: 4 * MB, ttl: same(10), make: tecVehicles }],
  ["tec/trip-update", { tec: "/v1/tec/trip-update", limit: 16 * MB, ttl: same(15), make: tecTrips }],
  ["tec/alert", { tec: "/v1/tec/alert", limit: 16 * MB, ttl: same(300), make: tecAlerts }],
]);
const TRIPS = "/v1/delijn/trip-update";
/** Served as tables: the feed each one comes from, and how its tables are made. */
const TABLES = new Map([
  ["/v2/tec/vehicle-position", ["tec/vehicle-position", tables.tecVehicles]],
  ["/v2/tec/trip-update", ["tec/trip-update", tables.tecTrips]],
  ["/v2/tec/alert", ["tec/alert", tables.notices]],
  ["/v2/stib/vehicle-position", ["/v1/stib/vehicle-position", tables.stibVehicles]],
  ["/v2/stib/trip-update", ["/v1/stib/trip-update", tables.stibTimes]],
  ["/v2/stib/alert", ["/v1/stib/alert", tables.notices]],
  ["/v2/delijn/vehicle-position", [TRIPS, tables.lijnMap]],
  ["/v2/delijn/trip-update", [TRIPS, tables.lijnTrips]],
  ["/v2/delijn/alert", ["/v1/delijn/alert", tables.notices]],
]);
/** The most calls allowed, [calls, period]. Belgian Mobility allows 12,000 a day with a key, and the TEC's relay may use
 *  5,760 of the same one; 100 a day without. 6,000: the two live feeds of the STIB every 30 s, day and night. Less for the
 *  test site, which shares the key (BMC_DAILY_CALLS in wrangler.toml). */
const BUDGET = { key: [[8, MINUTE], [6000, DAY]], free: [[80, DAY]] };
/** De Lijn allows 6,000 calls a minute and 864,000 a day: one every 8 s, 10,800 a day, needs no count. An app that asks
 *  every 20 s always gets something new. It has no alerts there. */
const DIRECT_TTL = 8;
/** The TEC's relay leaves a few seconds between two calls upstream (5 by default): with none of its three feeds at hand,
 *  the second has to wait, and the third twice as long. Up to this many seconds in all, it is done here rather than
 *  answering that it failed. */
const SHORT_WAIT = 12;
const DE_LIJN_API = "https://api.delijn.be/gtfs/v3/realtime?canceled=true&delay=true&position=true";
const HOSTS = { key: "api-management-opendata-production", free: "api-management-discovery-production" };

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (!/^\/v[12]\//.test(pathname)) return env.ASSETS.fetch(request);
    if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
    if (!TABLES.has(pathname) && !(pathname.startsWith("/") && FEEDS.has(pathname)) && pathname !== "/v1/status") return new Response("Introuvable\n", { status: 404 });
    return env.NETWORKS.get(env.NETWORKS.idFromName("networks")).fetch(request);
  },
};

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const unavailable = (status, seconds) => new Response("Flux indisponible\n", { status, headers: { ...headers, "Retry-After": String(Math.max(1, Math.ceil(seconds))) } });

/** One for everybody: one cache, one count of the calls made. */
export class NetworksRelay {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.cache = new Map();
    this.pending = new Map();
    this.retryAt = new Map();
    this.calls = [];
    /** The last call to De Lijn's own API, for /v1/status. */
    this.direct = undefined;
    /** By /v2/ path: what was sent last (tables.States), and the reading it comes from. */
    this.states = new Map();
    /** By feed: how its last reading went, for /v1/status. */
    this.health = new Map();
    state.blockConcurrencyWhile(async () => {
      try {
        this.calls = (await state.storage.get("calls")) ?? [];
        this.paths = await state.storage.get("paths");
      } catch (error) { console.error("Stockage indisponible", error); }
    });
  }

  /** What this Worker may call: with a key, its own share of the day when it has one. */
  get budget() {
    const [minute, day] = BUDGET.key;
    return this.access === "free" ? BUDGET.free : [minute, [Number(this.env.BMC_DAILY_CALLS) || day[0], DAY]];
  }

  get access() { return this.env.BMC_API_KEY ? "key" : "free"; }

  async fetch(request) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/v1/status") {
      return Response.json({ access: this.access, calls_24h: this.calls.filter(at => at > Date.now() - DAY).length,
        delijn: this.env.DELIJN_API_KEY ? this.direct ?? "not asked yet" : "no key",
        feeds: Object.fromEntries(this.health) }, { headers });
    }
    const [feed, make] = TABLES.get(pathname) ?? [pathname];
    const result = await this.load(feed);
    if (!result.made) return unavailable(result.status, result.retry);
    if (!make) return this.answer(JSON.stringify(result.made));
    let kept = this.states.get(pathname);
    if (!kept) this.states.set(pathname, kept = { list: new tables.States() });
    if (kept.from !== result) {
      kept.list.add(result.made.t, make(result.made, result.vehicles ?? []));
      kept.from = result;
    }
    return this.answer(kept.list.answer(Number(searchParams.get("since"))));
  }

  /** An answer still fresh, a new one, or the last one for ten minutes; {status, retry} without any. */
  async load(pathname) {
    const feed = FEEDS.get(pathname), kept = this.cache.get(pathname);
    if (kept && Date.now() - kept.at < (kept.ttl ?? feed.ttl[this.access]) * 1000) return kept;
    // One call for everyone who waits for the same feed.
    let pending = this.pending.get(pathname);
    if (!pending) {
      pending = this.refresh(pathname, feed).finally(() => this.pending.delete(pathname));
      this.pending.set(pathname, pending);
    }
    const result = await pending;
    if (result.made) return result;
    // The app itself tells how old the data is, and stops showing it as live after ten minutes.
    return kept && Date.now() - kept.at < 10 * MINUTE ? kept : result;
  }

  answer(body) {
    return new Response(body, { headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
  }

  async refresh(path, feed) {
    if (feed.direct && await this.fromDeLijn()) return this.cache.get(path);
    const wait = (this.retryAt.get(path) ?? 0) - Date.now();
    if (wait > 0) return { status: 503, retry: wait / 1000 };
    try {
      if (feed.paths && !(await this.stibPaths())) return { status: 429, retry: this.budgetWait() / 1000 || 30 };
      const answer = feed.tec ? { bytes: await this.fromTec(feed) } : await this.call(feed.source, feed.limit);
      if (answer.wait) return { status: 429, retry: answer.wait / 1000 };
      const made = feed.make(answer.bytes, Math.floor(Date.now() / 1000), this.paths?.lines), result = { at: Date.now(), made };
      this.cache.set(path, result);
      const { t, ...lists } = made;
      this.health.set(path, { at: new Date().toISOString(), ok: true, bytes: answer.bytes.length, data_from: new Date(t * 1000).toISOString(), entries: Object.keys(Object.values(lists)[0]).length });
      return result;
    } catch (error) {
      console.error(path, error);
      const seconds = error.retry ?? (String(reason(error)).startsWith("unusable") ? 300 : 30);
      this.health.set(path, { ...this.health.get(path), at: new Date().toISOString(), ok: false, error: reason(error) });
      this.retryAt.set(path, Date.now() + seconds * 1000);
      return { status: 503, retry: seconds };
    }
  }

  /** Keeps what De Lijn's own API says now. False without a key, or while it does not work. */
  async fromDeLijn() {
    const key = this.env.DELIJN_API_KEY;
    if (!key || Date.now() < (this.retryAt.get(DE_LIJN_API) ?? 0)) return false;
    const at = new Date().toISOString();
    try {
      const bytes = await this.download(DE_LIJN_API, 16 * MB, { "Ocp-Apim-Subscription-Key": key });
      const { trips, vehicles, positions, age } = direct(bytes, Math.floor(Date.now() / 1000));
      this.direct = { at, ok: true, trips: trips.u.length, positions, vehicles: vehicles.length, median_age: age, bytes: bytes.length };
      this.cache.set(TRIPS, { at: Date.now(), ttl: DIRECT_TTL, made: trips, vehicles });
      return true;
    } catch (error) {
      console.error("De Lijn", error);
      // A refused key or a feed the app cannot read will not be right 30 s later.
      const seconds = error.retry ?? (String(reason(error)).startsWith("unusable") ? 900 : 60);
      this.direct = { at, ok: false, error: reason(error) };
      this.retryAt.set(DE_LIJN_API, Date.now() + seconds * 1000);
      return false;
    }
  }

  /** Where the stops of each STIB line are, to place its vehicles: read once a day. Those of the day before stay good when they cannot be read. */
  async stibPaths() {
    if (this.paths && (Date.now() - this.paths.at < DAY || Date.now() < (this.retryAt.get("paths") ?? 0))) return true;
    try {
      const [lines, stops] = [await this.call(`${STIB}/static/stopsByLine`, 4 * MB), await this.call(`${STIB}/static/StopDetails`, 4 * MB)];
      if (lines.wait || stops.wait) return !!this.paths;
      this.paths = { at: Date.now(), lines: stibPaths(lines.bytes, stops.bytes) };
    } catch (error) {
      if (!this.paths) throw error;
      console.error("Tracés de la veille gardés", error);
      // Not at every reading of the positions: these two calls count in the day's budget.
      this.retryAt.set("paths", Date.now() + Math.max(3600, error.retry ?? 0) * 1000);
      return true;
    }
    await this.state.storage.put("paths", this.paths).catch(error => console.error("Tracés non enregistrés", error));
    return true;
  }

  /** Milliseconds before another call is allowed, 0 for now. */
  budgetWait() {
    const now = Date.now();
    this.calls = this.calls.filter(at => at > now - DAY);
    return Math.max(...this.budget.map(([most, span]) => {
      const recent = this.calls.filter(at => at > now - span);
      return recent.length < most ? 0 : recent.at(-most) + span - now;
    }));
  }

  async call(source, limit) {
    const wait = this.budgetWait();
    if (wait > 0) return { wait };
    this.calls.push(Date.now());
    await this.state.storage.put("calls", this.calls).catch(() => {});
    const key = this.env.BMC_API_KEY;
    return { bytes: await this.download(`https://${HOSTS[this.access]}.azure-api.net/api/${source}${source.startsWith("gtfs/") ? "?format=protobuf" : ""}`,
      limit, key ? { "bmc-partner-key": key } : {}) };
  }

  /** From the TEC's relay, as the Android app gets it. No key here, and nothing counted: that relay sees to it. */
  async fromTec({ tec, limit }) {
    if (!this.env.TEC) throw new Error("unusable: no TEC binding");
    const path = tec.slice("/v1/".length);
    for (let waited = 0; ;) {
      try {
        return await this.download(`https://letec-relay${tec}`, limit, {}, this.env.TEC);
      } catch (error) {
        // With a recent answer, nobody waits: load() gives that one.
        const kept = this.cache.get(path);
        // The alerts let the delays go first: both would otherwise come back at the same moment.
        const seconds = error.retry + (path === "tec/alert" ? 1 : 0);
        if (error.status !== 429 || !(waited + seconds <= SHORT_WAIT) || (kept && Date.now() - kept.at < 10 * MINUTE)) throw error;
        waited += seconds;
        await new Promise(resolve => setTimeout(resolve, seconds * 1000));
      }
    }
  }

  async download(url, limit, headers, through = globalThis) {
    const response = await through.fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(15_000) });
    if (response.status !== 200) {
      await response.body?.cancel();
      const seconds = Number(response.headers.get("Retry-After")) || ([401, 403, 429].includes(response.status) ? 900 : 30);
      throw Object.assign(new Error(`${response.status} ${url}`), { status: response.status, retry: Math.min(seconds, 86_400) });
    }
    return readAll(response, limit);
  }
}

/** What went wrong, for /v1/status: never an address, which could hold more than it should. */
const reason = error => error.status ?? (String(error.message).startsWith("unusable") ? error.message : "unreachable or unreadable");

async function readAll(response, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw new Error("Taille maximale dépassée");
    chunks.push(chunk);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}
