// Without WebGL2 (old devices, hardware acceleration off) or without the map library, the site still works.
import { test, expect } from "@playwright/test";
import { open } from "./helpers.ts";

test.use({ launchOptions: { args: ["--disable-webgl", "--disable-3d-apis"] } });

test("no WebGL: departures, search, journeys and nearby stops work without the map", async ({ page }) => {
  page.on("pageerror", error => { throw error; });
  await open(page, "#p/0");
  await expect(page.locator(".no-map-note")).toContainText("WebGL2");
  await expect(page.locator("#deps a.dep").first()).toContainText("10:00");
  await page.locator("#q").fill("gosselies vers gilly");
  await page.locator("#q").press("Enter");
  await expect(page.locator("#view details.journey").first()).toBeVisible();
  await page.goto("./#n");
  await expect(page.locator("#nearby")).toContainText("CHARLEROI Ville Haute");
});
