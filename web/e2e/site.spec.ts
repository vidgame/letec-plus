// The presentation page, at the root of the address where the app used to be: it leads to the app, passes the app's old
// links on, and takes over from the service worker the app left behind.
import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "@playwright/test";
import { APP_NAME, APP_URL, PRIVACY_URL, SITE_URL } from "../src/app.ts";

test.use({ baseURL: "http://localhost:4191/" });
test.beforeEach(({ page }) => page.route("**/app/**", route => route.fulfill({ contentType: "text/html", body: "<h1>app</h1>" })));

test("presents the app to people and to search engines", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/TEC, STIB et De.Lijn sur une seule carte/);
  await expect(page).toHaveTitle(new RegExp(APP_NAME));
  await expect(page.getByRole("link", { name: APP_NAME, exact: true }).locator("svg")).toHaveAttribute("data-name", APP_NAME.toLowerCase());
  await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", SITE_URL);
  expect(await page.content()).not.toMatch(/%[A-Z_]+%/);
  const text = async (name: string) => (await page.request.get(name)).text();
  expect(await text("/robots.txt")).toContain(`Sitemap: ${SITE_URL}sitemap.xml`);
  expect([...(await text("/sitemap.xml")).matchAll(/<loc>(.*?)<\/loc>/g)].map(([, address]) => address)).toEqual([SITE_URL, `${SITE_URL}en/`, `${SITE_URL}nl/`, APP_URL, PRIVACY_URL, `${SITE_URL}en/privacy/`, `${SITE_URL}nl/privacy/`]);
  await page.getByRole("link", { name: "Voir la carte en direct" }).click();
  await expect(page).toHaveURL(/\/app\/\?lang=fr$/);
});

