// The timetable files published by tools/build_data.py: which ones are here already, which ones to download.
//
// Each network (TEC, STIB, De Lijn) has an index, which names the content of every part (a line, or up to 128 stops) by its
// hash. Files never change, so a new timetable only costs the parts whose hash is new. "Bundles" hold every part of a
// kind in one download, smaller than hundreds of parts one by one: used when most of them are missing.

export interface RawLine {
  g: number[][]; k: (string | [string, string] | [string, string, 1])[];
  p: { h: string; d: number; s: number[]; k: number[]; n: number[]; t: number[]; g: number[]; a?: number[] }[];
}
export interface RawStops {
  f: number; id: string[]; n: (string | 0)[]; g: number[]; q: [number, string][]; y: number[]; x: number[]; r: number[]; l: string[][];
}
export type Kind = "routes" | "stops";
export interface NetworkIndex {
  trip: string; stop: string; route: string; edition: string; day0: string; services: Record<string, string>;
  /** short name, long name, colour, text colour, GTFS type, id, hash */
  routes: [string, string, string, string, number, string, string][];
  stops: string[]; bundles: Record<Kind, string>;
}
export interface PublishedNetwork { id: string; name: string; published: string; index: string }
/** `v` and `networks`: those of this device only; `available`: everything the site publishes. */
export interface Version { v: string; published: string; networks: PublishedNetwork[]; available: PublishedNetwork[] }
export interface NetworkFiles extends PublishedNetwork { raw: NetworkIndex }

/** Where the service worker keeps these files: same name in public/sw.js. */
export const DATA_CACHE = "letec-data-v2";

/** The network shown until another choice is made, and the only one with live data. */
export const MAIN_NETWORK = "tec";
const NETWORKS_KEY = "letec.networks";
/** The networks of this device, chosen in the settings: one at least. (A worker thread has no localStorage: it is told.) */
let chosen: readonly string[] = [MAIN_NETWORK];
try {
  const list = JSON.parse(localStorage.getItem(NETWORKS_KEY) ?? "[]");
  if (Array.isArray(list) && list.length && list.every(id => typeof id === "string")) chosen = list;
} catch { /* the main one */ }
export const chosenNetworks = () => chosen;
/** For workers and tests: to be followed by setBase(). */
export const useNetworks = (ids: readonly string[]) => { chosen = [...ids]; };
/** Remembers a choice made in the settings; the page then has to be reloaded. */
export function chooseNetwork(id: string, on: boolean) {
  const list = chosen.filter(other => other !== id);
  if (on) list.push(id);
  if (list.length) localStorage.setItem(NETWORKS_KEY, JSON.stringify(list));
}

let DATA = typeof document === "undefined" ? "data/" : new URL("data/", document.baseURI).href;
let versionPromise: Promise<Version> | undefined;
let networksPromise: Promise<NetworkFiles[]> | undefined;
/** What version.json says, word for word: kept for the visits without network. */
let publishedText = "";
/** Names of the other networks that could not be loaded: this visit goes without them. */
let missing: string[] = [];
export const missingNetworks = (): readonly string[] => missing;
/** Parts here in memory, as text: each one is only read when it is needed. */
const texts = new Map<string, string>();
/** The bundle in use for "<network>/<kind>", and the parts that came from one. */
const held = new Map<string, string>();
const bundled = new Set<string>();
const pending = new Map<string, Promise<unknown>>();

/** For tests, workers and other hosts: where version.json lives (ends with "/"). */
export function setBase(base: string) {
  DATA = base;
  versionPromise = networksPromise = undefined;
  missing = [];
  for (const map of [texts, held, bundled, pending]) map.clear();
}

/** One request at a time for the same thing; a failed one is not kept, the next caller tries again. */
function once<T>(key: string, load: () => Promise<T>): Promise<T> {
  let running = pending.get(key) as Promise<T> | undefined;
  if (!running) {
    running = load().finally(() => pending.delete(key));
    pending.set(key, running);
  }
  return running;
}

/** The part of version.json about the networks of this device. Its own `v` changes with theirs only: a new timetable of
 *  a network nobody asked for here is no news. */
