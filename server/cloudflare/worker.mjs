import { APP_NAME, dashboard } from "./dashboard.mjs";
import { DelayCollector, MAX_HISTORY_DAYS } from "./delay-history.mjs";
import { decodeTripUpdates } from "./gtfs-rt.mjs";
import { verifyGitHubToken } from "./github-oidc.mjs";

const defaults = { enabled: true, min_interval_seconds: 5, cache_ttl_seconds: 30, alert_cache_seconds: 600, max_calls_per_minute: 4, api_key: "",
  // Delay history (docs/prevision-retards.md). On by default, switched off in /admin; only runs with a Belgian Mobility key.
  collect_delays: true, delay_collect_seconds: 300, delay_history_days: MAX_HISTORY_DAYS };
const booleanSettings = new Set(["enabled", "collect_delays"]);
// Trips in progress of the delay collection, gzipped, under one storage key (2 MB limit per value).
const LIVE_KEY = "delay_live";
const LIVE_MAX_BYTES = 1_900_000;
const feeds = new Map([
  ["/v1/tec/vehicle-position", 2 * 1024 ** 2],
  ["/v1/tec/trip-update", 8 * 1024 ** 2],
  ["/v1/tec/alert", 8 * 1024 ** 2],
]);
const minute = 60_000;
const day = 24 * 60 * minute;
const historyDays = 30;
const dateKey = time => new Date(time).toISOString().slice(0, 10);
// The feeds are public and read-only: any site (the app's website included) may read them. /admin never gets these.
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "ETag, Retry-After, X-Letec-Source" };
// Web browsers always send Origin to the relay; the Android app never does. Everything added for the website (CORS,
// gzip) is keyed on it, so the app gets byte for byte the responses it got before the website existed.
const isBrowser = request => request.headers.has("Origin");
const corsFor = request => isBrowser(request) ? cors : {};
const unavailable = (request, status, seconds) => new Response("Flux TEC indisponible\n", {
  status, headers: { ...corsFor(request), "Retry-After": String(seconds), "Cache-Control": "no-store" },
});

export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/healthz" && request.method === "GET") return new Response("ok\n");
    if (feeds.has(path) && request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: {
        ...cors, "Access-Control-Allow-Methods": "GET", "Access-Control-Allow-Headers": "If-None-Match",
        "Access-Control-Max-Age": "86400",
      } });
    }
    if ((feeds.has(path) && request.method === "GET") || path === "/admin" || path === "/admin/settings" ||
        ((path === "/history/trips" || path === "/history/status") && request.method === "GET")) {
      return env.RELAY.get(env.RELAY.idFromName("tec")).fetch(request);
    }
    return new Response("Introuvable", { status: 404 });
  },

  // Cron trigger (wrangler.toml): wakes the relay even when no app uses it. Cloudflare gives up on an alarm after
  // 6 failures, so after an outage of its storage nothing else would start the collection again.
  async scheduled(_controller, env) {
    const response = await env.RELAY.get(env.RELAY.idFromName("tec")).fetch(new Request("https://relay/history/status"));
    await response.body?.cancel();
  },
};

