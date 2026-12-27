// A page left open while new timetables are published: it offers to reload, and recovers by itself when it needs a
// file of its old timetable that the site no longer has.
import { test, expect } from "@playwright/test";
import { APP_NAME } from "../src/app.ts";
import { open } from "./helpers.ts";

test("old timetable gone from the site: the page reloads onto the new one", async ({ page }) => {
  // The line list needs no route file yet: the first one is asked for once the timetable has changed.
  await open(page, "#ln");
  await expect(page.locator("#view").getByRole("link", { name: /Ligne 52/ })).toBeVisible();
  // The nightly deployment: a new version.json, and the old route files answered 404.
  let published = false;
  await page.route("**/data/version.json*", async route => {
    if (!published) return route.fallback();
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ v: "ffffffffffff", published: "2026-12-15" }) });
  });
  await page.route(/\/data\/[0-9a-f]{12}\/r\//, route => published ? route.fulfill({ status: 404, body: "" }) : route.fallback());
  published = true;
  await page.locator("#view").getByRole("link", { name: /Ligne 52/ }).click();
  // Asked while the page reloads, the question fails: ask again once the new page is there.
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("letec.reloaded")).catch(() => null)).not.toBeNull();
});

test("timetables published while the page is open: a bar offers to reload", async ({ page }) => {
  await open(page, "#ln");
  await expect(page.locator("#view").getByRole("link", { name: /Ligne 52/ })).toBeVisible();
  await page.route("**/data/version.json*", route =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ v: "ffffffffffff", published: "2026-12-15" }) }));
  // Half an hour later, the page comes back to the foreground.
  await page.evaluate(() => {
    const later = Date.now() + 31 * 60_000;
    Date.now = () => later;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("#update")).toContainText("Nouveaux horaires TEC disponibles");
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
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event("controllerchange")));
    await expect(page.locator("#update")).toContainText(`${APP_NAME} : nouvelle version disponible`);
  });

  test("the half-hourly check keeps the timetable this page still runs on", async ({ page, context }) => {
    await open(page, "#ln");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await page.locator("#view").getByRole("link", { name: /Ligne 52/ }).click();
    await expect(page.locator("#view h2")).toContainText("52");
    const kept = () => page.evaluate(async () =>
      (await (await caches.open("letec-data-v2")).keys()).filter(k => /\/data\/[0-9a-f]{12}\//.test(k.url)).length);
    await expect.poll(kept).toBeGreaterThan(0);
    const before = await kept();
    // New timetables published; the worker's own requests go through the context.
    await context.route("**/data/version.json*", route =>
      route.fulfill({ contentType: "application/json", body: JSON.stringify({ v: "ffffffffffff", published: "2026-12-15" }) }));
    await page.evaluate(() => {
      const later = Date.now() + 31 * 60_000;
      Date.now = () => later;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(page.locator("#update")).toContainText("Nouveaux horaires TEC disponibles");
    // Until the reload, the page needs its own timetable, offline too.
    expect(await kept()).toBe(before);
  });
});
