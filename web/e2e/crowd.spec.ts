// Who is drawn from afar is worked out by a worker, for the map to stay fluid with thousands of vehicles.
import { test, expect } from "@playwright/test";
import { answerOutside, dot, NOW, tablesOf, TODAY } from "./helpers.ts";
import { lijnMap } from "../../server/networks/tables.mjs";

const T = NOW.getTime() / 1000, HOME = [3.716, 51.045];
const state = { t: T, tables: lijnMap({ t: T, u: [["2001_585", TODAY, 0, [[1, "101", -160, 0], [2, "102", 440, 0]]]] }, [["2001_585", TODAY, HOME[1], HOME[0], 5]]) };

for (const worker of [true, false]) test(`vehicles drawn from close by and from afar, ${worker ? "and not sorted again when the map moves" : "without the worker"}`, async ({ page }) => {
  test.setTimeout(60_000);
  await page.clock.setFixedTime(NOW);
  await answerOutside(page);
  await page.route("**/data/version.json*", route => route.continue({ url: route.request().url().replace(/version\.json.*/, "version-networks.json") }));
  await page.route("**/v2/delijn/vehicle-position*", route => route.fulfill({ body: tablesOf([state], new URL(route.request().url()).searchParams.get("since")) }));
  await page.route("**/v2/delijn/alert", route => route.fulfill({ body: tablesOf([{ t: T, tables: { a: [] } }]) }));
  let refused = 0;
  if (!worker) await page.route("**/crowd.worker*", route => { refused++; return route.abort(); });
  await page.addInitScript(home => {
    const w = window as unknown as { resized?: boolean; sorted: number }, post = Worker.prototype.postMessage;
    w.sorted = 0;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: []) { if ((message as { before?: unknown })?.before) w.sorted++; return post.call(this, message, ...rest); };
    window.addEventListener("resize", () => { w.resized = true; });
    localStorage.setItem("letec.networks", '["delijn"]');
    localStorage.setItem("letec.view", JSON.stringify({ c: home, z: 14 }));
  }, HOME);
  await page.goto("./");
  await expect(page.locator("#live")).toHaveText("1 véhicule en direct");
  await expect.poll(() => dot(page), { timeout: 15_000 }).toBeDefined();
  const sorted = () => page.evaluate(() => (window as unknown as { sorted: number }).sorted);
  const before = await sorted(), box = (await page.locator("#map").boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 3;
  expect(before).toBeGreaterThan(0);
  // Three moves there and back.
  const moves = await page.evaluate(() => performance.now());
  for (let i = 0; i < 3; i++) {
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + (i % 2 ? -60 : 60), y, { steps: 4 }); await page.mouse.up();
    await page.waitForTimeout(500);
  }
  // A machine busy for so long that the choice is due again says nothing.
  if (worker && await page.evaluate(() => performance.now()) - moves < 5000) expect(await sorted() - before).toBeLessThanOrEqual(1);
  // From afar: drawn by the layer of the zoom it was given.
  for (let i = 0; i < 3; i++) { await page.locator(".maplibregl-ctrl-zoom-out").click(); await page.waitForTimeout(500); }
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("letec.view")!).z), { timeout: 10_000 }).toBeLessThan(12.5);
  await expect.poll(() => dot(page), { timeout: 15_000 }).toBeDefined();
  if (!worker) expect(refused).toBeGreaterThan(0);
});