export class TecRelay {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.cache = new Map();
    this.pending = new Map();
    this.feedRetry = new Map();
    this.generation = 0;
    // Shown by /history/status. Cloudflare restarts the object every few minutes, even under load: the trips in
    // progress are therefore saved after each snapshot and restored here.
    this.startedAt = Math.floor(Date.now() / 1000);
    this.alarms = 0;
    this.sql = state.storage.sql;
    // Until the storage has been read, and for as long as Cloudflare refuses it (daily quota used up, storage full),
    // the live feeds work from memory with the default settings. See open() and heal().
    this.settings = { ...defaults, api_key: env.BMC_API_KEY || "" };
    this.key = null;
    this.budget = { calls: [], publicCalls: [], last: 0, publicRetry: 0, subscribedRetry: 0 };
    this.delays = null;
    this.restored = 0;
    this.loaded = false; // the stored settings are known
    this.degraded = false; // the storage refused something: heal() tries again
    this.lastAlarm = Date.now();
    this.healAt = 0;
    state.blockConcurrencyWhile(() => this.open());
  }

  // Reads the stored state. Never throws: on 21 December 2026 the daily quota of rows read was used up, this failed
  // in the constructor, and every request was refused until 00:00 UTC, live feeds included.
  async open() {
    this.healAt = Date.now() + minute;
    try {
      if (!this.loaded) await this.readStorage();
      this.degraded = false;
      await this.armCollector();
    } catch (error) {
      this.degraded = true;
      console.error("Stockage indisponible : temps réel servi sans lui", error);
    }
  }

  async readStorage() {
    const { storage } = this.state;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS usage_daily (
      date TEXT NOT NULL, feed TEXT NOT NULL, metric TEXT NOT NULL, total INTEGER NOT NULL,
      PRIMARY KEY (date, feed, metric)
    ) WITHOUT ROWID`);
    const values = await storage.get(["settings", "budget", "key", LIVE_KEY]);
    const secret = this.env.BMC_API_KEY || "";
    const { api_key: legacyKey, ...stored } = values.get("settings") || {};
    // A key typed in /admin is kept with the secret it replaced. Once the BMC_API_KEY secret changes, the
    // secret wins again: rotating it with wrangler always takes effect.
    let key = values.get("key");
    if (!key && legacyKey !== undefined) {
      // Earlier versions saved the key with the other settings, even when it only came from the secret.
      key = legacyKey === secret ? null : { value: legacyKey, secret };
      await storage.put({ settings: stored, ...(key ? { key } : {}) });
    }
    const delays = new DelayCollector(this.sql);
    let restored = 0;
    if (values.get(LIVE_KEY)) {
      try {
        restored = delays.restore(await gunzipJson(values.get(LIVE_KEY)));
      } catch (error) {
        console.error("Courses en cours illisibles", error);
      }
    }
    // Everything was read: replace the defaults in one go.
    this.key = key && key.secret === secret ? key : null;
    this.settings = { ...defaults, ...stored, api_key: this.key ? this.key.value : secret };
    this.settings.delay_history_days = Math.min(this.settings.delay_history_days, MAX_HISTORY_DAYS);
    const budget = values.get("budget");
    if (budget && budget.last >= this.budget.last) this.budget = budget;
    this.delays = delays;
    this.restored = restored;
    this.loaded = true;
  }

  // Called by every request, acts at most once a minute: reads the storage again after a failure, and arms the
  // collection again when its alarm is long overdue.
  async heal() {
    if (Date.now() < this.healAt) return;
    const late = this.collecting() && Date.now() - this.lastAlarm > (2 * this.settings.delay_collect_seconds + 60) * 1000;
    if (this.degraded || late) await this.open();
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    await this.heal();
    if (!this.loaded && !feeds.has(path)) {
      return new Response("Stockage du relais indisponible\n", { status: 503, headers: { "Retry-After": "60", "Cache-Control": "no-store" } });
    }
    if (path.startsWith("/admin")) return this.admin(request, path);
    if (path === "/history/trips") return this.history(request);
    if (path === "/history/status") return this.historyStatus();
    // Without the stored budget, the public access (80 calls a day) could be used up without knowing it.
    if (!this.settings.enabled || (!this.loaded && !this.settings.api_key)) return unavailable(request, 503, 60);
    const result = await this.load(path, true);
    if (!result.body) {
      if (result.status === 429) this.record(path, "rate_limited");
      return unavailable(request, result.status, result.retry);
    }
    const validators = (request.headers.get("If-None-Match") || "").split(",");
    // The gzip copy has its own ETag (a different representation); either one validates the cached body.
    const unchanged = validators.some(tag => ["*", result.etag, gzipEtag(result.etag)].includes(tag.trim().replace(/^W\//, "")));
    // Only web browsers get gzip: they always send Origin to the relay, the Android app never does. For a request
    // without Origin the response is exactly what it was before gzip existed (same bytes, same headers), and the
    // compressed copy is made on the first browser request, so no app request ever waits for it.
    const browser = isBrowser(request);
    const gzip = browser && !unchanged && acceptsGzip(request.headers.get("Accept-Encoding")) ? await gzipOf(result) : null;
    return new Response(unchanged ? null : gzip || result.body, {
      status: unchanged ? 304 : 200,
      ...(gzip ? { encodeBody: "manual" } : {}),
      headers: {
        ...corsFor(request), "Content-Type": "application/protobuf", "Cache-Control": "no-cache",
        "X-Letec-Source": result.source, ETag: gzip ? gzipEtag(result.etag) : result.etag,
        ...(browser ? { Vary: "Origin, Accept-Encoding", "X-Content-Type-Options": "nosniff" } : {}),
        ...(gzip ? { "Content-Encoding": "gzip" } : {}),
      },
    });
  }

  // Cached feed, or one upstream call shared by every caller waiting for the same feed.
  async load(path, countHit) {
    const cached = this.cache.get(path);
    const ttl = path === "/v1/tec/alert" ? this.settings.alert_cache_seconds : this.settings.cache_ttl_seconds;
    if (cached && Date.now() - cached.at < ttl * 1000) {
      if (countHit) this.record(path, "cache_hits");
      return cached;
    }
    const generation = this.generation;
    let pending = this.pending.get(path);
    if (!pending) {
      pending = this.refresh(path, generation);
      this.pending.set(path, pending);
    }
    let result;
    try {
      result = await pending;
    } finally {
      if (this.pending.get(path) === pending) this.pending.delete(path);
    }
    return generation === this.generation ? result : { status: 503, retry: 1 };
  }

  collecting() {
    return this.settings.collect_delays && this.settings.enabled && Boolean(this.settings.api_key);
  }

  // Called at start and after each settings change: a new key, or the collection switched on, starts it.
  async armCollector() {
    if (this.collecting() && !(await this.state.storage.getAlarm())) {
      await this.state.storage.setAlarm(Date.now() + 1000);
    }
  }

  // Every delay_collect_seconds while collecting: reads trip-update (through the shared cache and budget) and keeps
  // the delays. Needs a Belgian Mobility key: the public access allows about 80 calls a day.
  //
  // A trip is written once it has been missing from the snapshots for 15 min, so the trips in progress must outlive
  // the instance: Cloudflare drops an idle Durable Object from memory after 10 s, and restarts it every few minutes
  // even when busy. They are saved after each snapshot (saveDelays) and restored by the constructor.
  async alarm() {
    this.lastAlarm = Date.now();
    await this.heal();
    if (!this.loaded || !this.collecting()) return; // not re-armed: armCollector starts it again
    const started = Date.now();
    this.alarms++;
    let wait = this.settings.delay_collect_seconds;
    try {
      // First, so that a full storage can still make room for the new trips.
      const now = Math.floor(Date.now() / 1000);
      const today = dateKey(now * 1000);
      if (this.delayPurgeDate !== today) {
        this.delays.purge(now, this.settings.delay_history_days);
        this.delayPurgeDate = today;
      }
      // A snapshot the apps fetched since the last collection is used as is: no upstream call.
      const cached = this.cache.get("/v1/tec/trip-update");
      const fresh = cached && cached !== this.lastCollected && Date.now() - cached.at < wait * 1000;
      const result = fresh ? cached : await this.load("/v1/tec/trip-update", false);
      this.lastAttempt = { at: Math.floor(Date.now() / 1000), status: result.body ? 200 : result.status,
        ms: Date.now() - started, cached: Boolean(fresh) };
      if (!result.body) {
        // Shared budget used up by the apps, or TEC unavailable: try again soon rather than in 5 min.
        this.record("/v1/tec/delay-history", "rate_limited");
        wait = Math.min(wait, Math.max(15, Math.min(60, result.retry || 30)));
      } else if (result !== this.lastCollected) {
        this.lastCollected = result;
        if (this.delays.ingest(decodeTripUpdates(result.body))) {
          this.record("/v1/tec/delay-history", "snapshots");
          if (this.delays.flush()) this.record("/v1/tec/delay-history", "writes");
          await this.saveDelays();
        }
      }
    } catch (error) {
      this.record("/v1/tec/delay-history", "errors");
      // /history/status is public: only say that it failed; the message stays in the Worker logs.
      this.lastAttempt = { at: Math.floor(Date.now() / 1000), error: true };
      console.error("Collecte des retards", error);
    } finally {
      try {
        await this.state.storage.setAlarm(Date.now() + wait * 1000);
      } catch (error) {
        this.degraded = true; // heal() arms it again
        console.error("Alarme refusée", error);
      }
    }
  }

  // One storage row per snapshot (gzipped JSON, ~0.2 MB), instead of one row per trip in progress.
  async saveDelays() {
    const bytes = await gzipJson(this.delays.save());
    this.savedBytes = bytes.byteLength;
    if (bytes.byteLength > LIVE_MAX_BYTES) {
      console.warn("Courses en cours trop volumineuses pour être sauvegardées", bytes.byteLength);
      return;
    }
    await this.state.storage.put(LIVE_KEY, bytes);
  }

  // GET /history/status — public counters only (no trip data), to check the collection from anywhere.
  historyStatus() {
    const { perDay, ...status } = this.delays.status();
    return Response.json({ collecting: this.collecting(), interval_seconds: this.settings.delay_collect_seconds,
      keep_days: this.settings.delay_history_days, instance_since: this.startedAt, alarms: this.alarms,
      restored: this.restored, saved_bytes: this.savedBytes ?? null, storage_bytes: this.sql.databaseSize ?? null,
      last_attempt: this.lastAttempt ?? null, ...status,
      per_day: perDay.slice(-14) },
    { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  }

  // Who may read the history: the LETEC_HISTORY_TOKEN secret (manual runs), or a GitHub Actions OIDC token from
  // the main branch of LETEC_HISTORY_REPOSITORY (the scheduled workflow: no secret to copy anywhere).
  async historyAllowed(request) {
    const supplied = request.headers.get("Authorization") || "";
    const token = this.env.LETEC_HISTORY_TOKEN;
    if (token && token.length >= 32) {
      const expected = new TextEncoder().encode(`Bearer ${token}`);
      const actual = new TextEncoder().encode(supplied);
      if (actual.length === expected.length && crypto.subtle.timingSafeEqual(actual, expected)) return true;
    }
    const repository = this.env.LETEC_HISTORY_REPOSITORY;
    if (!repository || !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(supplied)) return false;
    try {
      await verifyGitHubToken(supplied.slice(7), { repository, audience: "letec-relay", ref: "refs/heads/main" });
      return true;
    } catch (error) {
      console.warn("Jeton GitHub refusé", error.message);
      return false;
    }
  }

  // GET /history/trips?since=YYYYMMDD&after=date|trip — NDJSON pages for server/delay_stats.py.
  // The next page starts after the X-Letec-Next header.
  async history(request) {
    const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (!this.env.LETEC_HISTORY_REPOSITORY && (this.env.LETEC_HISTORY_TOKEN || "").length < 32) {
      return new Response("Historique indisponible", { status: 503, headers });
    }
    if (!(await this.historyAllowed(request))) return new Response("Jeton requis", { status: 401, headers });
    const params = new URL(request.url).searchParams;
    const since = params.get("since") || "00000000";
    const after = params.get("after") || "";
    if (!/^\d{8}$/.test(since) || after.length > 300) return new Response("Paramètres invalides", { status: 400, headers });
    const rows = this.delays.page({ since, after, limit: 1000 });
    const last = rows.at(-1);
    if (last) headers["X-Letec-Next"] = `${last.service_date}|${last.trip_id}`;
    return new Response(rows.map(row => JSON.stringify(row)).join("\n"), {
      headers: { ...headers, "Content-Type": "application/x-ndjson; charset=utf-8" },
    });
  }

  async refresh(path, generation) {
    const now = Date.now();
    const settings = this.settings;
    const budget = this.budget;
    const key = now >= budget.subscribedRetry ? settings.api_key : "";
    budget.calls = budget.calls.filter(at => at > now - minute);
    budget.publicCalls = budget.publicCalls.filter(at => at > now - day);
    let next = budget.last + settings.min_interval_seconds * 1000;
    if (budget.calls.length >= settings.max_calls_per_minute) {
      next = Math.max(next, budget.calls.at(-settings.max_calls_per_minute) + minute);
    }
    if (!key) {
      let publicNext = budget.publicRetry;
      if (budget.publicCalls.length >= 80) publicNext = Math.max(publicNext, budget.publicCalls[0] + day);
      if (settings.api_key) publicNext = Math.min(publicNext, budget.subscribedRetry);
      next = Math.max(next, publicNext);
    }
    if (next > now) {
      return { status: 429, retry: Math.ceil((next - now) / 1000) };
    }
    const retryAt = this.feedRetry.get(path) || 0;
    if (retryAt > now) return { status: 503, retry: Math.ceil((retryAt - now) / 1000) };
    budget.last = now;
    budget.calls.push(now);
    if (!key) budget.publicCalls.push(now);
    await this.saveBudget();
    if (generation !== this.generation) return { status: 503, retry: 1 };
    const host = key ? "api-management-opendata-production" : "api-management-discovery-production";
    const endpoint = path.split("/").at(-1);
    this.record(path, "upstream_calls");
    try {
      const headers = { Accept: "application/protobuf" };
      if (key) headers["bmc-partner-key"] = key;
      const response = await fetch(`https://${host}.azure-api.net/api/gtfs/feed/tec/rt/${endpoint}?format=protobuf`, {
        headers, redirect: "manual", signal: AbortSignal.timeout(8000),
      });
      if (response.status === 200) {
        const body = await readFeed(response, feeds.get(path));
        const result = { body, at: Date.now(), etag: `"${crypto.randomUUID()}"`, source: key ? "subscription" : "public" };
        if (generation === this.generation) this.cache.set(path, result);
        return result;
      }
      await response.body?.cancel();
      if (generation !== this.generation) return { status: 503, retry: 1 };
      const retry = retrySeconds(response.headers.get("Retry-After"));
      if (response.status === 429 || (response.status === 403 && (!key || retry))) {
        this.record(path, "upstream_errors");
        const until = Date.now() + (retry || 900) * 1000;
        if (key) budget.subscribedRetry = Math.max(budget.subscribedRetry, until);
        else budget.publicRetry = Math.max(budget.publicRetry, until);
        await this.saveBudget();
        return { status: 429, retry: key ? Math.max(1, settings.min_interval_seconds) : (retry || 900) };
      }
      return this.failed(path, generation, retry || 15);
    } catch {
      return this.failed(path, generation, 15);
    }
  }

  // The budget also stays in memory: a storage that refuses writes must not stop the live feeds.
  async saveBudget() {
    try {
      await this.state.storage.put("budget", this.budget);
    } catch (error) {
      this.degraded = true;
      console.error("Budget non enregistré", error);
    }
  }

  failed(path, generation, retry) {
    if (generation === this.generation) {
      this.record(path, "upstream_errors");
      this.feedRetry.set(path, Date.now() + retry * 1000);
    }
    return { status: 503, retry };
  }

  record(path, metric) {
    try {
      const now = Date.now();
      const today = dateKey(now);
      if (this.usageDate !== today) {
        this.sql.exec("DELETE FROM usage_daily WHERE date < ?", dateKey(now - (historyDays - 1) * day));
        this.usageDate = today;
      }
      this.sql.exec(`INSERT INTO usage_daily VALUES (?, ?, ?, 1)
        ON CONFLICT(date, feed, metric) DO UPDATE SET total = total + 1`,
        today, path.split("/").at(-1), metric);
    } catch {
      // La collecte des statistiques ne doit pas bloquer les flux.
    }
  }

  async admin(request, path) {
    const password = this.env.LETEC_ADMIN_PASSWORD;
    const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
    if (!password || password.length < 16) return new Response("Administration indisponible", { status: 503, headers });
    const supplied = request.headers.get("Authorization") || "";
    const expected = new TextEncoder().encode(`admin:${password}`);
    let actual = new Uint8Array();
    try {
      if (/^Basic /i.test(supplied)) actual = Uint8Array.from(atob(supplied.slice(6)), char => char.charCodeAt(0));
    } catch {}
    if (actual.length !== expected.length || !crypto.subtle.timingSafeEqual(actual, expected)) {
      return new Response("Identifiants requis", { status: 401, headers: {
        ...headers, "WWW-Authenticate": `Basic realm="${APP_NAME}", charset="UTF-8"`,
      } });
    }
    if (path === "/admin" && request.method === "GET") {
      const nonce = crypto.randomUUID();
      const now = Date.now();
      const dates = Array.from({ length: historyDays }, (_, i) => dateKey(now - (historyDays - 1 - i) * day));
      const rows = this.sql.exec("SELECT date, feed, metric, total FROM usage_daily WHERE date >= ?", dates[0]).toArray();
      return new Response(dashboard(this.settings, dates, rows, nonce, this.delays.status()), { headers: {
        ...headers, "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'`,
      } });
    }
    if (path !== "/admin/settings" || request.method !== "POST") return new Response(null, { status: 405, headers });
    if (request.headers.get("X-Letec-Admin") !== "1" ||
        request.headers.get("Content-Type")?.split(";")[0] !== "application/json") {
      return new Response(null, { status: 403, headers });
    }
    let changes;
    try {
      const { provider, changes: input } = JSON.parse(new TextDecoder().decode(await readFeed(request, 8192)));
      if (provider !== "bmc" || !validSettings(input)) throw new Error();
      changes = input;
    } catch {
      return Response.json({ error: "Réglages invalides" }, { status: 400, headers });
    }
    await this.state.blockConcurrencyWhile(async () => {
      const settings = { ...this.settings, ...changes };
      const keyChanged = settings.api_key !== this.settings.api_key;
      if (keyChanged) this.budget.subscribedRetry = 0;
      // Only a key typed (or removed) here is stored; otherwise the BMC_API_KEY secret stays the source.
      if (Object.hasOwn(changes, "api_key")) this.key = { value: changes.api_key, secret: this.env.BMC_API_KEY || "" };
      const { api_key: _, ...stored } = settings;
      await this.state.storage.put({ settings: stored, budget: this.budget, ...(this.key ? { key: this.key } : {}) });
      if (keyChanged || settings.enabled !== this.settings.enabled) {
        this.generation++;
        this.cache.clear();
        this.pending.clear();
        this.feedRetry.clear();
      }
      this.settings = settings;
      await this.armCollector();
    });
    return Response.json({ ok: true }, { headers });
  }
}

