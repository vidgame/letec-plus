// Favourites live in this browser (localStorage) and survive a reload; journey tracking resumes after one too.
import { test, expect } from "@playwright/test";
import { open } from "./helpers.ts";

test.beforeEach(async ({ page }) => {
  page.on("pageerror", error => { throw error; });
});

test("a favourite stop is kept after a reload and listed in Favoris", async ({ page }) => {
  await open(page, "#p/0");
  await page.getByRole("button", { name: "Ajouter aux favoris" }).click();
  await expect(page.getByRole("button", { name: "Retirer des favoris" })).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await page.goto("./#f");
  await expect(page.locator("#view")).toContainText("CHARLEROI Gare du Sud");
  await page.locator("#view").getByRole("link", { name: /CHARLEROI Gare du Sud/ }).first().click();
  await expect(page.getByRole("button", { name: "Retirer des favoris" })).toBeVisible();
  await page.getByRole("button", { name: "Retirer des favoris" }).click();
  await page.goto("./#f");
  await expect(page.locator("#view")).toContainText("Ouvrez un arrêt et touchez son étoile");
});

test("a favourite line", async ({ page }) => {
  await open(page, "#ln");
  await page.locator("#view").getByRole("link", { name: /Ligne M1/ }).click();
  await page.getByRole("button", { name: "Ajouter la ligne aux favoris" }).click();
  await page.goto("./#f");
  await expect(page.locator("#view")).toContainText("Charleroi · Gilly");
});

test("a favourite journey, and step-by-step tracking that survives a reload", async ({ page }) => {
  await open(page);
  await page.locator("#q").fill("gosselies vers gilly");
  await page.locator("#q").press("Enter");
  await page.getByRole("button", { name: "Ajouter le trajet aux favoris" }).click();
  await expect(page.getByRole("button", { name: "Retirer le trajet des favoris" })).toBeVisible();

  const first = page.locator("#view details.journey").first();
  await first.locator("summary").click();
  await first.getByRole("button", { name: "Lancer le suivi" }).click();
  await expect(page).toHaveURL(/#s$/);
  await expect(page.locator("#view")).toContainText("GOSSELIES Place");
  await page.reload();
  await expect(page.locator("#view")).toContainText("GOSSELIES Place");

  await page.goto("./#f");
  await expect(page.locator("#view")).toContainText(/GOSSELIES Place.*GILLY Sart-Culpart|GILLY/);
});

test("tracking starts from the list, without opening the journey", async ({ page }) => {
  await open(page);
  await page.locator("#q").fill("gosselies vers gilly");
  await page.locator("#q").press("Enter");
  const follow = page.locator("#view").getByRole("button", { name: "Lancer le suivi" });
  await expect(follow).toHaveCount(1);
  await follow.click();
  await expect(page).toHaveURL(/#s$/);
  await expect(page.locator("#view")).toContainText("GOSSELIES Place");
});

test("a favourite stop or line gone from the timetable is said, kept, and can be removed", async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("letec.favs", JSON.stringify([{ stopId: "NOWHERE", name: "VIEUX Arrêt" }, { stopId: "CGS1", name: "CHARLEROI Gare du Sud" }]));
    localStorage.setItem("letec.favLines", JSON.stringify([{ routeId: "gr:tec:999", short: "999" }]));
  });
  await open(page, "#f");
  const gone = page.locator(".gone-favs");
  await expect(gone).toHaveCount(2);
  await expect(gone.first()).toContainText("VIEUX Arrêt");
  await expect(gone.first()).toContainText("Absent des horaires actuels");
  await expect(gone.last()).toContainText("Ligne 999");
  // The stops still in the timetable are listed as before; no "add one" hint over a gone line.
  await expect(page.locator("#view")).toContainText("CHARLEROI Gare du Sud");
  await expect(page.locator("#view")).not.toContainText("Touchez l’étoile d’une ligne");
  // Kept until removed: a stop taken out during works comes back with the next timetable.
  await page.reload();
  await expect(page.locator(".gone-favs")).toHaveCount(2);
  await page.getByRole("button", { name: "Retirer VIEUX Arrêt des favoris" }).click();
  await page.getByRole("button", { name: "Retirer Ligne 999 des favoris" }).click();
  await expect(page.locator(".gone-favs")).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("letec.favs")!).map((f: { stopId: string }) => f.stopId))).toEqual(["CGS1"]);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("letec.favLines")!))).toEqual([]);
});
