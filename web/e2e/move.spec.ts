// The change of address: the previous one (MOVED_FROM) leads to the new one (SITE_URL) with the favourites, and goes on
// working by itself while the new one does not answer. Both real addresses are answered here by the two local servers.
import { test, expect, type Page } from "@playwright/test";
import { APP_URL, MOVED_FROM, SITE_URL } from "../src/app.ts";
import { answerOutside, NOW } from "./helpers.ts";

const OLD_APP = `${MOVED_FROM}/app/`;
const STOP = "CHARLEROI Gare du Sud";

async function addresses(page: Page, newAnswers = () => true) {
  await page.clock.setFixedTime(NOW);
  await answerOutside(page);
  for (const origin of [MOVED_FROM, new URL(SITE_URL).origin]) await page.route(`${origin}/**`, async route => {
    const url = new URL(route.request().url());
    if (origin !== MOVED_FROM && !newAnswers()) return route.abort("namenotresolved");
    const local = url.pathname.startsWith("/app/") ? `http://localhost:4190${url.pathname.slice(4)}` : `http://localhost:4191${url.pathname}`;
    const response = await route.fetch({ url: local + url.search });
    // As site/public/_headers says.
    const headers = { ...response.headers(), ...(url.pathname === "/app/data/version.json" ? { "access-control-allow-origin": "*" } : {}) };
    return route.fulfill({ response, headers });
  });
}
// Requests still on their way when a test ends would fail the next one.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));
const keys = (page: Page, key: string) => page.evaluate(k => localStorage.getItem(k), key);

/** Adds a favourite stop at the old address, before the new one exists. */
async function favouriteAtOldAddress(page: Page) {
  await page.goto(`${OLD_APP}#p/0`);
  await page.getByRole("button", { name: "Ajouter aux favoris" }).click();
  await expect(page.getByRole("button", { name: "Retirer des favoris" })).toBeVisible();
  expect(new URL(page.url()).origin).toBe(MOVED_FROM);
}

test("favourites and settings follow, the view asked for opens, and what is removed later stays removed", async ({ page }) => {
  let ready = false;
  await addresses(page, () => ready);
  await favouriteAtOldAddress(page);
  await page.evaluate(() => localStorage.setItem("letec.detailedMap", "1"));

  ready = true;
  await page.goto("about:blank");
  await page.goto(`${OLD_APP}#f`);
  await expect(page).toHaveURL(`${APP_URL}#f`);
  await expect(page.locator("#view")).toContainText(STOP);
  await expect(page.locator("#toast")).toContainText("vos favoris ont suivi");
  expect(await keys(page, "letec.detailedMap")).toBe("1");

  await page.evaluate(() => localStorage.setItem("letec.favs", "[]"));
  await page.goto("about:blank");
  await page.goto(`${OLD_APP}#f`);
  await expect(page).toHaveURL(`${APP_URL}#f`);
  await expect(page.locator("#view")).toContainText("Ouvrez un arrêt et touchez son étoile");
  expect(await keys(page, "letec.favs")).toBe("[]");
});

test("the installed app is asked to be installed again from the new address", async ({ page }) => {
  await addresses(page);
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: location.origin.includes("interligne") }));
  await page.goto(OLD_APP);
  await expect(page).toHaveURL(APP_URL);
  await expect(page.locator("#update")).toContainText("a une nouvelle adresse");
  await page.locator("#update").getByRole("button", { name: "Installer" }).click();
  await expect(page.getByRole("button", { name: "Installer ce site" })).toBeVisible();
  await expect(page.locator("#update")).toBeHidden();
});

test("a journey being followed is not interrupted", async ({ page }) => {
  await addresses(page);
  await page.route(`${MOVED_FROM}/seed`, route => route.fulfill({ contentType: "text/html", body: "" }));
  await page.goto(`${MOVED_FROM}/seed`);
  await page.evaluate(() => localStorage.setItem("letec.follow", JSON.stringify({ saved: { legs: [], arrive: 23 * 60 }, date: "2026-12-14", step: 0 })));
  await page.goto(OLD_APP);
  await expect(page.locator("#q")).toBeVisible();
  await page.waitForTimeout(1000);
  expect(page.url()).toBe(OLD_APP);
});

test("a cut or hostile link opens the app without harm", async ({ page }) => {
  await addresses(page);
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  const parcel = { hash: "#f", data: { "letec.favs": '[{"stopId":"x","name":"<img src=x onerror=alert(1)>"},7]', "letec.follow": "{}", "other": "1" } };
  for (const hash of ["#reprise/%7B%22ha", "#reprise/%", "#reprise/null", `#reprise/${encodeURIComponent(JSON.stringify(parcel))}`]) {
    await page.goto("about:blank");
    await page.goto(APP_URL + hash);
    await expect(page).toHaveURL(url => !url.hash.startsWith("#reprise"));
  }
  await expect(page.locator("#view h2")).toContainText("Favoris");
  await expect(page.locator("#view img[src=x]")).toHaveCount(0);
  expect(await page.evaluate(() => [localStorage.getItem("letec.follow"), localStorage.getItem("other")])).toEqual([null, null]);
  expect(errors).toEqual([]);
});

test("the old presentation page leads to the new one, through the app when favourites wait there", async ({ page }) => {
  let ready = false;
  await addresses(page, () => ready);
  await page.goto(`${MOVED_FROM}/`);
  await page.waitForTimeout(500);
  expect(page.url()).toBe(`${MOVED_FROM}/`);
  await favouriteAtOldAddress(page);
  ready = true;
  await page.goto(`${MOVED_FROM}/`);
  await expect(page).toHaveURL(APP_URL);
  await expect.poll(() => keys(page, "letec.favs")).toContain("stopId");
  await page.goto(`${MOVED_FROM}/`);
  await expect(page).toHaveURL(SITE_URL);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("bus TEC");
});
