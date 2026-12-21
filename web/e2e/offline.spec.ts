// Offline: once the site and a stop have been opened, they keep working without a network.
import { test, expect } from "@playwright/test";
import { answerOutside, NOW, RELAY } from "./helpers.ts";

test.use({ serviceWorkers: "allow" });

test("a stop already opened still shows its timetable offline", async ({ page, context }) => {
  await page.clock.setFixedTime(NOW);
  await answerOutside(context);
  await page.goto("./#p/0");
  await expect(page.locator("#deps a.dep").first()).toContainText("10:00");
  await page.evaluate(() => navigator.serviceWorker.ready);
  // The first visit is not controlled yet: reload once so the worker sees (and keeps) the files.
  await page.reload();
  await expect(page.locator("#deps a.dep").first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

  await context.setOffline(true);
  // Routes answer even offline: make the relay fail as it would.
  await context.unroute(`${RELAY}/**`);
  await context.route(`${RELAY}/**`, route => route.abort("internetdisconnected"));
  await page.reload();
  await expect(page.locator("#view .title")).toHaveText("CHARLEROI Gare du Sud");
  await expect(page.locator("#deps a.dep").first()).toContainText("10:00");
  await expect(page.locator("#deps")).toContainText("Hors ligne : horaires théoriques");
});
