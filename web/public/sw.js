// Service worker: the site works offline once visited. No build step: plain JS.
//  - pages: network first, cached copy when offline (the app; any other page is kept under its own address)
//  - hashed assets and timetable files (data/<network>/…-<hash>): cache first, they never change. The page removes those
//    of past timetables (tidy() in src/files.ts)
//  - data/version.json: network first; the copy for offline visits is written by the page, once it has the files that
//    go with it (keepVersion() in src/files.ts)
//  - map tiles: kept gzipped as they are seen, one copy of each place whatever the version of the map, 100 MB at most
//  - live data (relay): never cached here, it is only useful fresh
const SHELL = "letec-shell-v1";
// v2: timetable files are stored gzipped.
const DATA = "letec-data-v2";
// v2: gzipped, one copy of each tile.
const TILES = "letec-tiles-v2";
const MAX_TILE_BYTES = 100_000_000;
const TILE_DAYS = 30;

self.addEventListener("install", event => {
  event.waitUntil(caches.open(SHELL).then(c => c.addAll(["./", "manifest.webmanifest", "icon.svg"])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => ![SHELL, DATA, TILES].includes(k)).map(k => caches.delete(k))))
    .then(() => forgetLive().catch(() => {}))
    .then(() => self.clients.claim()));
});

/** The live feeds served from this same site, at its root wherever the app is. */
const isLive = url => url.origin === self.location.origin && /^\/v[12]\//.test(url.pathname);
/** Earlier versions of this worker kept every live answer: removed once. */
async function forgetLive() {
  const cache = await caches.open(SHELL);
  await Promise.all((await cache.keys()).filter(k => isLive(new URL(k.url))).map(k => cache.delete(k)));
}

/** A file named after its content. A "404" may be the browser's copy of an answer given while a new version was being
 * put online: asked again, past that copy. */
async function fetchFile(request, signal) {
  const response = await fetch(request, { signal });
  return response.status === 404 ? fetch(request, { cache: "reload", signal }) : response;
}

// With a copy at hand, how long the network has to start answering: a connection gone silent gives no error.
const PATIENCE_MS = 10_000;
async function fetchSoon(request, copy) {
  if (!copy) return fetch(request, { cache: "no-cache" });
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), PATIENCE_MS);
  try { return await fetch(request, { cache: "no-cache", signal: stop.signal }); } finally { clearTimeout(timer); }
}

async function networkFirst(request, cacheName, fallback) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(fallback ?? request, { ignoreVary: true });
  try {
    // "no-cache": ask the server whether the page changed instead of taking the browser's copy, which GitHub Pages
    // lets it keep 10 minutes: a new version shows at the next visit, not up to 10 minutes later.
    const response = await fetchSoon(request, cached);
    if (response.ok) cache.put(fallback ?? request, response.clone());
    return response;
  } catch (error) {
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

// Timetable files are kept gzipped by this worker: the browser stores what it downloads decompressed, 5 MB instead of 1
// for the whole network.
const PACKED = "X-Letec-Packed";
const canPack = typeof CompressionStream === "function" && typeof DecompressionStream === "function";

/** What was kept, as it was downloaded. */
function unpacked(cached) {
  if (!cached.headers.has(PACKED)) return cached;
  return new Response(cached.body.pipeThrough(new DecompressionStream("gzip")),
    { headers: { "Content-Type": cached.headers.get("Content-Type") || "application/json" } });
}

/** The downloads that have not answered yet. The page giving up on one (src/download.ts) is not always told here, and the
 *  next request for the same file would wait behind it: asked again ("reload"), the one before is dropped. */
const unanswered = new Map();
async function fetchAgain(request) {
  if (request.cache === "reload") unanswered.get(request.url)?.abort();
  const stop = new AbortController();
  unanswered.set(request.url, stop);
  try {
    return await fetchFile(request, stop.signal);
  } finally {
    if (unanswered.get(request.url) === stop) unanswered.delete(request.url);
  }
}

async function packed(event) {
  const request = event.request;
  const cache = await caches.open(DATA);
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) return unpacked(cached);
  const response = await fetchAgain(request);
  if (!response.ok) return response;
  const type = response.headers.get("Content-Type") || "application/json";
  // Handed over as it comes: the page tells a slow connection from a silent one (src/download.ts).
  const parts = [], reader = response.body.getReader();
  let finish, left = false;
  event.waitUntil(new Promise(resolve => { finish = resolve; }));
  return new Response(new ReadableStream({
    async pull(page) {
      try {
        const { done, value } = await reader.read();
        // A page that leaves ends the reading too: what came until then is not the file.
        if (left) return;
        if (!done) { parts.push(value); page.enqueue(value); return; }
        // Stored before the end: a page that downloads every file and then measures the cache sees all of them.
        await storePacked(cache, request, new Blob(parts), type);
        page.close();
      } catch (error) { page.error(error); }
      finish();
    },
    cancel(reason) { left = true; finish(); return reader.cancel(reason); },
  }), { headers: { "Content-Type": type } });
}

