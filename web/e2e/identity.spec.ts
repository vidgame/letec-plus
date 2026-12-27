// The app's name comes from src/app.ts everywhere: page, manifest, settings.
import { test, expect } from "@playwright/test";
import { ANDROID_APP_NAME, APP_NAME, APP_TAGLINE } from "../src/app.ts";
import { open } from "./helpers.ts";

test("name, tagline and logo in the page and the manifest", async ({ page }) => {
  await open(page);
  await expect(page).toHaveTitle(APP_NAME);
  const logo = page.getByRole("link", { name: `${APP_NAME}, accueil` });
  await expect(logo).toHaveAttribute("title", `${APP_NAME} · ${APP_TAGLINE}`);
  expect(await logo.locator("img").evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth))).toBeGreaterThan(0);
  const manifest = await (await page.request.get("manifest.webmanifest")).json();
  expect(manifest).toMatchObject({ id: "./", name: APP_NAME, short_name: APP_NAME, description: APP_TAGLINE });
  expect(await page.content()).not.toContain("%APP_");
});

test("the settings name the Android app as it is published", async ({ page }) => {
  await open(page, "#o");
  const card = page.locator(".app-card");
  await expect(card).toContainText("Installez l’application Android");
  if (ANDROID_APP_NAME !== APP_NAME) await expect(card).toContainText(`l’ancien nom, ${ANDROID_APP_NAME}.`);
  await expect(page.locator("#view")).toContainText(APP_TAGLINE);
});
