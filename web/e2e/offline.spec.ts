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
      && data.some(k => /\/data\/[0-9a-f]{12}\/r\//.test(k.url));
  }), { timeout: 10_000 }).toBe(true);

  await page.clock.setFixedTime(NOW);
  await context.setOffline(true);
  // Routes answer even offline: make the relay fail as it would.
  await context.unroute(`${RELAY}/**`);
  await context.route(`${RELAY}/**`, route => route.abort("internetdisconnected"));
  await page.reload();
  await expect(page.locator("#view .title")).toHaveText("CHARLEROI Gare du Sud");
  await expect(page.locator("#deps a.dep").first()).toContainText("10:00");
  await expect(page.locator("#deps")).toContainText("Hors ligne : horaires théoriques");
});

test("the presentation page does not replace the app kept for offline use", async ({ page, context }) => {
  await answerOutside(context);
  await page.goto("./");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await page.goto("./a-propos");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Les horaires des bus TEC");
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Les horaires des bus TEC");
  await page.goto("./");
  await expect(page.locator("#search")).toBeVisible();
});
