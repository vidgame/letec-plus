// The app in English and in Dutch: no French left on any view, and the names of stops, lines and destinations untouched.
import { test, expect, type Page } from "@playwright/test";
import { APP_TAGLINES, APP_TITLES, SITE_URL } from "../src/app.ts";
import { WORDS } from "../src/words.ts";
import { answerOutside, NOW, open } from "./helpers.ts";

/** French words of the interface; the fixture's own names (stops, lines, alerts) are checked apart. */
const FRENCH = /\b(arrêts?|lignes?|horaires?|départs?|arrivée|itinéraires?|trajets?|favoris|réglages|aucune?|chargement|retour|fermer|vers|véhicules?|jours?|heures?|avec|votre|vos|dans|pour|cette|les|des|sur|à pied|prévu|correspondances?|bêta)\b/i;
/** Everything shown or read aloud, without the stops and destinations of departures (a platform there is named "Métro"). */
const words = (page: Page) => page.evaluate(() => {
  const out: string[] = [document.title];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) if (!walk.currentNode.parentElement!.closest("script, noscript, style, #languages, .dep .grow")) out.push(walk.currentNode.nodeValue!.trim());
  for (const e of document.querySelectorAll("[aria-label], [title], [placeholder], [alt]")) for (const a of ["aria-label", "title", "placeholder", "alt"]) out.push(e.getAttribute(a) ?? "");
  return [...new Set(out.filter(Boolean))];
});
const check = async (page: Page, where: string) =>
  expect((await words(page)).filter(text => FRENCH.test(text) || Object.hasOwn(WORDS, text) && !(WORDS as Record<string, string[]>)[text].includes(text)), where).toEqual([]);

for (const [lang, locale, say] of [
  ["en", "en-GB", { settings: "Settings", journey: "Journey" }],
  ["nl", "nl-BE", { settings: "Instellingen", journey: "Route" }],
] as const) test.describe(`a browser in ${locale}`, () => {
  test.use({ locale });

  test("every view is translated", async ({ page }) => {
    await open(page);
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await expect(page.locator("html")).not.toHaveAttribute("data-untranslated");
    await expect(page).toHaveTitle(APP_TITLES[lang]);
    await expect(page.locator(".logo")).toHaveAttribute("title", new RegExp(APP_TAGLINES[lang]));
    await check(page, "home");
    for (const view of ["#o", "#a", "#f", "#ln", "#i", "#j", "#s", "#p/0", "#l/0", "#l/0/a", "#l/0/d", "#m/50.41080/4.44460"]) {
      await open(page, view);
      await expect(page.locator("#view h2").first()).toBeVisible();
      // What each view loads after its frame.
      await page.waitForTimeout(500);
      await check(page, view);
    }
    await page.locator("#q").focus();
    await expect(page.locator("#results .shortcut").first()).toBeVisible();
    await check(page, "search");
  });

  test("the manifest is translated, for the same app", async ({ page }) => {
    await open(page);
    const href = await page.locator("link[rel=manifest]").getAttribute("href");
    expect(href).toContain(`manifest.${lang}.webmanifest`);
    const manifest = await (await page.request.get(href!)).json(), french = await (await page.request.get("manifest.webmanifest")).json();
    expect(manifest).toMatchObject({ id: french.id, name: french.name, start_url: french.start_url, lang, description: APP_TAGLINES[lang] });
    expect(manifest.shortcuts).toHaveLength(french.shortcuts.length);
    expect(manifest.shortcuts[0].name).toBe(say.journey);
    expect(JSON.stringify(manifest)).not.toMatch(/%[A-Z_]+%/);
  });

  test("stops and lines keep their official names", async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await answerOutside(page);
    const names = async (language: string) => {
      const found: string[][] = [];
      for (const view of ["#ln", "#l/0", "#l/1", "#l/2"]) {
        await page.goto(`./?lang=${language}${view}`);
        await expect(page.locator("html")).toHaveAttribute("lang", language);
        await expect(page.locator(view === "#ln" ? "#llist .row" : ".timeline .name").first()).toBeVisible();
        found.push(await page.locator(view === "#ln" ? "#llist .row small" : ".timeline .name").allInnerTexts());
      }
      return found;
    };
    const french = await names("fr");
    expect(french.flat().length).toBeGreaterThan(5);
    expect(await names(lang)).toEqual(french);
  });

  test("the language chosen in the settings stays, on the same view", async ({ page }) => {
    await open(page, "#o");
    await expect(page.locator("#view h2")).toHaveText(say.settings);
    await expect(page.locator(`#languages [data-lang=${lang}]`)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(`a[href='${SITE_URL}${lang}/privacy/']`)).toBeVisible();
    await page.getByRole("button", { name: "Français" }).click();
    await expect(page.locator("#view h2")).toHaveText("Réglages");
    await expect(page).toHaveURL(/\/#o$/);
    await page.goto("./");
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    // A presentation page in another language opens the app in its own.
    await page.goto(`./?lang=${lang}#o`);
    await expect(page.locator("#view h2")).toHaveText(say.settings);
    await expect(page).toHaveURL(/\/#o$/);
  });

  test("a journey typed in the search box, in the visitor's words", async ({ page }) => {
    await open(page);
    await page.locator("#q").fill(lang === "en" ? "from Gosselies to Charleroi" : "van Gosselies naar Charleroi");
    await expect(page.locator("#results .journey-row")).toContainText("→");
    await page.locator("#results .journey-row").click();
    await expect(page.locator(".journey").first()).toBeVisible();
    await page.locator(".journey summary").first().click();
    await check(page, "journey");
  });
});

test("a language the app does not have opens in English", async ({ browser }) => {
  const page = await (await browser.newContext({ locale: "de-DE", serviceWorkers: "block", baseURL: "http://localhost:4190/" })).newPage();
  await open(page);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.close();
});
