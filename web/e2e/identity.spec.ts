// The app's name comes from src/app.ts everywhere: page, manifest, settings.
import { test, expect } from "@playwright/test";
import { ANDROID_APP_NAME, APP_NAME, APP_TAGLINE, APP_TITLE, APP_URL, PRIVACY_URL, SITE_URL } from "../src/app.ts";
import { open } from "./helpers.ts";

test("name, tagline and logo in the page and the manifest", async ({ page }) => {
  await open(page);
  await expect(page).toHaveTitle(APP_TITLE);
  const logo = page.getByRole("link", { name: `${APP_NAME}, accueil` });
  await expect(logo).toHaveAttribute("title", `${APP_NAME} · ${APP_TAGLINE}`);
  await expect(logo.locator("svg")).toBeVisible();
  // Drawn letters: a new name needs a new drawing.
  await expect(logo.locator("svg")).toHaveAttribute("data-name", APP_NAME.toLowerCase());
  const manifest = await (await page.request.get("manifest.webmanifest")).json();
  expect(manifest).toMatchObject({ id: "./", name: APP_NAME, short_name: APP_NAME, description: APP_TAGLINE });
  expect(await page.content()).not.toContain("%APP_");
});

test("search engines get one address for the app, and the settings lead to the presentation and privacy pages", async ({ page }) => {
  await open(page, "#o");
  await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", APP_URL);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(APP_TITLE);
  await expect(page.getByRole("link", { name: "Présentation du site" })).toHaveAttribute("href", SITE_URL);
  await expect(page.getByRole("link", { name: "Confidentialité" })).toHaveAttribute("href", PRIVACY_URL);
});

test("the settings name the Android app as it is published", async ({ page }) => {
  await open(page, "#o");
  const card = page.locator(".app-card");
  await expect(card).toContainText("Installez l’application Android");
  if (ANDROID_APP_NAME !== APP_NAME) await expect(card).toContainText(`l’ancien nom, ${ANDROID_APP_NAME}.`);
  await expect(page.locator("#view")).toContainText(APP_TAGLINE);
});