/** Keeps a timetable file, gzipped when the browser can; false when it cannot be stored (storage full, cache being
 *  replaced). It is still answered: storing is a bonus, not a condition. */
async function storePacked(cache, request, body, type) {
  // ".bin": gzipped already.
  const store = canPack && !String(request.url ?? request).endsWith(".bin")
    ? new Response(new Blob([body]).stream().pipeThrough(new CompressionStream("gzip")), { headers: { "Content-Type": type, [PACKED]: "1" } })
    : new Response(body, { headers: { "Content-Type": type } });
  try { await cache.put(request, store); return true; } catch { return false; /* answered anyway */ }
}

// The files the page loaded before this worker controlled it (first visit): build files and timetable files. Without them the site would only work offline after a second visit. Only files of
// this site's assets/ and data/ folders are taken. False when one of them could not be kept.
async function keep(url) {
  const scope = self.registration.scope;
  const path = url.slice(scope.length);
  const assets = path.startsWith("assets/");
  if (!assets && !/^data\/[a-z]+\/([a-z]+-)?[0-9a-f]{12}\.(json|txt|bin)$/.test(path)) return true;
  const cache = await caches.open(assets ? SHELL : DATA);
  if (await cache.match(url, { ignoreVary: true })) return true;
  try {
    const response = await fetch(url);
    if (!response.ok) return false;
    if (!assets) return await storePacked(cache, url, await response.arrayBuffer(), response.headers.get("Content-Type") || "application/json");
    await cache.put(url, response);
    return true;
  } catch { return false; /* offline again: kept at the next visit */ }
}

self.addEventListener("message", event => {
  // A page loaded while this worker was starting is missed by the claim of "activate": it asks for itself.
  if (event.data?.claim) return event.waitUntil(self.clients.claim());
  const urls = event.data?.keep;
  if (!Array.isArray(urls)) return;
  const scope = self.registration.scope;
  const wanted = urls.filter(u => typeof u === "string" && u.startsWith(scope) && !u.includes("..") && !u.includes("?")).slice(0, 300);
  // The page only says that everything is on the device once told so (keepLoadedFiles() in src/update.ts).
  event.waitUntil(Promise.all(wanted.map(keep)).then(kept => event.ports[0]?.postMessage(kept.every(Boolean))));
});

// The map. OpenFreeMap publishes a new version every week, under a new address for each tile: each one is kept under
// an address without the version, so that the new one takes the place of the old one instead of adding to it. Streets
// change little in a week: a tile is only downloaded again, in the version of the day, once it is a month old.
const VERSIONED_TILE = /^\/planet\/([^/]+)\/(\d+\/\d+\/\d+\.pbf)$/;
const TILE_VERSION = "X-Letec-Version", TILE_BYTES = "X-Letec-Bytes", TILE_KEPT = "X-Letec-Kept";

