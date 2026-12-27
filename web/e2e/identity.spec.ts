// The app's name comes from src/app.ts everywhere: page, manifest, settings.
import { test, expect } from "@playwright/test";
import { ANDROID_APP_NAME, APP_NAME, APP_TAGLINE, APP_TITLE, SITE_URL } from "../src/app.ts";
import { open } from "./helpers.ts";

test("name, tagline and logo in the page and the manifest", async ({ page }) => {
  await open(page);
  await expect(page).toHaveTitle(APP_TITLE);
  const logo = page.getByRole("link", { name: `${APP_NAME}, accueil` });
  await expect(logo).toHaveAttribute("title", `${APP_NAME} · ${APP_TAGLINE}`);
  expect(await logo.locator("img").evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth))).toBeGreaterThan(0);
  const manifest = await (await page.request.get("manifest.webmanifest")).json();
  expect(manifest).toMatchObject({ id: "./", name: APP_NAME, short_name: APP_NAME, description: APP_TAGLINE });
  expect(await page.content()).not.toContain("%APP_");
});

test("search engines get one address, a sitemap and a page of text", async ({ page }) => {
  await open(page);
  await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", SITE_URL);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(APP_TITLE);
  const text = async (name: string) => (await page.request.get(name)).text();
  expect(await text("robots.txt")).toContain(`Sitemap: ${SITE_URL}sitemap.xml`);
  const addresses = [...(await text("sitemap.xml")).matchAll(/<loc>(.*?)<\/loc>/g)].map(([, address]) => address);
  expect(addresses).toEqual([SITE_URL, `${SITE_URL}a-propos`]);
  await page.goto("./#o");
  await page.getByRole("link", { name: "Présentation du site" }).click();
  await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", `${SITE_URL}a-propos`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Les horaires des bus TEC");
  expect(await page.content()).not.toMatch(/%(APP|SITE)_/);
  await page.getByRole("link", { name: "Voir la carte et les horaires" }).click();
  await expect(page).toHaveTitle(APP_TITLE);
});

test("the settings name the Android app as it is published", async ({ page }) => {
  await open(page, "#o");
  const card = page.locator(".app-card");
  await expect(card).toContainText("Installez l’application Android");
  if (ANDROID_APP_NAME !== APP_NAME) await expect(card).toContainText(`l’ancien nom, ${ANDROID_APP_NAME}.`);
  await expect(page.locator("#view")).toContainText(APP_TAGLINE);
});
