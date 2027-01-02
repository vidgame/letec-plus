// A page left open while new timetables are published: it offers to reload, and recovers by itself when it needs a
// file of its old timetable that the site no longer has.
import { createHash } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { APP_NAME } from "../src/app.ts";
import { answerOutside, NOW, open, RELAY } from "./helpers.ts";

const NEWER = { contentType: "application/json", body: JSON.stringify({ format: 2, v: "ffffffffffff", published: "2026-12-15", networks: [] }) };
/** Lines, all together or one by one (the stops too, already read in these tests). */
const LINES = /\/data\/tec\/(routes-)?[0-9a-f]{12}\.(bin|json)$/;
/** The timetable files kept on the device. */
const cached = (page: Page) => page.evaluate(async () =>
  (await (await caches.open("letec-data-v2")).keys()).map(k => new URL(k.url).pathname.replace(/^.*\/data\//, "")).sort());

const everythingHere = (page: Page) => expect.poll(() => page.evaluate(() => localStorage.getItem("letec.offline")), { timeout: 15_000 }).not.toBeNull();

test("old timetable gone from the site: the page reloads onto the new one", async ({ page }) => {
  // With the data saver on, the line list needs no timetable file yet: the first one is asked for once it has changed.
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  await open(page, "#ln");
  await expect(page.locator("#view").getByRole("link", { name: /Ligne 52/ })).toBeVisible();
  // The nightly deployment: a new version.json, and the files of the lines that changed answered 404.
  let published = false;
  await page.route("**/data/version.json*", async route => published ? route.fulfill(NEWER) : route.fallback());
  await page.route(LINES, route => published ? route.fulfill({ status: 404, body: "" }) : route.abort());
  published = true;
  await page.locator("#view").getByRole("link", { name: /Ligne 52/ }).click();
  // Asked while the page reloads, the question fails: ask again once the new page is there.
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("letec.reloaded")).catch(() => null)).not.toBeNull();
});

test("timetables published while the page is open: a bar offers to reload", async ({ page }) => {
  await open(page, "#ln");
  await expect(page.locator("#view").getByRole("link", { name: /Ligne 52/ })).toBeVisible();
  await page.route("**/data/version.json*", route => route.fulfill(NEWER));
  // Half an hour later, the page comes back to the foreground.
  await page.evaluate(() => { const later = Date.now() + 31 * 60_000; Date.now = () => later; });
  // Again until it listens: the page only does so once its map is there.
  await expect(async () => {
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(page.locator("#update")).toContainText("Nouveaux horaires disponibles", { timeout: 1000 });
  }).toPass();
  await page.locator("#update").getByRole("button", { name: "Plus tard" }).click();
  await expect(page.locator("#update")).toBeHidden();
});

test.describe("with the service worker", () => {
  test.use({ serviceWorkers: "allow" });

  test("a new version of the site taking over shows the reload bar", async ({ page }) => {
    await open(page, "#ln");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await expect(page.locator("#view").getByRole("link", { name: /Ligne 52/ })).toBeVisible();
    await expect(async () => { // again until it listens, as above
      await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event("controllerchange")));
      await expect(page.locator("#update")).toContainText(`${APP_NAME} : nouvelle version disponible`, { timeout: 1000 });
    }).toPass();
  });

  for (const damage of ["empty", "cut short"]) test(`files kept ${damage} on the device: downloaded again, and the page works`, async ({ page, context }) => {
    await page.clock.setFixedTime(NOW);
    await answerOutside(context);
    await page.goto("./#ln");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    // Once the page has downloaded everything and tidied up: it would otherwise remove some of them meanwhile.
    await everythingHere(page);
    // The list, the stops and the lines.
    await expect.poll(async () => (await cached(page)).filter(name => name !== "version.json").length, { timeout: 15_000 }).toBeGreaterThan(2);
    const damaged = await page.evaluate(async damage => {
      const cache = await caches.open("letec-data-v2"), names: string[] = [];
      for (const key of await cache.keys()) if (!key.url.endsWith("version.json")) {
        const kept = await cache.match(key);
        if (!kept) continue;
        const packed = kept.headers.has("X-Letec-Packed");
        const gzip = (b: Blob) => b.stream().pipeThrough(new CompressionStream("gzip"));
        const content = await new Response(packed ? kept.body!.pipeThrough(new DecompressionStream("gzip")) : kept.body).blob();
        const part = content.slice(0, damage === "empty" ? 0 : content.size >> 1);
        await cache.put(key, new Response(packed ? gzip(part) : part, { headers: kept.headers }));
        names.push(key.url);
      }
      return names.length;
    }, damage);
    expect(damaged).toBeGreaterThan(2);
    await page.goto("./#p/0");
    await page.reload();
    await expect(page.locator("#deps a.dep").first()).toContainText("10:0", { timeout: 15_000 });
    // The copies are good again.
    await expect.poll(() => page.evaluate(async () => {
      const cache = await caches.open("letec-data-v2");
      const good = await Promise.all((await cache.keys()).map(async key => {
        const kept = await cache.match(key);
        if (!kept) return false;
        const packed = kept.headers.has("X-Letec-Packed") || key.url.endsWith(".bin");
        try {
          const text = await new Response(packed ? kept.body!.pipeThrough(new DecompressionStream("gzip")) : kept.body).text();
          if (!key.url.endsWith(".bin")) JSON.parse(text);
          return text.length > 0;
        } catch { return false; }
      }));
      return good.length > 2 && good.every(Boolean);
    }), { timeout: 15_000 }).toBe(true);
  });

  test("the half-hourly check keeps the timetable this page still runs on", async ({ page, context }) => {
    await open(page, "#ln");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await page.locator("#view").getByRole("link", { name: /Ligne 52/ }).click();
    await expect(page.locator("#view h2")).toContainText("52");
    await everythingHere(page);
    const before = await cached(page);
    // New timetables published; the worker's own requests go through the context.
    await context.route("**/data/version.json*", route => route.fulfill(NEWER));
    await page.evaluate(() => { const later = Date.now() + 31 * 60_000; Date.now = () => later; });
    await expect(async () => {
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect(page.locator("#update")).toContainText("Nouveaux horaires disponibles", { timeout: 1000 });
    }).toPass();
    // Until the reload, the page needs its own timetable, offline too.
    expect(await cached(page)).toEqual(before);
  });

  test("new timetables: only the line that changed is downloaded, and everything works offline", async ({ page, context, request, baseURL }) => {
    const file = async (name: string) => (await request.get(new URL(`data/${name}`, baseURL).href)).text();
    const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);
    const version = JSON.parse(await file("version.json")), index = JSON.parse(await file(`tec/index-${version.networks[0].index}.json`));

    await answerOutside(context);
    // Left by the site's previous format: to be removed.
    await page.goto("./#ln");
    await page.evaluate(async () => (await caches.open("letec-data-v2")).put("data/aaaaaaaaaaaa/r/1.json", new Response("{}")));
    await page.reload();
    // The few stops of this network are a single part.
    const files = [`tec/${index.stops[0]}.json`, `tec/index-${version.networks[0].index}.json`, `tec/routes-${index.bundles.routes}.bin`, "version.json"];
    await expect.poll(() => cached(page), { timeout: 15_000 }).toEqual(files);

    // The night's publication: line 52 leaves two minutes later.
    const old = index.routes[2][6], line = JSON.parse(await file(`tec/${old}.json`));
    for (const p of line.p) p.t[0] += 2;
    const part = JSON.stringify(line), hash = digest(part);
    index.routes[2][6] = hash;
    index.bundles.routes = "eeeeeeeeeeee";
    const newIndex = JSON.stringify(index), at = digest(newIndex);
    const online: Record<string, string> = {
      "version.json": JSON.stringify({ ...version, v: "ffffffffffff", networks: [{ ...version.networks[0], index: at }] }),
      [`tec/index-${at}.json`]: newIndex, [`tec/${hash}.json`]: part,
    };
    const asked: string[] = [];
    await context.route("**/data/**", route => {
      const name = route.request().url().replace(/^.*\/data\//, "");
      asked.push(name);
      return online[name] ? route.fulfill({ contentType: "application/json", body: online[name] }) : route.fulfill({ status: 404, body: "" });
    });
    await page.reload();
    const kept = [`tec/${hash}.json`, `tec/index-${at}.json`, files[0], files[2], "version.json"].sort();
    await expect.poll(() => cached(page), { timeout: 15_000 }).toEqual(kept);
    expect([...new Set(asked)].sort()).toEqual(Object.keys(online).sort());

    await page.clock.setFixedTime(NOW);
    await context.setOffline(true);
    await context.unroute("**/data/**");
    await context.route("**/data/**", route => route.abort("internetdisconnected"));
    await context.unroute(`${RELAY}/**`);
    await context.route(`${RELAY}/**`, route => route.abort("internetdisconnected"));
    await context.route("**/v2/**", route => route.abort("internetdisconnected"));
    await page.reload();
    // Never opened before, on the changed line and on another one.
    await page.goto("./#t/2/0/52-0-1000-W/2026-12-14/0");
    await expect(page.locator("#view")).toContainText("10:02");
    await page.goto("./#t/0/0/1-0-1000-W/2026-12-14/0");
    await expect(page.locator("#view")).toContainText("10:06");
  });

  test("connection lost during an update: the previous timetable still works offline", async ({ page, context }) => {
    await answerOutside(context);
    await page.goto("./#ln");
    await everythingHere(page);
    const before = await cached(page);
    // The new version is announced, and nothing more gets through.
    const cut = { ...JSON.parse(NEWER.body), networks: [{ id: "tec", name: "TEC", published: "2026-12-15", index: "ffffffffffff" }] };
    await context.route("**/data/**", route => route.request().url().endsWith("version.json")
      ? route.fulfill({ contentType: "application/json", body: JSON.stringify(cut) }) : route.abort("internetdisconnected"));
    await page.reload();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await page.waitForTimeout(500);
    expect(await cached(page)).toEqual(before);
    await context.unroute("**/data/**");
    await context.route("**/data/**", route => route.abort("internetdisconnected"));
    await page.reload();
    await expect(page.locator("#view").getByRole("link", { name: /Ligne 52/ })).toBeVisible();
  });
});
