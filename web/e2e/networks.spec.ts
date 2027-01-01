// The other networks (the fixture also publishes a line of the STIB): absent until they are added in the settings.
import { test, expect } from "@playwright/test";
import { open } from "./helpers.ts";

test("a network is added in the settings, kept, and taken away again", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", r => { if (r.url().includes("/data/stib/")) asked.push(r.url()); });
  await open(page, "#ln");
  await expect(page.locator("#view").getByRole("link", { name: /Ligne 52/ })).toBeVisible();
  await expect(page.locator("#view").getByRole("link", { name: /Ligne 81/ })).toHaveCount(0);
  expect(asked).toEqual([]);

  await page.goto("./#o");
  await page.getByLabel(/STIB/).check();
  await expect(page.getByLabel(/STIB/)).toBeChecked();
  await expect(page.locator("#view")).toContainText("LETEC, STIB-MIVB – Open Data");
  await page.goto("./#ln");
  await page.locator("#view").getByRole("link", { name: /Ligne 81/ }).first().click();
  await expect(page.locator("#view h2")).toContainText("Fiche horaire");
  await expect(page.locator("#view")).toContainText("MARIUS RENARD");
  expect(asked.length).toBeGreaterThan(0);

  await page.goto("./#o");
  await page.getByLabel(/STIB/).uncheck();
  await expect(page.getByLabel(/STIB/)).not.toBeChecked();
  await page.goto("./#ln");
  await expect(page.locator("#view").getByRole("link", { name: /Ligne 52/ })).toBeVisible();
  await expect(page.locator("#view").getByRole("link", { name: /Ligne 81/ })).toHaveCount(0);
});

for (const address of ["#stib/81", "#p/0~stib%3A5001", "#l/9~gr%3Astib%3A55"]) {
  test(`a link to another network offers to add it: ${address}`, async ({ page }) => {
    await open(page, address);
    await page.getByRole("button", { name: "Ajouter STIB" }).click();
    await expect(page.locator("#view")).toContainText(address.startsWith("#p") ? "MONTGOMERY" : "MARIUS RENARD");
  });
}

test("the TEC can be left out: nothing of it is asked for, and one network always stays", async ({ page }) => {
  await open(page, "#o");
  await expect(page.getByLabel(/^TEC/)).toBeDisabled();
  await page.getByLabel(/STIB/).check();
  await expect(page.getByLabel(/STIB/)).toBeChecked();
  await expect(page.getByLabel(/^TEC/)).toBeEnabled();
  await page.getByLabel(/^TEC/).uncheck();
  await expect(page.getByLabel(/^TEC/)).not.toBeChecked();
  await expect(page.getByLabel(/STIB/)).toBeDisabled();
  await expect(page.locator("#view")).toContainText("Source : STIB-MIVB – Open Data");
  const asked: string[] = [];
  page.on("request", r => { if (/\/data\/tec\/|\/v1\/tec\//.test(r.url())) asked.push(r.url()); });
  await page.goto("./#ln");
  await page.reload();
  await expect(page.locator("#view").getByRole("link", { name: /Ligne 81/ })).toBeVisible();
  await expect(page.locator("#view").getByRole("link", { name: /Ligne 52/ })).toHaveCount(0);
  await page.goto("./#p/0~stib%3A5001");
  await expect(page.locator("#view")).toContainText("Pas de temps réel pour les réseaux choisis");
  await page.goto("./#i");
  await expect(page.locator("#alerts")).toContainText("Pas de temps réel pour les réseaux choisis");
  expect(asked).toEqual([]);
  // A link to a line of the TEC offers it again.
  await page.goto("./#tec/52");
  await page.getByRole("button", { name: "Ajouter TEC" }).click();
  await expect(page.locator("#view h2")).toContainText("Fiche horaire");
});

test("a journey on an added network, searched in the worker", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("letec.networks", '["stib"]'));
  await open(page, "#j/0~stib%3A5001/0~stib%3A5002");
  await expect(page.locator("#view")).toContainText("10:04");
});