async function gzipJson(value) {
  const stream = new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzipJson(bytes) {
  return JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text());
}

async function readFeed(message, limit) {
  const reader = message.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("Taille maximale dépassée");
      chunks.push(value);
    }
    if (!size) throw new Error("Réponse vide");
    return await new Blob(chunks).arrayBuffer();
  } finally {
    await reader.cancel();
  }
}

/** The feed gzipped, made once per refresh and kept with it; null when it would not be smaller. */
function gzipOf(result) {
  result.gzip ??= new Response(new Blob([result.body]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer()
    .then(packed => packed.byteLength < result.body.byteLength ? packed : null, () => null);
  return result.gzip;
}

/** ETag of the gzip copy: the feed's own ETag with a "-gz" suffix inside the quotes. */
const gzipEtag = etag => etag?.replace(/"$/, '-gz"');

/** True when the client lists gzip in Accept-Encoding without refusing it (q=0). */
function acceptsGzip(header) {
  return (header || "").split(",").some(part => {
    const [coding, ...params] = part.trim().toLowerCase().split(";").map(x => x.trim());
    return (coding === "gzip" || coding === "*") && !params.some(p => /^q=0(\.0*)?$/.test(p));
  });
}

function retrySeconds(value) {
  if (!value) return null;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isNaN(seconds) ? null : Math.min(86400, Math.max(1, seconds));
}

function validSettings(values) {
  return values && typeof values === "object" && !Array.isArray(values) &&
    Object.entries(values).every(([name, value]) => {
      if (!Object.hasOwn(defaults, name)) return false;
      if (booleanSettings.has(name)) return typeof value === "boolean";
      if (name === "api_key") return typeof value === "string" && /^[!-~]{0,512}$/.test(value) && value.trim() === value;
      if (!Number.isInteger(value)) return false;
      if (name === "max_calls_per_minute") return value >= 1 && value <= 600;
      if (name === "delay_history_days") return value >= 1 && value <= MAX_HISTORY_DAYS;
      if (name === "delay_collect_seconds") return value >= 60 && value <= 1800;
      return value >= 0 && value <= 86400;
    });
}
