// The timetable files published by tools/build_data.py: which ones are here already, which ones to download.
//
// Each network (TEC, STIB, De Lijn) has an index, which names the content of every part (a line, or up to 128 stops) by its
// hash. Files never change, so a new timetable only costs the parts whose hash is new. "Bundles" hold every part of a
// kind in one download, smaller than hundreds of parts one by one: used when most of them are missing.
import { download, SilentConnection } from "./download.ts";
import { chosenNetworks } from "./networks.ts";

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
  /** for a network named in two languages: the Dutch name of each French one */
  nl?: Record<string, string>;
}
export interface PublishedNetwork {
  id: string; name: string; published: string; index: string;
  /** how many lines it has, and what its stops and its lines weigh to download */
  lines?: number; bytes?: Record<Kind, number>;
}
export interface Version { v: string; published: string; networks: PublishedNetwork[] }
export interface NetworkFiles extends PublishedNetwork { raw: NetworkIndex }

/** Where the service worker keeps these files: same name in public/sw.js. */
export const DATA_CACHE = "letec-data-v2";

/** The networks to use (networks.ts); all those published in tests. */
let wanted = typeof document === "undefined" ? undefined : chosenNetworks();
let DATA = typeof document === "undefined" ? "data/" : new URL("data/", document.baseURI).href;
let publishedPromise: Promise<Version> | undefined;
let versionPromise: Promise<Version> | undefined;
let networksPromise: Promise<NetworkFiles[]> | undefined;
/** Parts here in memory, as text: each one is only read when it is needed. */
const texts = new Map<string, string>();
/** The bundle in use for "<network>/<kind>", and the parts that came from one. */
const held = new Map<string, string>();
const bundled = new Set<string>();
const pending = new Map<string, Promise<unknown>>();

/** For tests, workers and other hosts: where version.json lives (ends with "/"). */
export function setBase(base: string, only?: string[]) {
  DATA = base;
  wanted = only;
  publishedPromise = versionPromise = networksPromise = undefined;
  for (const map of [texts, held, bundleFile, bundled, pending]) map.clear();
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

/** What the site publishes, whatever the networks chosen. */
export function published(): Promise<Version> {
  if (!publishedPromise) {
    const ask = (): Promise<Response> => download(DATA + "version.json", { cache: "no-cache" })
      .catch(error => { if (error instanceof SilentConnection && error.asked) return ask(); throw error; });
    publishedPromise = ask().then(r => {
      if (!r.ok) throw new Error(`${r.status} version.json`);
      return r.json() as Promise<Version>;
    }).then(v => {
      if (!Array.isArray(v.networks)) throw new Error("version.json : ancien format");
      return v;
    });
    // A failed load is not kept: the next view tries again instead of failing until the page is reloaded.
    publishedPromise.catch(() => { publishedPromise = undefined; });
  }
  return publishedPromise;
}

/** The same for the networks chosen: a new timetable of another one changes nothing here. */
function chosen(all: Version): Version {
  // None yet (data saver). With a single one published, there is nothing to choose.
  if (wanted && !wanted.length && all.networks.length > 1) return { ...all, v: "none", networks: [] };
  const list = all.networks.filter(n => !wanted || wanted.includes(n.id));
  if (!list.length || list.length === all.networks.length) return all;
  return { ...all, v: list.map(n => n.index.slice(0, 6)).join("-"), published: list.map(n => n.published).sort().at(-1)!, networks: list };
}

export function version(): Promise<Version> {
  if (!versionPromise) {
    versionPromise = published().then(chosen);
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
    const response = await download(DATA + "version.json?check", { cache: "no-store" });
    return response.ok && chosen((await response.json()) as Version).v !== loaded.v;
  } catch {
    return false;
  }
}

const RETRY_MS = [700, 1500, 3000];
/** A copy kept on this device can be cut short, or empty: removed, for the next try to get the file from the site. */
const dropKept = async (name: string) => {
  if (typeof caches !== "undefined") await caches.open(DATA_CACHE).then(c => c.delete(DATA + name, { ignoreVary: true })).catch(() => {});
};
/** The text of a file, once sure that it goes to its end. (A ".bin" cut short does not unpack.) */
async function whole(name: string, response: Response): Promise<string> {
  try {
    if (name.endsWith(".bin")) return await new Response(response.body!.pipeThrough(new DecompressionStream("gzip"))).text();
    const text = await response.text();
    // A bundle has one file a line, after its name.
    JSON.parse(name.endsWith(".txt") ? text.trimEnd().split("\n").at(-1)!.replace(/^[^\t]*\t/, "") : text);
    return text;
  } catch (error) {
    await dropKept(name);
    throw error;
  }
}
/** A file under data/, as text. */
async function read(name: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    let failure: unknown;
    try {
      // Tried again past the browser's cache: it may have kept a "404" given while the site was being updated.
      const response = await download(DATA + name, attempt ? { cache: "reload" } : undefined);
      if (response.ok) return await whole(name, response);
      failure = new Error(`${response.status} ${name}`);
    } catch (error) { failure = error; }
    // A silent connection already took its time: asked once more, on a new one, then the page says so.
    if (failure instanceof SilentConnection) {
      if (attempt && !failure.asked) throw failure;
      continue;
    }
    if (await newerVersion()) throw new OutdatedTimetable();
    if (attempt >= RETRY_MS.length || globalThis.navigator?.onLine === false) throw failure;
    await new Promise(resolve => setTimeout(resolve, RETRY_MS[attempt]));
  }
}

