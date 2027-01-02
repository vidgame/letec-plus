// The pages of the lines for search engines (/lignes/stib/71), written by tools/line_pages.ts.
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { test, expect } from "@playwright/test";
import { SITE_URL } from "../src/app.ts";
import { answerOutside, NOW } from "./helpers.ts";

const TYPES: Record<string, string> = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
let server: Server, folder: string, root: string;

test.beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "halte-lines-"));
  const app = join(folder, "app"), site = join(folder, "site");
  cpSync("dist-e2e", app, { recursive: true });
  copyFileSync(join(app, "data/version-networks.json"), join(app, "data/version.json"));
  cpSync("dist-e2e-site", site, { recursive: true });
  // Twice, as when a build is put together again: the sitemap must not grow.
  for (let i = 0; i < 2; i++) execFileSync(process.execPath, ["--experimental-strip-types", "tools/assemble_site.mjs", app, site]);
  server = createServer((request, response) => {
    const path = new URL(request.url!, "http://localhost").pathname;
    const file = [path, `${path}.html`, `${path}/index.html`].map(name => join(site, name)).find(name => existsSync(name) && statSync(name).isFile());
    response.writeHead(file ? 200 : 404, { "Content-Type": TYPES[extname(file ?? "")] ?? "application/octet-stream" });
    response.end(file ? readFileSync(file) : "");
  });
  await new Promise<void>(ready => server.listen(0, ready));
  root = `http://localhost:${(server.address() as AddressInfo).port}/`;
});
test.afterAll(() => { server.closeAllConnections(); server.close(); rmSync(folder, { recursive: true, force: true }); });
test.beforeEach(async ({ page }) => { await answerOutside(page); await page.clock.setFixedTime(NOW); });

test("the page of a line: its stops, its first and last departures, and the app on that line", async ({ page }) => {
  const broken: string[] = [];
  page.on("console", message => { if (message.type() === "error") broken.push(message.text()); });
  await page.goto(`${root}lignes/stib/71`);
  await expect(page).toHaveTitle(/Bus 71 STIB/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Bus 71");
  await expect(page.locator(".stops li")).toHaveCount(2);
  await expect(page.locator("tbody tr").first()).toContainText("05:00");
  await expect(page.locator("tbody tr").first()).toContainText("toutes les 15 min");
  await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", `${SITE_URL}lignes/stib/71`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations.map(v => v.id)).toEqual([]);
  expect(broken).toEqual([]);
  await page.getByRole("link", { name: "Voir les départs en direct" }).click();
  await expect(page.locator("#view h2 .badge")).toContainText("71");
});

test("in the three languages, listed for search engines; the short address still opens the app", async ({ page }) => {
  const map = await (await page.request.get(`${root}sitemap.xml`)).text();
  for (const [lang, path] of [["fr", "lignes"], ["en", "en/lines"], ["nl", "nl/lijnen"]]) {
    for (const address of [`${path}/stib/`, `${path}/stib/71`]) expect(map.split(`<loc>${SITE_URL}${address}</loc>`)).toHaveLength(2);
    await page.goto(`${root}${path}/stib/`);
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await page.locator(".lines-list a").first().click();
    await expect(page).toHaveURL(`${root}${path}/stib/71`);
    await expect(page.locator("link[rel=alternate]")).toHaveCount(4);
  }
  await page.goto(`${root}stib/71`);
  await expect(page).toHaveURL(new RegExp(`^${root}(app/#stib/71|stib/71)$`));
  await expect(page.locator("#view h2 .badge")).toContainText("71");
});
