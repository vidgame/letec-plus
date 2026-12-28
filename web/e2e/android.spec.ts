// What the site shares with the Android app's screens: header and shortcuts, search page, timetable, favourites.
import { test, expect } from "@playwright/test";
import { open, TODAY } from "./helpers.ts";

test.beforeEach(async ({ page }) => {
  page.on("pageerror", error => { throw error; });
});

test("phone: shortcuts under the map, a search page, and a sheet under the map for a stop", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "phone layout");
  await open(page);
  const height = page.viewportSize()!.height;
  const nav = page.getByRole("navigation", { name: "Raccourcis" });
  await expect(nav.getByRole("link")).toHaveText(["Arrêts proches", "Horaires", "Favoris"]);
  // "Horaires" covers the page, header included.
  await nav.getByRole("link", { name: "Horaires" }).click();
  await expect(page.locator("#view h2")).toHaveText("Lignes et horaires");
  await expect.poll(async () => (await page.locator("#panel").boundingBox())!.height).toBe(height);
  // A stop comes up under the map: the search box stays usable.
  await page.goto("./#p/0");
  await expect.poll(async () => (await page.locator("#panel").boundingBox())!.y).toBeGreaterThan(height * 0.45);
  await page.locator("#q").fill("gosselies");
  await expect(page.locator("#results a.row").first()).toContainText("GOSSELIES Place");
});

test("phone: the map enlarged and back", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "phone layout");
  await open(page);
  const before = (await page.locator("#map").boundingBox())!.height;
  await page.getByRole("button", { name: "Agrandir la carte" }).click();
  await expect(page.locator("#top")).toBeHidden();
  expect((await page.locator("#map").boundingBox())!.height).toBeGreaterThan(before + 100);
  await page.getByRole("button", { name: "Réduire la carte" }).click();
  await expect(page.locator("#q")).toBeVisible();
});

test("computer: shortcuts beside the search, spread over the map, and the settings on the right", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "computer layout");
  await open(page, "#ln");
  const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
  const top = await box("#top"), panel = await box("#panel");
  const links = page.getByRole("navigation", { name: "Raccourcis" }).getByRole("link");
  await expect(links).toHaveCount(4);
  for (const link of await links.all()) {
    const b = (await link.boundingBox())!;
    expect(b.x).toBeGreaterThan(panel.x + panel.width);
    expect(b.y + b.height / 2).toBeCloseTo(top.y + top.height / 2, 0);
  }
  await page.getByRole("link", { name: "Réglages" }).click();
  await expect.poll(async () => { const p = await box("#panel"); return p.x + p.width; }).toBe(page.viewportSize()!.width);
  await page.getByRole("link", { name: "Fermer les réglages" }).click();
  // Back to what was open before.
  await expect(page.locator("#view h2")).toHaveText("Lignes et horaires");
  await expect.poll(async () => (await box("#panel")).x).toBe(0);
});

test("the lines are a shortcut of the search, not a part of the journey page", async ({ page }) => {
  await open(page, "#j");
  await expect(page.locator(".route-form")).toBeVisible();
  await expect(page.locator("#view a[href='#ln']")).toHaveCount(0);
  await open(page);
  await page.locator("#q").click();
  await page.locator("#results").getByRole("link", { name: "Lignes", exact: true }).click();
  await expect(page.locator("#view h2")).toHaveText("Lignes et horaires");
});

test("the timetable opens on the next departure, turns round, and closes on the map", async ({ page }) => {
  await open(page, "#ln");
  await page.locator("#view").getByRole("link", { name: /Ligne 52/ }).click();
  await expect(page.locator("#trip-chips .on")).toHaveText("10:00");
  await expect(page.locator("#vehicles-label")).toHaveText("Véhicules · 52");
  const direction = page.locator(".towards a.grow"), first = await direction.innerText();
  await page.getByRole("link", { name: /Inverser le sens/ }).click();
  await expect(direction).not.toHaveText(first);
  await page.getByRole("link", { name: "Fermer" }).click();
  await expect(page.locator("body.home")).toBeAttached();
});

