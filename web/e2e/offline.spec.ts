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
