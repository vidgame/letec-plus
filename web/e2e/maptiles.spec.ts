// The map kept on the device (public/sw.js): gzipped, one copy of each tile, the same bytes given back.
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { answerOutside } from "./helpers.ts";

test.use({ serviceWorkers: "allow" });

const HOST = "https://tiles.openfreemap.org";
const CACHE = "letec-tiles-v2";
/** What the made-up tile of a place holds: bytes that gzip well, different for each address. */
const tileBody = (path: string) => Buffer.from(`${path}|`.repeat(400));

/** Opens the app with tiles that answer; `asked` lists the ones really downloaded. */
async function openWithTiles(context: BrowserContext, page: Page) {
  const asked: string[] = [];
  await answerOutside(context);
  const state = { offline: false };
  await context.route(`${HOST}/planet/**`, route => {
    if (state.offline) return route.abort("internetdisconnected");
    const { pathname } = new URL(route.request().url());
    asked.push(pathname);
    return route.fulfill({ contentType: "application/vnd.mapbox-vector-tile",
      headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" }, body: tileBody(pathname) });
  });
  await page.goto("./");
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  return { asked, state };
}
const get = (page: Page, path: string) => page.evaluate(async url => {
  try { return await (await fetch(url)).text(); } catch { return "failed"; }
}, HOST + path);
/** The tiles kept: address, version and size. */
const kept = (page: Page) => page.evaluate(async ([name, host]) => {
  const cache = await caches.open(name), out: { path: string; version: string | null; bytes: number }[] = [];
  for (const key of await cache.keys()) {
    if (!key.url.startsWith(`${host}/planet/`)) continue;
    const response = await cache.match(key);
    if (!response) continue; // removed meanwhile
    out.push({ path: key.url.slice(host.length), version: response.headers.get("X-Letec-Version"), bytes: (await response.blob()).size });
  }
  return out;
}, [CACHE, HOST]);

test("a tile is kept gzipped, given back as it was, and not downloaded again", async ({ page, context }) => {
  const { asked, state } = await openWithTiles(context, page);
  const path = "/planet/20261206_080001_pt/12/2100/1380.pbf", body = tileBody(path).toString();
  expect(await get(page, path)).toBe(body);
  await expect.poll(async () => (await kept(page)).length).toBe(1);
  expect((await kept(page))[0].bytes).toBeLessThan(body.length / 4);
  expect(await get(page, path)).toBe(body);
  expect(asked).toEqual([path]);
  state.offline = true;
  expect(await get(page, path)).toBe(body);
});

/** Has every tile kept look as if it had been for this many days. */
const age = (page: Page, days: number) => page.evaluate(async ([name, kept]) => {
  const cache = await caches.open(name);
  for (const key of await cache.keys()) {
    const response = (await cache.match(key))!, headers = new Headers(response.headers);
    headers.set("X-Letec-Kept", kept);
    await cache.put(key, new Response(await response.blob(), { headers }));
  }
}, [CACHE, String(Date.now() - days * 86_400_000)]);

test("a tile kept for less than a month is not downloaded again for a new version of the map", async ({ page, context }) => {
  const { asked } = await openWithTiles(context, page);
  const place = "/12/2100/1380.pbf", old = `/planet/20261206_080001_pt${place}`, fresh = `/planet/20261213_080001_pt${place}`;
  await get(page, old);
  await expect.poll(async () => (await kept(page)).length).toBe(1);
  await age(page, 29);
  expect(await get(page, fresh)).toBe(tileBody(old).toString());
  expect(asked).toEqual([old]);
  await age(page, 31);
  expect(await get(page, fresh)).toBe(tileBody(fresh).toString());
  expect(asked).toEqual([old, fresh]);
});

test("after a month, a new version of the map takes the place of the old one, which still serves without network", async ({ page, context }) => {
  const { state } = await openWithTiles(context, page);
  const place = "/12/2100/1380.pbf", old = `/planet/20261206_080001_pt${place}`, fresh = `/planet/20261213_080001_pt${place}`;
  await get(page, old);
  await expect.poll(async () => (await kept(page)).length).toBe(1);
  await age(page, 31);
  state.offline = true;
  expect(await get(page, fresh)).toBe(tileBody(old).toString());
  expect(await get(page, "/planet/20261213_080001_pt/12/1/1.pbf")).toBe("failed");
  state.offline = false;
  expect(await get(page, fresh)).toBe(tileBody(fresh).toString());
  await expect.poll(async () => (await kept(page)).map(t => [t.path, t.version])).toEqual([[`/planet${place}`, "20261213_080001_pt"]]);
});

test("past its limit, the map kept loses its oldest tiles first", async ({ page, context }) => {
  // The same worker, with room for a few tiles only and checked at each one.
  await context.route("**/sw.js", async route => {
    const response = await route.fetch(), text = await response.text();
    const small = text.replace("MAX_TILE_BYTES = 100_000_000", "MAX_TILE_BYTES = 500").replace("Math.random() < 0.02", "true");
    expect(small).not.toBe(text);
    await route.fulfill({ response, body: small });
  });
  await openWithTiles(context, page);
  for (let x = 0; x < 12; x++) {
    await get(page, `/planet/20261206_080001_pt/12/${x}/1.pbf`);
    await expect.poll(async () => (await kept(page)).some(t => t.path === `/planet/12/${x}/1.pbf`)).toBe(true);
  }
  await expect.poll(async () => (await kept(page)).reduce((sum, t) => sum + t.bytes, 0)).toBeLessThanOrEqual(500);
  const left = (await kept(page)).map(t => Number(t.path.split("/")[3]));
  expect(left.length).toBeGreaterThan(1);
  expect(left).toEqual(Array.from({ length: left.length }, (_, i) => 12 - left.length + i));
});
