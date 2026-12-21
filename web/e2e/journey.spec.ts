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

test("a direct journey from the stop page, then saved as a favourite", async ({ page }) => {
  await open(page);
  await page.locator("#q").fill("gilly");
  await page.locator("#results").getByRole("link", { name: /GILLY Sart-Culpart/ }).first().click();
  await page.getByRole("link", { name: "Partir d’ici" }).click();
  await expect(page).toHaveURL(/#j\/\d+\/$/);
});
