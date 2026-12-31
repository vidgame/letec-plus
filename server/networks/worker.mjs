// The test site (halte-test.norlide.com): its static files, and the live data of the STIB and De Lijn under /v1/.
//
// Neither network publishes what the app reads for the TEC: the STIB has its own JSON, and De Lijn 2.8 MB of GTFS-RT
// where nine stops in ten say "no data". Both are cut down here to what the app shows, a few dozen KB for a whole
// network. The app always asks for the whole network: which stop or line someone looks at is never sent.
//
// The TEC keeps its relay (server/cloudflare), which this Worker neither calls nor changes. This one has its own
// BMC_API_KEY secret; without it, it uses the public access.
//
// With a DELIJN_API_KEY secret, the trips of De Lijn come from its own API, with the positions of its vehicles, more
// often and without using up the Belgian Mobility quota. Belgian Mobility, which has no positions, takes over for the
// trips whenever that one fails.
import { compactAlerts, compactTrips, direct, places, placesSince, stibAlerts, stibPaths, stibVehicles, stibWaiting } from "./feeds.mjs";

const MB = 1024 ** 2;
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const STIB = "datasets/stibmivb", DE_LIJN = "gtfs/feed/delijn/rt";
/** `ttl`, in seconds: how long an answer is served again, with a key and without. */
const LIVE = { key: 30, free: 60 }, NEWS = { key: 900, free: 3600 };
const FEEDS = new Map([
  ["/v1/stib/vehicle-position", { source: `${STIB}/rt/VehiclePositions`, limit: 2 * MB, ttl: LIVE, paths: true, make: stibVehicles }],
  ["/v1/stib/trip-update", { source: `${STIB}/rt/WaitingTimes`, limit: 8 * MB, ttl: LIVE, make: stibWaiting }],
  ["/v1/stib/alert", { source: `${STIB}/rt/TravellersInformation`, limit: 4 * MB, ttl: NEWS, make: stibAlerts }],
  ["/v1/delijn/trip-update", { source: `${DE_LIJN}/trip-update`, limit: 16 * MB, ttl: LIVE, make: compactTrips, direct: true }],
  ["/v1/delijn/alert", { source: `${DE_LIJN}/alert`, limit: 16 * MB, ttl: NEWS, make: compactAlerts }],
]);
/** What the map shows of De Lijn, made from its trips and vehicles: whole, or since the one the app has (?since=). */
const TRIPS = "/v1/delijn/trip-update", PLACES = "/v1/delijn/vehicle-position";
/** The most calls allowed, [calls, period]. Belgian Mobility allows 12,000 a day with a key, and the TEC's relay may use
 *  5,760 of the same one; 100 a day without. */
const BUDGET = { key: [[8, MINUTE], [4000, DAY]], free: [[80, DAY]] };
/** De Lijn allows 6,000 calls a minute and 864,000 a day: one every 8 s, 10,800 a day, needs no count. An app that asks
 *  every 20 s always gets something new. It has no alerts there. */
