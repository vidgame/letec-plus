// The presentation page, at the root of the address where the app used to be: it leads to the app, passes the app's old
// links on, and takes over from the service worker the app left behind.
import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "@playwright/test";
import { APP_NAME, APP_URL, PRIVACY_URL, SITE_URL } from "../src/app.ts";

test.use({ baseURL: "http://localhost:4191/" });
test.beforeEach(({ page }) => page.route("**/app/**", route => route.fulfill({ contentType: "text/html", body: "<h1>app</h1>" })));

test("presents the app to people and to search engines", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("bus TEC");
  await expect(page).toHaveTitle(new RegExp(APP_NAME));
  await expect(page.getByRole("link", { name: APP_NAME, exact: true }).locator("svg")).toHaveAttribute("data-name", APP_NAME.toLowerCase());
  await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", SITE_URL);
  expect(await page.content()).not.toMatch(/%[A-Z_]+%/);
  const text = async (name: string) => (await page.request.get(name)).text();
  expect(await text("/robots.txt")).toContain(`Sitemap: ${SITE_URL}sitemap.xml`);
  expect([...(await text("/sitemap.xml")).matchAll(/<loc>(.*?)<\/loc>/g)].map(([, address]) => address)).toEqual([SITE_URL, APP_URL, PRIVACY_URL, `${SITE_URL}en/privacy/`]);
  await page.getByRole("link", { name: "Voir les bus en direct" }).click();
  await expect(page).toHaveURL(/\/app\/$/);
});

test("the privacy page opens from the presentation, in French and in English", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Confidentialité de l’app" }).click();
  await expect(page).toHaveURL(new URL(PRIVACY_URL).pathname);
  await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", PRIVACY_URL);
  const sections = () => page.locator("main").evaluate(main => [...main.querySelectorAll("h2, h3, li")].map(e => e.tagName).join());
  const french = await sections();
  await page.getByRole("link", { name: "Read this page in English" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  expect(await sections()).toBe(french);
  await page.getByRole("link", { name: "Lire cette page en français" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Confidentialité");
});

for (const path of ["/confidentialite/", "/en/privacy/"]) for (const colorScheme of ["light", "dark"] as const) test(`accessibility of ${path}, ${colorScheme}`, async ({ page }) => {
  await page.emulateMedia({ colorScheme });
  await page.goto(path);
  expect(await page.content()).not.toMatch(/%[A-Z_]+%/);
  expect((await new AxeBuilder({ page }).analyze()).violations.map(v => `${v.id}: ${v.help}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test("old links of the app go on to it, the page's own link does not", async ({ page }) => {
  await page.goto("/#contenu");
  await expect(page.locator("main")).toBeVisible();
  await page.goto("about:blank");
  await page.goto("/#p/25~N501paa");
  await expect(page).toHaveURL(/\/app\/#p\/25~N501paa$/);
});

for (const colorScheme of ["light", "dark"] as const) test(`accessibility, ${colorScheme}`, async ({ page }) => {
  await page.emulateMedia({ colorScheme });
  await page.goto("/");
  for (const question of await page.locator("summary").all()) await question.click();
  expect((await new AxeBuilder({ page }).analyze()).violations.map(v => `${v.id}: ${v.help}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

const paused = () => (document.getElementById("carte") as unknown as SVGSVGElement).animationsPaused();
test("the buses of the opening map stop on demand", async ({ page }) => {
  await page.goto("/");
  expect(await page.evaluate(paused)).toBe(false);
  await page.getByRole("button", { name: "Arrêter les bus" }).click();
  expect(await page.evaluate(paused)).toBe(true);
  await page.getByRole("button", { name: "Faire rouler les bus" }).click();
  expect(await page.evaluate(paused)).toBe(false);
  // Out of sight, they rest.
  await page.locator("footer").scrollIntoViewIfNeeded();
  await expect.poll(() => page.evaluate(paused)).toBe(true);
});

test("the buses stand still when the system asks for less motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Faire rouler les bus" })).toBeVisible();
  expect(await page.evaluate(paused)).toBe(true);
});

test("the bus of the line keeps its place on the screen, without lagging behind the scroll", async ({ page }) => {
  await page.goto("/");
  const after = (y: number) => page.evaluate(to => { scrollTo(0, to); return document.querySelector(".rider")!.getBoundingClientRect().top; }, y);
  const place = page.viewportSize()!.height * 0.42;
  for (const y of [1200, 1500, 1350]) expect(await after(y)).toBeCloseTo(place, 0);
});

test("the board without the network: the timetable stays", async ({ page }) => {
  await page.goto("/");
  const board = page.locator("#board");
  await expect(board.getByText("6 min")).toBeVisible();
  await page.getByRole("switch", { name: "Réseau" }).click();
  await expect(page.getByRole("switch", { name: "Réseau" })).not.toBeChecked();
  await expect(board.getByText("6 min")).toBeHidden();
  await expect(board.getByText("19:58")).toBeVisible();
  await expect(page.locator("#status")).toContainText("Hors ligne");
});

test("every picture of the page loads", async ({ page }) => {
  await page.goto("/");
  for (const picture of await page.locator("main img").all()) {
    await picture.evaluate((img: HTMLImageElement) => { img.loading = "eager"; });
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  }
  expect((await page.request.get((await page.locator("#carte image").getAttribute("href"))!)).headers()["content-type"]).toBe("image/webp");
});

test.describe("the worker left by the app", () => {
  test.use({ serviceWorkers: "allow" });
  test("hands its timetables over to /app/ and removes itself", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(async () => {
      const shell = await caches.open("letec-shell-v1"), data = await caches.open("letec-data-v2");
      await shell.put("/", new Response("old")); await shell.put("/app/", new Response("new"));
      await data.put("/data/aaaaaaaaaaaa/r/1.json", new Response("kept"));
      await navigator.serviceWorker.register("/sw.js");
    });
    await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
    const paths = (name: string) => page.evaluate(async n => (await (await caches.open(n)).keys()).map(k => new URL(k.url).pathname), name);
    expect(await paths("letec-shell-v1")).toEqual(["/app/"]);
    expect(await paths("letec-data-v2")).toEqual(["/app/data/aaaaaaaaaaaa/r/1.json"]);
  });
});
