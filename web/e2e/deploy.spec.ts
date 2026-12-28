// The app opened while a new version is being put online: one of its files answers "404" for a moment, and the browser
// keeps that answer. A server of its own, since answers given by page.route() never reach the browser's cache.
import { createServer, type Server } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import type { AddressInfo } from "node:net";
import { test, expect } from "@playwright/test";

const TYPES: Record<string, string> = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml" };
// Nothing leaves the machine.
test.use({ launchOptions: { args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] } });

let server: Server, address: string, missing: RegExp, until: number;

test.beforeEach(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url!, "http://localhost").pathname;
    const file = join("dist-e2e", path === "/" ? "index.html" : path);
    const found = existsSync(file) && !(missing.test(path) && Date.now() < until);
    response.writeHead(found ? 200 : 404, {
      "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
      // The worst case: a server that has everything under assets/ kept for a year, "404" included.
      "Cache-Control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    });
    response.end(found ? readFileSync(file) : "");
  });
  await new Promise<void>(ready => server.listen(0, ready));
  address = `http://localhost:${(server.address() as AddressInfo).port}/`;
});
test.afterEach(() => { server.closeAllConnections(); server.close(); });

for (const [name, file] of [["style sheet", /\/index-[^/]+\.css$/], ["script", /\/index-[^/]+\.js$/], ["map", /\/map-[^/]+\.js$/]] as const) {
  test(`a ${name} missing for a moment: the app mends itself`, async ({ page }) => {
    missing = file; until = Date.now() + 2500;
    const asked: number[] = [];
    page.on("response", r => { if (file.test(r.url())) asked.push(r.status()); });
    await page.goto(address);
    await expect(page.locator("#top")).toHaveCSS("position", "fixed", { timeout: 15_000 });
    await expect(page.locator(".maplibregl-canvas")).toBeAttached({ timeout: 15_000 });
    expect(asked[0]).toBe(404);
  });
}