const DIRECT_TTL = 8;
/** States of the map kept to say what changed: two minutes of them. */
const STATES = 15;
const DE_LIJN_API = "https://api.delijn.be/gtfs/v3/realtime?canceled=true&delay=true&position=true";
const HOSTS = { key: "api-management-opendata-production", free: "api-management-discovery-production" };

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/v1/")) return env.ASSETS.fetch(request);
    if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
    if (!FEEDS.has(pathname) && pathname !== PLACES && pathname !== "/v1/status") return new Response("Introuvable\n", { status: 404 });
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
    /** The last states of the map, the newest first. */
    this.states = [];
    state.blockConcurrencyWhile(async () => {
      try {
        this.calls = (await state.storage.get("calls")) ?? [];
        this.paths = await state.storage.get("paths");
      } catch (error) { console.error("Stockage indisponible", error); }
    });
  }

  get access() { return this.env.BMC_API_KEY ? "key" : "free"; }

  async fetch(request) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/v1/status") {
      return Response.json({ access: this.access, calls_24h: this.calls.filter(at => at > Date.now() - DAY).length,
        delijn: this.env.DELIJN_API_KEY ? this.direct ?? "not asked yet" : "no key",
        feeds: Object.fromEntries([...this.cache].map(([path, { at }]) => [path, new Date(at).toISOString()])) }, { headers });
    }
    const result = await this.load(pathname === PLACES ? TRIPS : pathname);
    if (!result.body) return unavailable(result.status, result.retry);
    if (pathname !== PLACES) return this.answer(result);
    const [now] = this.states, since = Number(searchParams.get("since"));
    return this.answer({ body: JSON.stringify(placesSince(now, this.states.find(x => x.id === since))) });
  }

  /** Keeps the state of the map these trips and vehicles make. Its number is never given twice, even after a restart. */
  place(trips, vehicles) {
    this.states = [{ id: Math.max(Date.now(), (this.states[0]?.id ?? 0) + 1), ...places(trips, vehicles) }, ...this.states].slice(0, STATES);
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
    if (result.body) return result;
    // The app itself tells how old the data is, and stops showing it as live after ten minutes.
    return kept && Date.now() - kept.at < 10 * MINUTE ? kept : result;
  }

  answer({ body }) {
    return new Response(body, { headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
  }

  async refresh(path, feed) {
    if (feed.direct && await this.fromDeLijn()) return this.cache.get(path);
    const wait = (this.retryAt.get(path) ?? 0) - Date.now();
    if (wait > 0) return { status: 503, retry: wait / 1000 };
    try {
      if (feed.paths && !(await this.stibPaths())) return { status: 429, retry: this.budgetWait() / 1000 || 30 };
      const answer = await this.call(feed.source, feed.limit);
      if (answer.wait) return { status: 429, retry: answer.wait / 1000 };
      const made = feed.make(answer.bytes, Math.floor(Date.now() / 1000), this.paths?.lines), result = { at: Date.now(), body: JSON.stringify(made) };
      if (path === TRIPS) this.place(made, []);
      this.cache.set(path, result);
      return result;
    } catch (error) {
      console.error(path, error);
      const seconds = error.retry ?? 30;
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
      this.cache.set(TRIPS, { at: Date.now(), ttl: DIRECT_TTL, body: JSON.stringify(trips) });
      this.place(trips, vehicles);
      return true;
    } catch (error) {
      console.error("De Lijn", error);
      // A refused key or a feed the app cannot read will not be right 30 s later.
      const seconds = error.retry ?? (String(error.message).startsWith("unusable") ? 900 : 60);
      this.direct = { at, ok: false, error: error.status ?? (String(error.message).startsWith("unusable") ? error.message : "unreachable or unreadable") };
      this.retryAt.set(DE_LIJN_API, Date.now() + seconds * 1000);
      return false;
    }
  }

  /** Where the stops of each STIB line are, to place its vehicles: read once a day. */
  async stibPaths() {
    if (this.paths && Date.now() - this.paths.at < DAY) return true;
    const [lines, stops] = [await this.call(`${STIB}/static/stopsByLine`, 4 * MB), await this.call(`${STIB}/static/StopDetails`, 4 * MB)];
    if (lines.wait || stops.wait) return !!this.paths; // yesterday's are fine
    this.paths = { at: Date.now(), lines: stibPaths(lines.bytes, stops.bytes) };
    await this.state.storage.put("paths", this.paths).catch(error => console.error("Tracés non enregistrés", error));
    return true;
  }

  /** Milliseconds before another call is allowed, 0 for now. */
  budgetWait() {
    const now = Date.now();
    this.calls = this.calls.filter(at => at > now - DAY);
    return Math.max(...BUDGET[this.access].map(([most, span]) => {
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

  async download(url, limit, headers) {
    const response = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(15_000) });
    if (response.status !== 200) {
      await response.body?.cancel();
      const seconds = Number(response.headers.get("Retry-After")) || ([401, 403, 429].includes(response.status) ? 900 : 30);
      throw Object.assign(new Error(`${response.status} ${url}`), { status: response.status, retry: Math.min(seconds, 86_400) });
    }
    return readAll(response, limit);
  }
}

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
