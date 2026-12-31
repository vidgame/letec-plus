// Changes likely to be missed are told, in the list and during the follow-up, on the fixture network at 10:00:
// line 1 (10:00) reaches Gare du Sud a few minutes before line 52 leaves (10:20), the next one being at 10:40.
import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "@playwright/test";
import { answerOutside, open, TODAY } from "./helpers.ts";

const late = (delay: number) => ({ trips: [
  { tripId: "gt:tec:1-0-1000-W", startDate: TODAY, routeId: "gr:tec:1", delay },
  { tripId: "gt:tec:52-0-1020-W", startDate: TODAY, routeId: "gr:tec:52", delay: 0 },
] });
const search = async (page: Page, delay?: number) => {
  await open(page, "", delay === undefined ? {} : late(delay));
  await page.locator("#q").fill("gosselies vers marcinelle");
  await page.locator("#q").press("Enter");
  const planned = page.locator("#view details.journey", { has: page.locator('a[href*="1-0-1000-W"]') });
  await expect(planned).toBeVisible();
  return planned;
};

test.beforeEach(async ({ page }) => {
  page.on("pageerror", error => { throw error; });
});

test("seven minutes to change: no warning, and how often it all works out", async ({ page }) => {
  await search(page, 0);
  const journey = page.locator("#view details.journey", { has: page.locator('a[href*="1-0-1015-W"]') });
  await expect(journey.locator(".tag.risk, .tag.bad")).toHaveCount(0);
  await journey.locator("summary").click();
  await expect(journey.locator(".chances")).toHaveText(/Ce trajet se passe comme prévu (environ [89] fois|plus de 9 fois) sur 10\./);
});

test("a change that a delay makes tight: the chance, and the next bus", async ({ page }) => {
  const journey = await search(page, 60);
  await expect(journey.locator(".tag.risk")).toContainText(/Correspondance risquée · ratée 1 fois sur \d/);
  await journey.locator("summary").click();
  await expect(journey).toContainText(/Elle est ratée environ 1 fois sur \d\. Bus 52 suivant : 10:40, arrivée 20 min plus tard\./);
  const results = await new AxeBuilder({ page }).include("#journeys").analyze();
  expect(results.violations.map(v => `${v.id}: ${v.nodes.map(n => n.html).join(" ")}`)).toEqual([]);
});

test("followed: one alert for the change at risk, and another journey from there", async ({ page }) => {
  await page.addInitScript(() => {
    const calls: unknown[] = (window as unknown as { buzz: unknown[] }).buzz = [];
    Object.defineProperty(navigator, "vibrate", { value: (pattern: unknown) => { calls.push(pattern); return true; } });
  });
  const buzz = () => page.evaluate(() => (window as unknown as { buzz: unknown[] }).buzz.length);
  const journey = await search(page, 60);
  await journey.locator("summary").click();
  await journey.getByRole("button", { name: "Lancer le suivi" }).click();
  const card = page.locator(".risk-card");
  await expect(card).toContainText("Correspondance risquée");
  await expect(card).toContainText("10:40");
  await expect.poll(buzz).toBe(1);
  // Opened again: the warning stays on the page, without another alert.
  await page.reload();
  await expect(card).toContainText("10:40");
  await page.waitForTimeout(500);
  expect(await buzz()).toBe(0);
  await page.locator("#step-next").click();
  await page.locator("#step-next").click();
  await card.getByRole("button", { name: "Chercher un autre trajet" }).click();
  await expect(page).toHaveURL(/#j/);
  await expect(page.locator("#from")).toHaveValue(/Gare du Sud/);
  await expect(page.locator("#view details.journey").first()).toContainText("52");
});

test("half an hour late since the search: the next bus is one that has not left yet", async ({ page }) => {
  const journey = await search(page, 0);
  await journey.locator("summary").click();
  await journey.getByRole("button", { name: "Lancer le suivi" }).click();
  await expect(page.locator("#step-next")).toBeVisible();
  // Line 1 now reaches Gare du Sud at 10:47 or so: the 52 of 10:20 and of 10:40 have left.
  await answerOutside(page, late(1800));
  await page.reload();
  const card = page.locator(".risk-card");
  await expect(card).toContainText("Correspondance compromise");
  await expect(card).toContainText("Bus 52 suivant : 11:00, arrivée 40 min plus tard.");
  await expect(card).not.toContainText("10:40");
});

test("a first bus said to be late: the time to leave keeps a margin", async ({ page }) => {
  // Line 1 of 10:15, said to leave at 10:25: 25 minutes ahead, four minutes of margin.
  await open(page, "", { trips: [{ tripId: "gt:tec:1-0-1015-W", startDate: TODAY, routeId: "gr:tec:1", delay: 600 }] });
  await page.locator("#q").fill("gosselies vers marcinelle");
  await page.locator("#q").press("Enter");
  const journey = page.locator("#view details.journey", { has: page.locator('a[href*="1-0-1015-W"]') });
  await expect(journey).toBeVisible();
  await expect(journey.locator("summary b")).toHaveText(/^10:21 → /);
  await journey.locator("summary").click();
  await expect(journey).toContainText("Soyez à l’arrêt vers 10:21 : le retard peut se réduire.");
  await expect(journey.locator(".board .at").first()).toContainText("10:25");
  const results = await new AxeBuilder({ page }).include("#journeys").analyze();
  expect(results.violations.map(v => v.id)).toEqual([]);
});
