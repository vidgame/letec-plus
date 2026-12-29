// Stops, lines and trips of the fixture network (tools/fixture_gtfs.py) at 10:00 on Monday 14 December 2026.
import { test, expect } from "@playwright/test";
import { chooseDirection, open, TODAY } from "./helpers.ts";

test.beforeEach(async ({ page }) => {
  page.on("pageerror", error => { throw error; });
});

test("search a stop, see its departures with live delays, filter by line", async ({ page }) => {
  await open(page, "", { trips: [{ tripId: "gt:tec:1-1-1000-W", startDate: TODAY, routeId: "gr:tec:1", delay: 240 }] });
  await page.locator("#q").fill("gare du sud");
  await page.locator("#results").getByRole("link", { name: /CHARLEROI Gare du Sud/ }).first().click();
  await expect(page.locator("#view .title")).toHaveText("CHARLEROI Gare du Sud");
  const first = page.locator("#deps a.dep").first();
  // Line 1 leaves the station at 10:00 towards Gosselies, four minutes late.
  await expect(first).toContainText("GOSSELIES Place");
  await expect(first).toContainText("10:04");
  await expect(first).toContainText("+4 min");
  await page.locator("#lines").getByRole("button", { name: "52", exact: true }).click();
  await expect(page.locator("#deps a.dep").first()).toContainText("COUILLET Bas");
  await expect(page.locator("#deps a.dep", { hasText: "GOSSELIES" })).toHaveCount(0);
});

test("a departure opens its trip, with every stop and the live delay", async ({ page }) => {
  await open(page, "#p/0", { trips: [{ tripId: "gt:tec:1-1-1000-W", startDate: TODAY, routeId: "gr:tec:1", delay: 240 }] });
  await page.locator("#deps a.dep", { hasText: "GOSSELIES" }).first().click();
  await expect(page).toHaveURL(/#t\//);
  for (const stop of ["CHARLEROI Ville Haute", "JUMET Hôtel de Ville", "GOSSELIES Place"]) await expect(page.locator("#view")).toContainText(stop);
  // 10:00 + 4 + 6 + 7 minutes, 4 late: Gosselies at 10:21.
  await expect(page.locator("#view")).toContainText("10:21");
});

test("a stop the TEC has no data for shows the delay the bus had at its last stop, as an estimate", async ({ page }) => {
  const ids = ["CGS1", "CVH1", "JUM1", "GOS1"];
  await open(page, "#p/0", { trips: [{ tripId: "gt:tec:1-1-1000-W", startDate: TODAY, routeId: "gr:tec:1",
    stops: ids.map((id, i) => ({ sequence: i + 1, stopId: `gs:tec:${id}`, delay: i ? undefined : 240 })) }] });
  const first = page.locator("#deps a.dep", { hasText: "GOSSELIES" }).first();
  await expect(first).toContainText("+4 min");
  await expect(first).not.toContainText("≈");
  await first.click();
  const last = page.locator("#view li", { hasText: "GOSSELIES Place" }).last();
  await expect(last).toContainText("10:21");
  await expect(last).toContainText("≈ +4 min");
});

test("the beta is mentioned in the settings only", async ({ page }) => {
  await open(page, "");
  await expect(page.locator("#settings")).toBeVisible();
  await expect(page.locator("#top")).not.toContainText(/bêta/i);
  await page.locator("#settings").click();
  await page.locator("#view").getByRole("link", { name: /^Version .*bêta/ }).click();
  await expect(page.locator("#view h2")).toContainText("Version");
});

test("relay down: theoretical times, and the reason said plainly", async ({ page }) => {
  await open(page, "#p/0", { status: 500 });
  await expect(page.locator("#deps a.dep").first()).toContainText("10:00");
  await expect(page.locator("#deps")).toContainText("horaires théoriques");
});

test("line, direction and timetable", async ({ page }) => {
  await open(page, "#ln");
  await page.locator("#view").getByRole("link", { name: /Ligne 52/ }).click();
  // Straight to the timetable, as in the app; the direction is changed from it.
  await chooseDirection(page, /Vers COUILLET Bas/);
  for (const stop of ["CHARLEROI Gare du Sud", "MARCINELLE Église", "COUILLET Bas"]) await expect(page.locator("#view")).toContainText(stop);
});

test("metro lines are listed apart", async ({ page }) => {
  await open(page, "#ln");
  await page.locator("#view").getByRole("button", { name: "Métro" }).click();
  await expect(page.locator("#view").getByRole("link", { name: /Ligne M1/ })).toBeVisible();
  await expect(page.locator("#view").getByRole("link", { name: /Ligne 52/ })).toHaveCount(0);
});

test("traffic alerts are listed, and shown on their line", async ({ page }) => {
  const alerts = [{ id: "a1", header: "Travaux rue de Marcinelle", description: "L’arrêt MARCINELLE Église est déplacé.", routes: ["gr:tec:52"] }];
  await open(page, "#i", { alerts });
  await expect(page.locator("#view")).toContainText("Travaux rue de Marcinelle");
  await page.goto("./#ln");
  await page.locator("#view").getByRole("link", { name: /Ligne 52/ }).click();
  await expect(page.locator("#view")).toContainText("Travaux rue de Marcinelle");
});

test("an address found by Photon opens as a pin with nearby stops", async ({ page }) => {
  await open(page);
  await page.locator("#q").fill("rue de la montagne");
  await page.locator("#results").getByRole("link", { name: /Rue de la Montagne/ }).click();
  await expect(page).toHaveURL(/#m\//);
  await expect(page.locator("#view")).toContainText("CHARLEROI Ville Haute");
});
