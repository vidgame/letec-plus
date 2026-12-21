// Without WebGL2 (old devices, hardware acceleration off) or without the map library, the site still works.
import { test, expect } from "@playwright/test";
import { open } from "./helpers.ts";

test("the map library failing to download leaves the rest of the site working", async ({ page }) => {
  await page.route(/assets\/(map|maplibre)-.*\.js$/, route => route.abort());
  await open(page, "#ln");
  await expect(page.locator(".no-map-note")).toContainText("téléchargée");
  await expect(page.locator("#view").getByRole("link", { name: /Ligne 52/ })).toBeVisible();
});