function ours(text: string): Version {
  const all = JSON.parse(text) as Omit<Version, "available">;
  if (!Array.isArray(all.networks)) throw new Error("version.json : ancien format");
  const mine = all.networks.filter(n => chosen.includes(n.id));
  // None of them is published any more: the main one rather than an empty app.
  const networks = mine.length ? mine : all.networks.filter(n => n.id === MAIN_NETWORK);
  return {
    v: networks.map(n => n.index).join("-"), networks, available: all.networks,
    published: networks.map(n => n.published).sort().at(-1) ?? all.published,
  };
}

export function version(): Promise<Version> {
  if (!versionPromise) {
    versionPromise = fetch(DATA + "version.json", { cache: "no-cache" }).then(r => {
      if (!r.ok) throw new Error(`${r.status} version.json`);
      return r.text();
    }).then(text => {
      const v = ours(text);
      publishedText = text;
      return v;
    });
    // A failed load is not kept: the next view tries again instead of failing until the page is reloaded.
    versionPromise.catch(() => { versionPromise = undefined; });
  }
  return versionPromise;
}

/**
 * Thrown when the site has published a new timetable since this page loaded its own: the old files are gone from the
 * site (and from the offline cache), so only a reload can go on. Happens to a tab, or an installed app, left open
 * across a nightly update.
 */
export class OutdatedTimetable extends Error {
  constructor() {
    super("OutdatedTimetable: de nouveaux horaires ont été publiés");
    this.name = "OutdatedTimetable";
  }
}
export const isOutdated = (error: unknown) => String(error).includes("OutdatedTimetable");

/**
 * Whether the site now publishes another timetable than the one this page loaded (false when it cannot tell). Asked
 * as "version.json?check": the service worker then only passes the question on, and the page, which still runs on
 * its own timetable until it is reloaded, keeps the matching version.json offline.
 */
export async function newerVersion(): Promise<boolean> {
  const loaded = await versionPromise?.catch(() => undefined);
  if (!loaded) return false;
  try {
    const response = await fetch(DATA + "version.json?check", { cache: "no-store" });
    return response.ok && ours(await response.text()).v !== loaded.v;
  } catch {
    return false;
  }
}

const RETRY_MS = [700, 1500, 3000];
/** A file under data/, as text. */
async function read(name: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    let failure: unknown;
    try {
      // Tried again past the browser's cache: it may have kept a "404" given while the site was being updated.
      const response = await fetch(DATA + name, attempt ? { cache: "reload" } : undefined);
      if (response.ok) return await response.text();
      failure = new Error(`${response.status} ${name}`);
    } catch (error) { failure = error; }
    if (await newerVersion()) throw new OutdatedTimetable();
    if (attempt >= RETRY_MS.length || globalThis.navigator?.onLine === false) throw failure;
    await new Promise(resolve => setTimeout(resolve, RETRY_MS[attempt]));
  }
}

/** The networks of this device, with their index. One other than the TEC comes with its stops, or not at all: the rest must
 *  not wait for a file of it that is missing (added just before going offline, say). */
export function networks(): Promise<NetworkFiles[]> {
  if (!networksPromise) {
    networksPromise = version().then(async v => {
      const unavailable: string[] = [];
      let failure: unknown;
      const list = await Promise.all(v.networks.map(async n => {
        try {
          const files: NetworkFiles = { ...n, raw: JSON.parse(await read(`${n.id}/index-${n.index}.json`)) as NetworkIndex };
          if (n.id !== MAIN_NETWORK) await ensure(files, "stops");
          return files;
        } catch (error) {
          if (n.id === MAIN_NETWORK || isOutdated(error)) throw error;
          console.warn(n.name, error);
          unavailable.push(n.name);
          failure = error;
        }
      }));
      const here = list.filter(n => n !== undefined);
      if (failure && !here.length) throw failure; // nothing to show: the next view tries again
      missing = unavailable;
      return here;
    });
    networksPromise.catch(() => { networksPromise = undefined; });
  }
  return networksPromise;
}

/**
 * Has the visits without network use this timetable. Only called once its index and stops are here: until then, they
 * go on with the previous one, complete, instead of a new one of which only the name is known.
 */
