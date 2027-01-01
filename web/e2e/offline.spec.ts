// Offline: once the site and a stop have been opened, they keep working without a network.
import { test, expect } from "@playwright/test";
import { answerOutside, NOW, RELAY } from "./helpers.ts";

test.use({ serviceWorkers: "allow" });

test("a stop already opened still shows its timetable offline", async ({ page, context }) => {
  await answerOutside(context);
  // The first visit runs on the real clock: the fake one also replaces `performance`, through which the page tells
  // the worker which files it already read (the fixture timetable runs until the end of January 2027).
  await page.goto("./#p/0");
  await expect(page.locator("#view .title")).toHaveText("CHARLEROI Gare du Sud");
  // A single visit is enough: the worker keeps the files the page read before it was in control.
  await expect.poll(() => page.evaluate(async () => {
    const shell = await (await caches.open("letec-shell-v1")).keys();
    const data = await (await caches.open("letec-data-v2")).keys();
    return shell.some(k => /\/assets\/index-.*\.js$/.test(k.url)) && data.some(k => k.url.endsWith("/data/version.json"))
      && data.some(k => /\/data\/tec\/routes-/.test(k.url));
  }), { timeout: 10_000 }).toBe(true);

  await page.clock.setFixedTime(NOW);
  await context.setOffline(true);
  // Routes answer even offline: make the relay fail as it would.
  await context.unroute(`${RELAY}/**`);
  await context.route(`${RELAY}/**`, route => route.abort("internetdisconnected"));
  await context.route("**/v2/**", route => route.abort("internetdisconnected"));
  await page.reload();
  await expect(page.locator("#view .title")).toHaveText("CHARLEROI Gare du Sud");
  await expect(page.locator("#deps a.dep").first()).toContainText("10:00");
  await expect(page.locator("#deps")).toContainText("Hors ligne : horaires théoriques");
});

test("everything is only said to be on the device once the worker has the files of the app too", async ({ page, context }) => {
  await answerOutside(context);
  // The page gets the map library; the worker, which downloads it to keep it, waits for its own.
  let arrive = () => {}, held = 0;
  const library = new Promise<void>(resolve => { arrive = resolve; });
  await context.route(/assets\/maplibre-[^/]*\.js$/, async route => {
    if (route.request().serviceWorker()) { held++; await library; }
    await route.continue();
  });
  const said = () => page.evaluate(() => localStorage.getItem("letec.offline"));
  const kept = (name: string, file: string) => page.evaluate(async ([name, file]) =>
    (await (await caches.open(name)).keys()).some(k => k.url.includes(file)), [name, file]);
  await page.goto("./#p/0");
  await expect.poll(() => kept("letec-data-v2", "/data/tec/routes-"), { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(500);
  expect(held).toBeGreaterThan(0);
  expect(await said()).toBeNull();
  arrive();
  await expect.poll(said).not.toBeNull();
  expect(await kept("letec-shell-v1", "/assets/maplibre-")).toBe(true);
});

test("live data is never kept on the device, and what earlier versions kept is removed", async ({ page, context }) => {
  await answerOutside(context);
  let answers = 0;
  await context.route("**/v2/stib/**", route => { answers++; return route.fulfill({ contentType: "application/json", body: "{}" }); });
  // Left by an earlier version of the worker.
  await page.goto("./manifest.webmanifest");
  await page.evaluate(async () => (await caches.open("letec-shell-v1")).put("/v2/stib/trip-update?since=1", new Response("{}")));
  await page.goto("./");
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe("activated");
  const kept = await page.evaluate(async () => {
    for (let since = 1; since <= 5; since++) await (await fetch(`/v2/stib/vehicle-position?since=${since}`)).text();
    await new Promise(resolve => setTimeout(resolve, 500));
    const all = await Promise.all((await caches.keys()).map(async name => (await (await caches.open(name)).keys()).map(k => k.url)));
    return all.flat().filter(url => url.includes("/v2/"));
  });
  expect(answers).toBe(5);
  expect(kept).toEqual([]);
});
