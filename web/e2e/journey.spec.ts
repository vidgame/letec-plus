// Journey planning in the browser, on the fixture network at 10:00 on Monday 14 December 2026.
import { test, expect } from "@playwright/test";
import { open } from "./helpers.ts";

test.beforeEach(async ({ page }) => {
  page.on("pageerror", error => { throw error; });
});

test("a journey typed in the search box: Gosselies to Marcinelle, one change at Gare du Sud", async ({ page }) => {
  await open(page);
  await page.locator("#q").fill("gosselies vers marcinelle");
  await page.locator("#q").press("Enter");
  await expect(page).toHaveURL(/#j\//);
  const first = page.locator("#view .journey").first();
  await expect(first).toContainText("1 correspondance");
  await first.click();
  await expect(page.locator("#view")).toContainText("CHARLEROI Gare du Sud");
});

test("a direct metro journey planned from the stop page", async ({ page }) => {
  await open(page);
  await page.locator("#q").fill("gilly");
  await page.locator("#results").getByRole("link", { name: /GILLY Sart-Culpart/ }).first().click();
  await page.getByRole("link", { name: "Partir d’ici" }).click();
  await expect(page).toHaveURL(/#j\/\d+~GIL1\/$/);
  await page.locator("#to").fill("gare du sud");
  await page.locator("#suggest").getByText("CHARLEROI Gare du Sud").first().click();
  const first = page.locator("#view details.journey").first();
  await expect(first).toContainText("direct");
  await expect(first.locator(".legs")).toContainText("M1");
});

test("arrive by: the latest departures first", async ({ page }) => {
  await open(page, "#j/4/6");
  await expect(page.locator("#view details.journey").first()).toBeVisible();
  await page.getByLabel("Heure du trajet").selectOption("arrive");
  await page.getByLabel("Date et heure").fill("2026-12-14T12:00");
  await expect(page.locator("#view")).toContainText("Pour arriver au plus tard");
});
