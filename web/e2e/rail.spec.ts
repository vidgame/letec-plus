// The metro and the trams told apart from the buses: an M or a tram in front of the number, and first in the lists.
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { NOW, open, tablesOf } from "./helpers.ts";

/** The three networks, with the only STIB line of the fixture made the metro line 5. */
async function withMetro(page: Page) {
  await page.route("**/data/version.json*", route => route.continue({ url: route.request().url().replace(/version\.json.*/, "version-networks.json") }));
  await page.route(/\/data\/stib\/index-/, async route => {
    const response = await route.fetch(), index = await response.json();
    index.routes[0][0] = "5"; index.routes[0][4] = 1;
    await route.fulfill({ response, json: index });
  });
  await page.route(/\/v2\/(stib|delijn)\//, route => route.fulfill({ body: tablesOf([{ t: NOW.getTime() / 1000, tables: { v: [], u: [], c: [], p: [], a: [] } }]) }));
  await page.addInitScript(() => localStorage.setItem("letec.networks", '["tec","stib","delijn"]'));
}

for (const colorScheme of ["light", "dark"] as const) test(`metros and trams stand out from the buses (${colorScheme})`, async ({ page }) => {
  await page.emulateMedia({ colorScheme });
  await withMetro(page);
  await open(page, "#ln");
  const rows = page.locator("#llist a.row");
  // Read out: the kind, the network, the line.
  await expect(rows.first()).toHaveAccessibleName(/^Métro STIB 5 /);
  await expect(rows.nth(1)).toHaveAccessibleName(/^Ligne TEC M1 /);
  await expect(rows.nth(2)).toHaveAccessibleName(/^Tram De Lijn 1 /);
  await expect(rows.first().locator(".badge.stib-metro-5 .plate.metro")).toBeVisible();
  await expect(rows.nth(1).locator(".badge.tec-metro .plate.metro")).toBeVisible();
  await expect(rows.nth(2).locator(".badge.net-delijn .plate.tram")).toBeVisible();
  await expect(rows.nth(3).locator(".badge")).toBeVisible();
  await expect(rows.nth(3).locator(".plate")).toHaveCount(0); // a bus
  const { violations } = await new AxeBuilder({ page }).include("#view").analyze();
  expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.html).join(" ")}`)).toEqual([]);
  await page.locator('[data-type="tram"]').click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("1");
});