test("the privacy page opens from the presentation, in each language", async ({ page }) => {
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
  await page.getByRole("link", { name: "Lees deze pagina in het Nederlands" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "nl");
  await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", `${SITE_URL}nl/privacy/`);
  expect(await sections()).toBe(french);
  await page.getByRole("link", { name: "Lire cette page en français" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Confidentialité");
});

for (const path of ["/en/", "/nl/", "/confidentialite/", "/en/privacy/", "/nl/privacy/"]) for (const colorScheme of ["light", "dark"] as const) test(`accessibility of ${path}, ${colorScheme}`, async ({ page }) => {
  await page.emulateMedia({ colorScheme });
  await page.goto(path);
  for (const question of await page.locator("summary").all()) await question.click();
  expect(await page.content()).not.toMatch(/%[A-Z_]+%/);
  expect((await new AxeBuilder({ page }).analyze()).violations.map(v => `${v.id}: ${v.help}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

for (const { lang, network, privacy, live } of [
  { lang: "en", network: "Network", privacy: "App privacy", live: "See the live map" },
  { lang: "nl", network: "Netwerk", privacy: "Privacy van de app", live: "Bekijk de kaart live" },
]) test(`the home page in "${lang}" says the same as the French one, plus the languages of the app`, async ({ page }) => {
  const parts = (selector: string) => page.locator("body").evaluate((body, s) => [...body.querySelectorAll(s)].map(e => e.tagName).join(), selector);
  // Stops, lines and destinations keep their official names.
  const names = () => page.locator(".board-head > span, .board li b, .board li > span").evaluateAll(all => all.map(e => e.firstChild!.textContent));
  const same = "h1, h2, dt, dd, img, .stop p, .board li, footer p, footer a, .lang";
  await page.goto("/");
  const french = await parts(same), official = await names(), questions = await page.locator("summary").count();
  expect(official).toContain("Namur, gare des bus");
  await page.goto(`/${lang}/`);
  expect(await parts(same)).toBe(french);
  expect(await names()).toEqual(official);
  await expect(page.locator("summary")).toHaveCount(questions + 1);
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", `${SITE_URL}${lang}/`);
  const picture = await page.locator("meta[property='og:image']").getAttribute("content");
  expect((await page.request.get(new URL(picture!).pathname)).headers()["content-type"]).toBe("image/png");
  await page.getByRole("switch", { name: network }).click();
  await expect(page.locator("#status")).toContainText("Offline");
  await expect(page.getByRole("link", { name: privacy })).toHaveAttribute("href", `/${lang}/privacy/`);
  await page.getByRole("link", { name: live }).click();
  await expect(page).toHaveURL(new RegExp(`/app/\\?lang=${lang}$`));
});

test.describe("a browser in Dutch", () => {
  test.use({ locale: "nl-BE" });
  test("opens the Dutch pages, and remembers another choice", async ({ page, context }) => {
    await page.goto("/confidentialite/");
    await expect(page).toHaveURL(/\/nl\/privacy\/$/);
    await page.goto("/");
    await expect(page).toHaveURL(/\/nl\/$/);
    expect(await context.cookies()).toEqual([]);
    await page.getByRole("link", { name: "English" }).click();
    await expect(page).toHaveURL(/\/en\/$/);
    await page.goto("/");
    await expect(page).toHaveURL(/\/en\/$/);
    await page.getByRole("link", { name: "Nederlands" }).click();
    await expect(page.getByRole("status")).toContainText("Altijd Nederlands gebruiken");
    expect((await context.cookies()).map(c => [c.name, c.value, c.expires])).toEqual([["norlide_lang", "nl", -1]]);
  });
});

for (const locale of ["en-US", "de-DE"]) test.describe(`a browser in ${locale}`, () => {
  test.use({ locale });
  test("opens the English pages, and French on request", async ({ page, context }) => {
    await page.goto("/confidentialite/");
    await expect(page).toHaveURL(/\/en\/privacy\/$/);
    await page.goto("/");
    await expect(page).toHaveURL(/\/en\/$/);
    expect(await context.cookies()).toEqual([]);
    await page.getByRole("link", { name: "Français" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("sur une seule carte");
    // For the session only, unless the visitor asks for more.
    expect((await context.cookies()).map(c => [c.name, c.value, c.expires])).toEqual([["norlide_lang", "fr", -1]]);
    await page.goto("/confidentialite/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Confidentialité");
  });
  test("still follows the old links to the app", async ({ page }) => {
    await page.goto("/#p/25~N501paa");
    await expect(page).toHaveURL(/\/app\/#p\/25~N501paa$/);
  });
});

test("the header fits the smallest phones", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  for (const path of ["/", "/en/", "/nl/"]) {
    await page.goto(path);
    const box = (await page.locator(".open-small").boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(box.height).toBeLessThan(50);
  }
});

test("without cookies, French can still be chosen", async ({ page }) => {
  await page.goto("/#fr");
  await expect(page.locator("main")).toBeVisible();
  await expect(page).toHaveURL(/\/#fr$/);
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

for (const { path, names } of [
  { path: "/", names: ["TEC Wallonie", "STIB Bruxelles", "De Lijn Flandre"] },
  { path: "/en/", names: ["TEC Wallonia", "STIB Brussels", "De Lijn Flanders"] },
  { path: "/nl/", names: ["TEC Wallonië", "MIVB Brussel", "De Lijn Vlaanderen"] },
]) test(`the three networks are named on ${path}, with pictures of the app in its language`, async ({ page }) => {
  await page.goto(path);
  const networks = page.locator(".networks li");
  await expect(networks).toHaveCount(3);
  for (const [i, name] of names.entries()) await expect(networks.nth(i)).toContainText(name);
  const lang = await page.locator("html").getAttribute("lang");
  const pictures = await page.locator("main img, .country img, .country source").evaluateAll(all => all.map(e => e.getAttribute("src") ?? e.getAttribute("srcset")!));
  // The line of a journey alone on the map has no words.
  for (const picture of pictures.filter(p => p !== "/img/trace.webp")) expect(picture).toMatch(new RegExp(`-${lang}\\.webp$`));
  await expect.poll(() => page.locator(".country img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
});

test("the bus of the line keeps its place on the screen, without lagging behind the scroll", async ({ page }) => {
  await page.goto("/");
  const after = (y: number) => page.evaluate(to => { scrollTo(0, to); return document.querySelector(".rider")!.getBoundingClientRect().top; }, y);
  const place = page.viewportSize()!.height * 0.42;
  const start = await page.locator(".line").evaluate(line => Math.round(line.getBoundingClientRect().top));
  for (const y of [start, start + 300, start + 150]) expect(await after(y)).toBeCloseTo(place, 0);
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

test("search engines read the three networks and the country, in each language", async ({ page }) => {
  for (const [path, country, brussels] of [["", "Belgique", "STIB"], ["en/", "Belgium", "STIB"], ["nl/", "België", "MIVB"]]) {
    await page.goto(`./${path}`);
    const title = await page.title(), description = (await page.locator("meta[name=description]").getAttribute("content"))!;
    for (const text of [title, description]) for (const word of ["TEC", brussels, "De Lijn", country]) expect(text).toContain(word);
    // Longer ones are cut in the results.
    expect(title.length).toBeLessThanOrEqual(62);
    expect(description.length).toBeLessThanOrEqual(160);
    const data = JSON.parse((await page.locator("script[type='application/ld+json']").textContent())!);
    expect(data["@graph"].map((thing: { "@type": string }) => thing["@type"])).toEqual(["WebSite", "WebApplication"]);
  }
});
