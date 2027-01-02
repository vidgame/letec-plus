// Short addresses of the lines (/tec/52): the two builds put together as on halte.norlide.com, served as Cloudflare does.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "@playwright/test";
import { SITE_URL } from "../src/app.ts";
import { answerOutside, NOW, open } from "./helpers.ts";

const TYPES: Record<string, string> = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };
let server: Server, site: string, root: string;

test.beforeAll(async () => {
  site = mkdtempSync(join(tmpdir(), "halte-"));
  cpSync("dist-e2e-site", site, { recursive: true });
  execFileSync(process.execPath, ["--experimental-strip-types", "tools/assemble_site.mjs", "dist-e2e", site]);
  server = createServer((request, response) => {
    const path = new URL(request.url!, "http://localhost").pathname;
    const isFile = (name: string) => existsSync(name) && statSync(name).isFile();
    let file = [path, `${path}.html`, `${path}/index.html`].map(name => join(site, name)).find(isFile), status = 200;
    if (!file) { file = join(site, path.startsWith("/tec/") ? "tec/404.html" : "404.html"); status = 404; }
    response.writeHead(status, { "Content-Type": TYPES[extname(file ?? "")] ?? "application/octet-stream", "Cache-Control": "no-cache" });
    response.end(file ? readFileSync(file) : "");
  });
  await new Promise<void>(ready => server.listen(0, ready));
  root = `http://localhost:${(server.address() as AddressInfo).port}/`;
});
test.afterAll(() => { server.closeAllConnections(); server.close(); rmSync(site, { recursive: true, force: true }); });
test.beforeEach(({ page }) => answerOutside(page));
const line52 = async (page: Page) => {
  await expect(page.locator("#view h2")).toContainText("Fiche horaire");
  await expect(page.locator("#view h2 .badge")).toContainText("52");
  await expect(page).toHaveURL(`${root}tec/52`);
};

test("an address that does not exist says so, and leads back to the site", async ({ page }) => {
  for (const path of ["nothing-here", "en/nothing-here", "app/nothing-here"]) {
    expect((await page.goto(`${root}${path}`))!.status()).toBe(404);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page introuvable");
  }
  expect(await page.content()).not.toMatch(/%[A-Z_]+%/);
  // Its style comes from the root, however deep the address.
  await expect(page.locator(".hero")).toHaveCSS("color", "rgb(255, 255, 255)");
  expect((await new AxeBuilder({ page }).analyze()).violations.map(v => `${v.id}: ${v.help}`)).toEqual([]);
  await page.getByRole("link", { name: "Aller à l’accueil" }).click();
  await expect(page).toHaveURL(root);
});

test.describe("with the fixed clock", () => {
test.beforeEach(({ page }) => page.clock.setFixedTime(NOW));


test("a short address opens its line and stays in the address bar", async ({ page }) => {
  await page.goto(`${root}tec/52`);
  await line52(page);
  await page.reload();
  await line52(page);
  // The files named by relative addresses are still the app's.
  expect(await page.evaluate(() => document.querySelector<HTMLLinkElement>("link[rel=manifest]")!.href)).toBe(`${root}app/manifest.webmanifest`);
});

test("from a line to a stop, then back and forward", async ({ page }) => {
  await page.goto(`${root}app/#l/2`);
  await line52(page);
  await page.locator(".timeline a.name").first().click();
  await expect(page.locator("#view .title")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`^${root}app/#p/`));
  await page.goBack();
  await line52(page);
  await page.goForward();
  await expect(page.locator("#view .title")).toBeVisible();
  await page.goBack();
  await line52(page);
  // Home and the line's other pages leave the short address too.
  await page.locator(".towards a.grow").click();
  await expect(page.locator("#view h2")).toContainText("Sens de circulation");
  await expect(page).toHaveURL(new RegExp(`^${root}app/#l/`));
  await page.goBack();
  await line52(page);
  await page.locator("#view a.close").click();
  await expect(page.locator("body")).toHaveClass(/home/);
  await expect(page).toHaveURL(`${root}app/#`);
});

test("a link opened in a new tab from a line", async ({ page }) => {
  await page.goto(`${root}tec/52#o`);
  await expect(page).toHaveURL(`${root}app/#o`);
  await expect(page.locator("#view h2")).toContainText("Réglages");
});

test("a line that is gone says so", async ({ page }) => {
  expect((await page.goto(`${root}tec/liege/999`))!.status()).toBe(404);
  await expect(page.locator("#toast")).toContainText("Cette ligne ne figure plus");
  await expect(page).toHaveURL(`${root}app/#`);
});

test("the page of a line names it for link previews", async ({ page }) => {
  const html = await (await page.request.get(`${root}tec/52`)).text();
  expect(html).toMatch(/<meta property="og:title" content="TEC 52">/);
  expect(html).toContain(`<link rel="canonical" href="${SITE_URL}tec/52">`);
});

test("sharing a line copies its short address", async ({ page, context, isMobile }) => {
  test.skip(isMobile, "the phone's share menu");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(`${root}tec/52`);
  await line52(page);
  await page.getByRole("button", { name: "Partager cette ligne" }).click();
  await expect(page.locator("#toast")).toContainText("Lien de la ligne copié");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${root}tec/52`);
});

test("without short addresses on this host, the line keeps a readable one", async ({ page }) => {
  await open(page, "#l/2");
  await expect(page).toHaveURL(/\/#tec\/52$/);
  await page.reload();
  await expect(page.locator("#view h2 .badge")).toContainText("52");
});
});

test.describe("without network", () => {
  test.use({ serviceWorkers: "allow" });
  // On the real clock: the fake one replaces `performance` too (offline.spec.ts).
  test("a short address opened once opens again offline", async ({ page, context }) => {
    await page.goto(`${root}tec/52`);
    await line52(page);
    await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).filter(r => r.active).map(r => new URL(r.scope).pathname).sort())).toEqual(["/app/", "/tec/"]);
    await expect.poll(() => page.evaluate(async () => {
      const kept = async (name: string) => (await (await caches.open(name)).keys()).map(k => new URL(k.url).pathname);
      const shell = await kept("letec-shell-v1"), data = await kept("letec-data-v2");
      return shell.some(p => /^\/app\/assets\/index-.*\.js$/.test(p)) && data.includes("/app/data/version.json") && data.some(p => p.startsWith("/app/data/tec/routes-"));
    }), { timeout: 10_000 }).toBe(true);
    await context.setOffline(true);
    server.closeAllConnections();
    await page.reload();
    await line52(page);
    await page.goto(`${root}tec/52#o`);
    await expect(page.locator("#view h2")).toContainText("Réglages");
  });
});
