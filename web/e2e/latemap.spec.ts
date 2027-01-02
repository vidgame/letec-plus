// The map library is much the largest file: what does not need the map is there before it.
import { test, expect, type Page } from "@playwright/test";
import { open } from "./helpers.ts";

/** Holds the map library back until the function returned is called. */
async function holdMap(page: Page) {
  let arrive = () => {};
  const library = new Promise<void>(resolve => { arrive = resolve; });
  await page.route(/assets\/maplibre-[^/]*\.js$/, async route => { await library; await route.continue(); });
  return arrive;
}

test("a journey typed before the map is there is worked out without it, then drawn on it", async ({ page }) => {
  const arrive = await holdMap(page);
  await open(page);
  await page.locator("#q").fill("gosselies vers marcinelle");
  await page.locator("#q").press("Enter");
  await expect(page.locator("#view details.journey").first()).toBeVisible();
  await expect(page.locator("#map canvas")).toHaveCount(0);
  arrive();
  await expect(page.locator("#map canvas")).toBeVisible();
  // Framed on the journey, from Gosselies to Marcinelle: the map remembers where it stopped.
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("letec.view") ?? "null")?.z ?? 0)).toBeGreaterThan(9);
  await expect(page.locator("#view details.journey").first()).toBeVisible();
});

test("departures show before the map; the stops around its centre wait for it", async ({ page }) => {
  const arrive = await holdMap(page);
  await open(page, "#p/0");
  await expect(page.locator("#deps a.dep").first()).toContainText("10:00");
  await page.evaluate(() => { location.hash = "#n"; });
  await expect(page.locator("#deps")).toHaveCount(0);
  await expect(page.locator("#nearby")).toHaveCount(0);
  arrive();
  await expect(page.locator("#nearby")).not.toBeEmpty();
});

test("the journey worker gets ready while the live data is awaited", async ({ page }) => {
  await open(page);
  let answer = () => {};
  const relay = new Promise<void>(resolve => { answer = resolve; });
  await page.unroute("https://relay.e2e.invalid/**");
  await page.route("https://relay.e2e.invalid/**", async route => { await relay; await route.abort(); });
  const script = page.waitForRequest(/planner\.worker/);
  await page.goto("./#j/4/6");
  await script;
  await expect(page.locator("#journeys")).toContainText("Calcul des trajets possibles");
  answer();
  await expect(page.locator("#view details.journey").first()).toBeVisible();
});

test("the detailed map chosen before the map is there is the one that comes", async ({ page }) => {
  const errors: string[] = [], arrive = await holdMap(page);
  page.on("pageerror", error => errors.push(String(error)));
  await open(page, "#o");
  await page.locator("#opt-detailed").check();
  const style = page.waitForRequest(/openfreemap\.org\/styles\/liberty/);
  arrive();
  await style;
  expect(errors).toEqual([]);
});
