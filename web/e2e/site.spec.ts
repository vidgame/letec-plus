// The presentation page, at the root of the address where the app used to be: it leads to the app, passes the app's old
// links on, and takes over from the service worker the app left behind.
import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "@playwright/test";
import { APP_NAME, APP_URL, SITE_URL } from "../src/app.ts";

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
  expect([...(await text("/sitemap.xml")).matchAll(/<loc>(.*?)<\/loc>/g)].map(([, address]) => address)).toEqual([SITE_URL, APP_URL]);
  await page.getByRole("link", { name: "Voir les bus en direct" }).click();
  await expect(page).toHaveURL(/\/app\/$/);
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