test("a short trip opened from the stop leads to every departure of its direction", async ({ page }, info) => {
  await open(page, "#p/0");
  await page.locator("#deps a.dep", { hasText: "MARCINELLE" }).click();
  await expect(page.locator("#view h2")).toHaveText("Course Vers MARCINELLE Église");
  if (info.project.name === "phone") {
    // The map has the top of the screen to itself, search box included, and more than half of it.
    await expect(page.locator("#q")).toBeHidden();
    expect((await page.locator("#map").boundingBox())!.y).toBe(0);
    // The sheet to the whole screen from a button, and back.
    const height = async () => (await page.locator("#panel").boundingBox())!.height;
    await expect.poll(height).toBeLessThan(page.viewportSize()!.height * 0.45);
    await page.getByRole("button", { name: "Afficher en plein écran" }).click();
    await expect.poll(height).toBe(page.viewportSize()!.height);
    await page.getByRole("button", { name: "Réduire le panneau", exact: true }).click();
    await expect.poll(height).toBeLessThan(page.viewportSize()!.height * 0.6);
  } else {
    await expect(page.locator(".sheet-size")).toBeHidden();
    await expect(page.locator("#q")).toBeVisible();
  }
  await page.getByRole("link", { name: "Fiche horaire de la ligne" }).click();
  // Named after the usual end, the short trip chosen and told apart, the others there too.
  await expect(page.locator(".towards a.grow")).toContainText("Vers COUILLET Bas");
  await expect(page.locator("#q")).toBeVisible();
  await expect(page.locator("#trip-chips .on")).toHaveText(/12:05\s*→ MARCINELLE Église/);
  await expect(page.locator(".origin")).toContainText("vers MARCINELLE Église");
  for (const time of ["10:00", "12:00", "12:20"]) await expect(page.locator("#trip-chips").getByText(time, { exact: true })).toBeAttached();
  await page.locator(".towards a.grow").click();
  await expect(page.locator("#view .card").getByRole("link", { name: /Vers COUILLET Bas/ })).toContainText("Aussi vers MARCINELLE Église");
});

test("a trip opens on the stop it is at, not on the first one", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "phone layout");
  await page.setViewportSize({ width: 390, height: 480 });
  await open(page, "#t/0/0/1-0-1000-W/2026-12-14/3");
  await expect(page.locator("#stops .here")).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.locator("#view").evaluate(v => v.scrollTop)).toBeGreaterThan(0);
});

test("cancelled trips in a banner: the first four, then all of them", async ({ page }) => {
  const trips = ["0900", "1000", "1100", "1200", "1300"].map(time => ({ tripId: `gt:tec:52-0-${time}-W`, startDate: TODAY, routeId: "gr:tec:52", canceled: true }));
  await open(page, "#l/2/a", { trips });
  const banner = page.locator("#cancelled-note");
  await expect(banner.locator("summary")).toHaveText("Courses supprimées : 09:00, 10:00, 11:00, 12:00…");
  await banner.locator("summary").click();
  await expect(banner.locator("li")).toHaveCount(5);
  await expect(page.locator("#trip-chips .cancelled")).toHaveCount(5);
});

test("stars in the lists add a line to the favourites and take it out", async ({ page }) => {
  await open(page, "#ln");
  await page.getByRole("button", { name: "Ajouter la ligne 52 aux favoris" }).click();
  await expect(page.getByRole("button", { name: "Retirer la ligne 52 des favoris" })).toBeFocused();
  await page.goto("./#f");
  await expect(page.locator("#view .card", { hasText: "Ligne 52" })).toContainText("Bus · Charleroi · Couillet");
  await page.getByRole("button", { name: "Retirer la ligne 52 des favoris" }).click();
  await expect(page.locator("#view")).toContainText("Touchez l’étoile à côté d’une ligne");
});