export async function keepVersion() {
  if (typeof caches === "undefined" || missing.length) return;
  try {
    await version();
    await (await caches.open(DATA_CACHE)).put(`${DATA}version.json`, new Response(publishedText, { headers: { "Content-Type": "application/json" } }));
  } catch { /* storage full or blocked: only this visit has it */ }
}

const bundleName = (n: NetworkFiles, kind: Kind, hash: string) => `${n.id}/${kind}-${hash}.txt`;
const hashesOf = (n: NetworkFiles, kind: Kind) => kind === "stops" ? n.raw.stops : n.raw.routes.map(r => r[6]);

const readBundle = (n: NetworkFiles, kind: Kind, hash: string) => once(bundleName(n, kind, hash), async () => {
  for (const line of (await read(bundleName(n, kind, hash))).split("\n")) {
    const tab = line.indexOf("\t"), key = line.slice(0, tab);
    texts.set(key, line.slice(tab + 1));
    bundled.add(key);
  }
  held.set(`${n.id}/${kind}`, hash);
});

/** The bundle a previous visit left on this device, even an old one: most of its parts are still good. */
async function keptBundle(n: NetworkFiles, kind: Kind) {
  const key = `${n.id}/${kind}`;
  if (held.has(key) || typeof caches === "undefined") return;
  // Only the service worker can hand its files over. (A worker thread has no navigator.serviceWorker to ask.)
  const service = (globalThis.navigator as Navigator | undefined)?.serviceWorker;
  if (service && !service.controller) return;
  await once(`kept ${key}`, async () => {
    if (held.has(key)) return;
    const prefix = `${DATA}${n.id}/${kind}-`;
    const found = (await (await caches.open(DATA_CACHE)).keys()).map(k => k.url)
      .filter(url => url.startsWith(prefix)).map(url => url.slice(prefix.length, -".txt".length));
    const best = found.includes(n.raw.bundles[kind]) ? n.raw.bundles[kind] : found.at(-1);
    if (best) await readBundle(n, kind, best);
  }).catch(() => { /* as if there were none */ });
}

export const partHere = (hash: string) => texts.has(hash);
/** A part already here. */
export const part = <T>(hash: string) => JSON.parse(texts.get(hash)!) as T;

/** Brings these parts here (all of the kind by default). `progress` is told how many are, out of how many. */
export async function ensure(n: NetworkFiles, kind: Kind, hashes = hashesOf(n, kind), progress?: (done: number, total: number) => void) {
  const left = () => [...new Set(hashes)].filter(h => !texts.has(h));
  if (!left().length) return;
  await keptBundle(n, kind);
  let missing = left();
  if (missing.length > 1 && missing.length * 2 > new Set(hashesOf(n, kind)).size) {
    try {
      await readBundle(n, kind, n.raw.bundles[kind]);
    } catch (error) {
      // Offline, say: some of the parts may have been kept one by one.
      if (isOutdated(error)) throw error;
    }
    missing = left();
  }
  let done = hashes.length - missing.length;
  progress?.(done, hashes.length);
  const queue = [...missing];
  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, async () => {
    for (let hash = queue.shift(); hash !== undefined; hash = queue.shift()) {
      const key = hash;
      await once(key, async () => { texts.set(key, await read(`${n.id}/${key}.json`)); });
      progress?.(++done, hashes.length);
    }
  }));
}

/** Removes from this device the files of past timetables. */
export async function tidy() {
  if (typeof caches === "undefined") return;
  const list = await networks();
  if (missing.length) return; // the files it had before may still serve
  const keep = new Set([`${DATA}version.json`]);
  for (const n of list) {
    keep.add(`${DATA}${n.id}/index-${n.index}.json`);
    for (const kind of ["routes", "stops"] as const) {
      await keptBundle(n, kind);
      const bundle = held.get(`${n.id}/${kind}`);
      if (bundle) keep.add(DATA + bundleName(n, kind, bundle));
      for (const hash of hashesOf(n, kind)) if (!bundled.has(hash)) keep.add(`${DATA}${n.id}/${hash}.json`);
    }
  }
  const cache = await caches.open(DATA_CACHE);
  for (const { url } of await cache.keys()) if (url.startsWith(DATA) && !keep.has(url)) await cache.delete(url);
}
