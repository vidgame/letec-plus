// Service worker: the site works offline once visited. No build step: plain JS.
//  - pages: network first, cached copy when offline (the app; any other page is kept under its own address)
//  - hashed assets and timetable files (data/<version>/…): cache first, they never change
//  - data/version.json: network first, and on a new version the old timetable files are dropped (not for
//    "version.json?check", the page's question whether a newer one is out: straight to the network)
//  - map tiles: cached as they are seen, capped
//  - live data (relay): never cached here, it is only useful fresh
const SHELL = "letec-shell-v1";
// v2: timetable files are stored gzipped (about 2.2 MB for the whole network instead of 23 MB); v1 is dropped.
const DATA = "letec-data-v2";
const TILES = "letec-tiles-v1";
const MAX_TILES = 4000;

self.addEventListener("install", event => {
  event.waitUntil(caches.open(SHELL).then(c => c.addAll(["./", "manifest.webmanifest", "icon.svg"])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => ![SHELL, DATA, TILES].includes(k)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

/** A file named after its content. A "404" may be the browser's copy of an answer given while a new version was being
 * put online: asked again, past that copy. */
async function fetchFile(request) {
  const response = await fetch(request);
  return response.status === 404 ? fetch(request, { cache: "reload" }) : response;
}

async function networkFirst(request, cacheName, fallback) {
  const cache = await caches.open(cacheName);
  try {
    // "no-cache": ask the server whether the page changed instead of taking the browser's copy, which GitHub Pages
    // lets it keep 10 minutes: a new version shows at the next visit, not up to 10 minutes later.
    const response = await fetch(request, { cache: "no-cache" });
    if (response.ok) cache.put(fallback ?? request, response.clone());
    return response;
  } catch (error) {
    const cached = await cache.match(fallback ?? request, { ignoreVary: true });
    if (cached) return cached;
    throw error;
  }
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  // ignoreVary: a hashed file is the same whoever asked (the page's module request sends an Origin header that a
  // copy kept by the worker itself did not).
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) return cached;
  const response = await fetchFile(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

// Timetable files are kept gzipped by this worker: the browser stores what it downloads decompressed (JSON is ten
// times larger than its gzip), so the whole network would take 23 MB instead of about 2.2 MB.
const PACKED = "X-Letec-Packed";
const canPack = typeof CompressionStream === "function" && typeof DecompressionStream === "function";

async function packed(event) {
  const request = event.request;
  const cache = await caches.open(DATA);
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) {
    if (!cached.headers.has(PACKED)) return cached;
    return new Response(cached.body.pipeThrough(new DecompressionStream("gzip")),
      { headers: { "Content-Type": cached.headers.get("Content-Type") || "application/json" } });
  }
  const response = await fetchFile(request);
  if (!response.ok) return response;
  const type = response.headers.get("Content-Type") || "application/json";
  const body = await response.arrayBuffer();
  // Stored before answering: a page that downloads every file and then measures the cache sees all of them.
  await storePacked(cache, request, body, type);
  return new Response(body, { headers: { "Content-Type": type } });
}

/** Keeps a timetable file, gzipped when the browser can. A file that cannot be stored (storage full, cache being
 *  replaced) is still answered: storing is a bonus, not a condition. */
async function storePacked(cache, request, body, type) {
  const store = canPack
    ? new Response(new Blob([body]).stream().pipeThrough(new CompressionStream("gzip")), { headers: { "Content-Type": type, [PACKED]: "1" } })
    : new Response(body, { headers: { "Content-Type": type } });
  try { await cache.put(request, store); } catch { /* answered anyway */ }
}

// The files the page loaded before this worker controlled it (first visit): build files, the timetable version and
// the timetable files already read. Without them the site would only work offline after a second visit. Only files of
// this site's assets/ and data/ folders are taken.
async function keep(url) {
  const scope = self.registration.scope;
  const path = url.slice(scope.length);
  const assets = path.startsWith("assets/");
  if (!assets && path !== "data/version.json" && !/^data\/[0-9a-f]{12}\//.test(path)) return;
  const cache = await caches.open(assets ? SHELL : DATA);
  if (path !== "data/version.json" && await cache.match(url, { ignoreVary: true })) return;
  try {
    const response = await fetch(url, path === "data/version.json" ? { cache: "no-cache" } : {});
    if (!response.ok) return;
    if (assets || path === "data/version.json") await cache.put(url, response);
    else await storePacked(cache, url, await response.arrayBuffer(), response.headers.get("Content-Type") || "application/json");
  } catch { /* offline again: kept at the next visit */ }
}

self.addEventListener("message", event => {
  const urls = event.data?.keep;
  if (!Array.isArray(urls)) return;
  const scope = self.registration.scope;
  const wanted = urls.filter(u => typeof u === "string" && u.startsWith(scope) && !u.includes("..") && !u.includes("?")).slice(0, 300);
  event.waitUntil(Promise.all(wanted.map(keep)));
});

let trimming = false;
async function trimTiles() {
  if (trimming) return;
  trimming = true;
  try {
    const cache = await caches.open(TILES);
    const keys = await cache.keys();
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_TILES))) await cache.delete(key);
  } finally {
    trimming = false;
  }
}

async function tile(event) {
  const cache = await caches.open(TILES);
  const cached = await cache.match(event.request);
  const refresh = fetch(event.request).then(response => {
    if (response.ok) cache.put(event.request, response.clone()).then(() => Math.random() < 0.02 && trimTiles());
    return response;
  });
  if (cached) {
    event.waitUntil(refresh.catch(() => {}));
    return cached;
  }
  return refresh;
}

async function dataVersion(request) {
  const response = await networkFirst(request, DATA);
  try {
    const { v } = await response.clone().json();
    const cache = await caches.open(DATA);
    for (const key of await cache.keys()) {
      const path = new URL(key.url).pathname;
      if (/\/data\/[0-9a-f]{12}\//.test(path) && !path.includes(`/data/${v}/`)) cache.delete(key);
    }
  } catch { /* keep going with what we have */ }
  return response;
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    const scope = new URL(self.registration.scope).pathname;
    const path = url.pathname.startsWith(scope) ? url.pathname.slice(scope.length) : url.pathname;
    // Live feeds served from this same site (a relay behind the same host): straight to the network, never stored.
    if (path.startsWith("v1/")) return;
    if (request.mode === "navigate") event.respondWith(networkFirst(request, SHELL, path === "" || path === "index.html" ? "./" : undefined));
    // "?check": the page asks whether a newer timetable is out; it still runs on its own, so nothing is dropped.
    else if (path === "data/version.json") event.respondWith(url.searchParams.has("check") ? fetch(request) : dataVersion(request));
    else if (path.startsWith("data/")) event.respondWith(packed(event));
    else if (path.startsWith("assets/")) event.respondWith(cacheFirst(request, SHELL));
    else event.respondWith(networkFirst(request, SHELL));
  } else if (url.hostname === "tiles.openfreemap.org") {
    event.respondWith(tile(event));
  }
});