/** Removes the tiles kept for the longest time until the rest fits. */
let trimming = false;
async function trimTiles() {
  if (trimming) return;
  trimming = true;
  try {
    const cache = await caches.open(TILES);
    // Both in the order they were kept.
    const [keys, kept] = await Promise.all([cache.keys(), cache.matchAll()]);
    const sizes = kept.map(r => Number(r.headers.get(TILE_BYTES)) || 0);
    let total = sizes.reduce((sum, size) => sum + size, 0);
    for (let i = 0; i < keys.length && total > MAX_TILE_BYTES; i++) {
      await cache.delete(keys[i]);
      total -= sizes[i];
    }
  } finally {
    trimming = false;
  }
}

/** Keeps a file of the map, gzipped when that makes it smaller (not the images). */
async function keepTile(cache, key, response, version) {
  try {
    const type = response.headers.get("Content-Type") || "application/octet-stream";
    let body = await response.blob();
    const headers = { "Content-Type": type, [TILE_VERSION]: version, [TILE_KEPT]: String(Date.now()) };
    if (canPack && !type.startsWith("image/")) {
      const small = await new Response(body.stream().pipeThrough(new CompressionStream("gzip"))).blob();
      if (small.size < body.size) { body = small; headers[PACKED] = "1"; }
    }
    headers[TILE_BYTES] = String(body.size);
    await cache.put(key, new Response(body, { headers }));
    if (Math.random() < 0.02) await trimTiles();
  } catch { /* storage full, or the page no longer wants this tile: drawn anyway, not kept */ }
}

/** Whether a tile kept can be shown without asking for another: of the version wanted, or kept for less than a month. */
function goodTile(cached, version) {
  if (cached.headers.get(TILE_VERSION) === version) return true;
  const age = Date.now() - Number(cached.headers.get(TILE_KEPT));
  return age >= 0 && age < TILE_DAYS * 86_400_000;
}

async function tile(event) {
  const url = new URL(event.request.url);
  const [, version = "", place] = VERSIONED_TILE.exec(url.pathname) ?? [];
  const key = place ? `${url.origin}/planet/${place}` : event.request.url;
  const cache = await caches.open(TILES);
  const cached = await cache.match(key, { ignoreVary: true });
  if (cached && place && goodTile(cached, version)) return unpacked(cached);
  const refresh = fetch(event.request).then(response => {
    if (response.ok) event.waitUntil(keepTile(cache, key, response.clone(), version));
    return response;
  });
  if (!cached) return refresh;
  // The rest (style, fonts, address of the current version) shows at once and is renewed for the next visit.
  if (!place) {
    event.waitUntil(refresh.catch(() => {}));
    return unpacked(cached);
  }
  // Without network, the previous version of the tile rather than a hole in the map.
  return refresh.then(response => response.ok ? response : unpacked(cached), () => unpacked(cached));
}

async function dataVersion(request) {
  const cached = await (await caches.open(DATA)).match(request, { ignoreVary: true });
  try {
    const response = await fetchSoon(request, cached);
    if (response.ok) return response;
  } catch { /* offline, or silent */ }
  return cached ?? Response.error();
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // Straight to the network, never stored.
  if (isLive(url)) return;
  if (url.origin === self.location.origin) {
    const scope = new URL(self.registration.scope).pathname;
    const path = url.pathname.startsWith(scope) ? url.pathname.slice(scope.length) : url.pathname;
    if (request.mode === "navigate") event.respondWith(networkFirst(request, SHELL, path === "" || path === "index.html" ? "./" : undefined));
    // "?check": the page asks whether a newer timetable is out: only the network knows.
    else if (path === "data/version.json") event.respondWith(url.searchParams.has("check") ? fetch(request) : dataVersion(request));
    else if (path.startsWith("data/")) event.respondWith(packed(event));
    else if (path.startsWith("assets/")) event.respondWith(cacheFirst(request, SHELL));
    else event.respondWith(networkFirst(request, SHELL));
  } else if (url.hostname === "tiles.openfreemap.org") {
    event.respondWith(tile(event));
  }
});
