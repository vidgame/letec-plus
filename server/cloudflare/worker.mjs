import { dashboard } from "./dashboard.mjs";

const defaults = { enabled: true, min_interval_seconds: 5, cache_ttl_seconds: 30, alert_cache_seconds: 600, max_calls_per_minute: 4, api_key: "" };
const feeds = new Map([
  ["/v1/tec/vehicle-position", 2 * 1024 ** 2],
  ["/v1/tec/trip-update", 8 * 1024 ** 2],
  ["/v1/tec/alert", 8 * 1024 ** 2],
]);
const minute = 60_000;
const day = 24 * 60 * minute;
const historyDays = 30;
const dateKey = time => new Date(time).toISOString().slice(0, 10);
// The feeds are public and read-only: any site (the LETEC+ website included) may read them. /admin never gets these.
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
    if ((feeds.has(path) && request.method === "GET") || path === "/admin" || path === "/admin/settings") {
      return env.RELAY.get(env.RELAY.idFromName("tec")).fetch(request);
    }
    return new Response("Introuvable", { status: 404 });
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
    this.sql = state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS usage_daily (
      date TEXT NOT NULL, feed TEXT NOT NULL, metric TEXT NOT NULL, total INTEGER NOT NULL,
      PRIMARY KEY (date, feed, metric)
    ) WITHOUT ROWID`);
    state.blockConcurrencyWhile(async () => {
      const values = await state.storage.get(["settings", "budget", "key"]);
      const secret = env.BMC_API_KEY || "";
      const { api_key: legacyKey, ...stored } = values.get("settings") || {};
      // A key typed in /admin is kept with the secret it replaced. Once the BMC_API_KEY secret changes, the
      // secret wins again: rotating it with wrangler always takes effect.
      let key = values.get("key");
      if (!key && legacyKey !== undefined) {
        // Earlier versions saved the key with the other settings, even when it only came from the secret.
        key = legacyKey === secret ? null : { value: legacyKey, secret };
        await state.storage.put({ settings: stored, ...(key ? { key } : {}) });
      }
      this.key = key && key.secret === secret ? key : null;
      this.settings = { ...defaults, ...stored, api_key: this.key ? this.key.value : secret };
      this.budget = values.get("budget") || { calls: [], publicCalls: [], last: 0, publicRetry: 0, subscribedRetry: 0 };
    });
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/admin")) return this.admin(request, path);
    if (!this.settings.enabled) return unavailable(request, 503, 60);
    const cached = this.cache.get(path);
    let result;
    const ttl = path === "/v1/tec/alert" ? this.settings.alert_cache_seconds : this.settings.cache_ttl_seconds;
    if (cached && Date.now() - cached.at < ttl * 1000) {
      this.record(path, "cache_hits");
      result = cached;
    } else {
      const generation = this.generation;
      let pending = this.pending.get(path);
      if (!pending) {
        pending = this.refresh(path, generation);
        this.pending.set(path, pending);
      }
      try {
        result = await pending;
      } finally {
        if (this.pending.get(path) === pending) this.pending.delete(path);
      }
      if (generation !== this.generation) return unavailable(request, 503, 1);
    }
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
    await this.state.storage.put("budget", budget);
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
        await this.state.storage.put("budget", budget);
        return { status: 429, retry: key ? Math.max(1, settings.min_interval_seconds) : (retry || 900) };
      }
      return this.failed(path, generation, retry || 15);
    } catch {
      return this.failed(path, generation, 15);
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
        ...headers, "WWW-Authenticate": 'Basic realm="Letec+", charset="UTF-8"',
      } });
    }
    if (path === "/admin" && request.method === "GET") {
      const nonce = crypto.randomUUID();
      const now = Date.now();
      const dates = Array.from({ length: historyDays }, (_, i) => dateKey(now - (historyDays - 1 - i) * day));
      const rows = this.sql.exec("SELECT date, feed, metric, total FROM usage_daily WHERE date >= ?", dates[0]).toArray();
      return new Response(dashboard(this.settings, dates, rows, nonce), { headers: {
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
    });
    return Response.json({ ok: true }, { headers });
  }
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
      if (name === "enabled") return typeof value === "boolean";
      if (name === "api_key") return typeof value === "string" && /^[!-~]{0,512}$/.test(value) && value.trim() === value;
      return Number.isInteger(value) && (name === "max_calls_per_minute" ? value >= 1 && value <= 600 : value >= 0 && value <= 86400);
    });
}