/** The networks published, with their index. */
export function networks(): Promise<NetworkFiles[]> {
  if (!networksPromise) {
    networksPromise = version().then(v => Promise.all(v.networks.map(async n =>
      ({ ...n, raw: JSON.parse(await read(`${n.id}/index-${n.index}.json`)) as NetworkIndex }))));
    networksPromise.catch(() => { networksPromise = undefined; });
  }
  return networksPromise;
}

/**
 * Has the visits without network use this timetable. Only called once its index and stops are here: until then, they
 * go on with the previous one, complete, instead of a new one of which only the name is known.
 */
export async function keepVersion() {
  if (typeof caches === "undefined") return;
  try {
    const body = JSON.stringify(await published());
    await (await caches.open(DATA_CACHE)).put(`${DATA}version.json`, new Response(body, { headers: { "Content-Type": "application/json" } }));
  } catch { /* storage full or blocked: only this visit has it */ }
}

/** A bundle, gzipped when this site was built (".bin"): smaller than what hosts make of the ".txt" on the fly. */
const canUnpack = typeof DecompressionStream === "function";
const bundleName = (n: NetworkFiles, kind: Kind, hash: string) => `${n.id}/${kind}-${hash}`;
const bundleFile = new Map<string, string>();
const hashesOf = (n: NetworkFiles, kind: Kind) => kind === "stops" ? n.raw.stops : n.raw.routes.map(r => r[6]);

const readBundle = (n: NetworkFiles, kind: Kind, hash: string, type = canUnpack ? "bin" : "txt") => once(bundleName(n, kind, hash), async () => {
  const file = `${bundleName(n, kind, hash)}.${type}`;
  for (const line of (await read(file)).split("\n")) {
    const tab = line.indexOf("\t"), key = line.slice(0, tab);
    texts.set(key, line.slice(tab + 1));
    bundled.add(key);
  }
  held.set(`${n.id}/${kind}`, hash);
  bundleFile.set(`${n.id}/${kind}`, file);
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
      .filter(url => url.startsWith(prefix)).map(url => url.slice(prefix.length).split("."))
      .filter(([, type]) => type === "txt" || (type === "bin" && canUnpack));
    const best = found.find(([hash]) => hash === n.raw.bundles[kind]) ?? found.at(-1);
    if (best) await readBundle(n, kind, best[0], best[1]);
  }).catch(() => { /* as if there were none */ });
}

/** In the planner's worker: the parts the page has, or is getting with a whole network (main.ts). */
let neighbour: ((network: string, hashes: string[]) => Promise<[string, string][]>) | undefined;
export const setNeighbour = (ask: typeof neighbour) => { neighbour = ask; };
/** Those of these parts that are here, with their text. */
const partsHere = (hashes: string[]) => hashes.flatMap((h): [string, string][] => texts.has(h) ? [[h, texts.get(h)!]] : []);

/** For the planner's worker: the text of these lines, when a download of the whole network brings them. Waited for when it is
 *  on its way, started now when `soon` says that this page is about to need it. */
export async function linesFromWhole(network: string, hashes: string[], soon: boolean): Promise<[string, string][]> {
  const n = (await networks()).find(x => x.id === network);
  if (n && hashes.some(h => !texts.has(h))) {
    const running = pending.get(bundleName(n, "routes", n.raw.bundles.routes));
    // Its failure is for the one who asked for it: the worker then asks for the lines one by one.
    await (running ?? (soon ? ensure(n, "routes") : undefined))?.catch(() => {});
  }
  return partsHere(hashes);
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
  if (missing.length && neighbour && kind === "routes") {
    for (const [hash, text] of await neighbour(n.id, missing).catch(() => [])) texts.set(hash, text);
    missing = left();
  }
  // One download rather than dozens, each with its own wait: from a third of the network on.
  if (missing.length > 1 && missing.length * 3 > new Set(hashesOf(n, kind)).size) {
    try {
      await readBundle(n, kind, n.raw.bundles[kind]);
    } catch (error) {
      // Offline, say: some of the parts may have been kept one by one.
      if (isOutdated(error) || error instanceof SilentConnection) throw error;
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

/** Removes from this device the files of past timetables, and of the networks no longer chosen. */
export async function tidy() {
  if (typeof caches === "undefined") return;
  const list = await networks();
  const keep = new Set([`${DATA}version.json`]);
  for (const n of list) {
    keep.add(`${DATA}${n.id}/index-${n.index}.json`);
    for (const kind of ["routes", "stops"] as const) {
      await keptBundle(n, kind);
      const bundle = bundleFile.get(`${n.id}/${kind}`);
      if (bundle) keep.add(DATA + bundle);
      for (const hash of hashesOf(n, kind)) if (!bundled.has(hash)) keep.add(`${DATA}${n.id}/${hash}.json`);
    }
  }
  const cache = await caches.open(DATA_CACHE);
  for (const { url } of await cache.keys()) if (url.startsWith(DATA) && !keep.has(url)) await cache.delete(url);
}
