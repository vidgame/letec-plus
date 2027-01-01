// Seen from close by, a vehicle drives to its next position instead of jumping there.
import { test, expect, type Page } from "@playwright/test";
import { answerOutside, NOW, tablesOf, TODAY } from "./helpers.ts";
import { lijnMap } from "../../server/networks/tables.mjs";

const T = NOW.getTime() / 1000, HOME = [3.716, 51.045], EAST = [3.7185, 51.045];
const state = (t: number, [lon, lat]: number[]) => ({ t, tables: lijnMap({ t, u: [["2001_585", TODAY, 0, [[1, "101", -160, 0], [2, "102", 440, 0]]]] }, [["2001_585", TODAY, lat, lon, 5]]) });

/** The green dot of the only live vehicle: its middle, in pixels from the left, and its width; undefined when none is drawn. */
async function dot(page: Page): Promise<{ x: number; width: number } | undefined> {
  // On a busy machine, the test browser makes the whole window 1 pixel wide for a moment: the map, drawn again at that
  // size, is then empty. Looked at again when that happened since the last look, and only then.
  for (;;) {
    const found = await look(page);
    if (found || !await page.evaluate(() => { const w = window as unknown as { resized?: boolean }, was = w.resized; w.resized = false; return was; })) return found;
    await page.waitForTimeout(200);
  }
}
async function look(page: Page): Promise<{ x: number; width: number } | undefined> {
  const png = (await page.locator("#map canvas").first().screenshot()).toString("base64");
  return page.evaluate(async data => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }), context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data: p } = context.getImageData(0, 0, image.width, image.height), at: number[] = [];
    for (let i = 0; i < p.length; i += 4) if (p[i + 1] > 120 && p[i + 1] - p[i] > 70 && p[i + 1] - p[i + 2] > 50) at.push(i / 4 % image.width);
    if (!at.length) return undefined;
    const scale = innerWidth / image.width, [from, to] = at.reduce(([a, b], x) => [Math.min(a, x), Math.max(b, x)], [Infinity, 0]);
    return { x: (from + to) / 2 * scale, width: (to - from + 1) * scale };
  }, png);
}

for (const reducedMotion of ["no-preference", "reduce"] as const) test(`a vehicle that moves, seen from close by (motion: ${reducedMotion})`, async ({ page }) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion });
  await page.clock.install({ time: NOW });
  await answerOutside(page);
  await page.route("**/data/version.json*", route => route.continue({ url: route.request().url().replace(/version\.json.*/, "version-networks.json") }));
  let asked = 0;
  const states = [state(T, HOME), state(T + 20, EAST)];
  await page.route("**/v2/delijn/vehicle-position*", route => route.fulfill({ body: tablesOf(states.slice(0, ++asked), new URL(route.request().url()).searchParams.get("since")) }));
  await page.route("**/v2/delijn/alert", route => route.fulfill({ body: tablesOf([{ t: T, tables: { a: [] } }]) }));
  await page.addInitScript(home => {
    window.addEventListener("resize", () => { (window as unknown as { resized?: boolean }).resized = true; });
    localStorage.setItem("letec.networks", '["delijn"]');
    localStorage.setItem("letec.view", JSON.stringify({ c: home, z: 15 }));
  }, HOME);
  await page.goto("./");
  await expect(page.locator("#live")).toHaveText("1 véhicule en direct");
  let first: Awaited<ReturnType<typeof dot>>;
  await expect.poll(async () => first = await dot(page), { timeout: 15_000 }).toBeDefined();
  // The clock runs, but for the wait until the next position.
  await expect.poll(async () => { await page.clock.fastForward(5_000); return asked; }, { timeout: 15_000, intervals: [400] }).toBeGreaterThanOrEqual(2);
  // 116 pixels to go.
  const way = 0.0025 / 360 * 512 * 2 ** 15, seen: number[] = [];
  for (let i = 0; i < 12; i++, await page.waitForTimeout(600)) {
    const now = await dot(page);
    if (!now && reducedMotion === "reduce") continue; // it fades in where it jumped to
    expect(now?.width, "one dot, never two at once").toBeCloseTo(first!.width, -1);
    seen.push(Math.round(now!.x - first!.x));
  }
  const between = new Set(seen.filter(x => x > 2 && x < way - 2));
  if (reducedMotion === "reduce") expect(between.size, seen.join()).toBe(0);
  else expect(between.size, seen.join()).toBeGreaterThanOrEqual(3);
  expect(seen, "never back").toEqual([...seen].sort((a, b) => a - b));
  await page.clock.fastForward(20_000);
  await expect.poll(async () => Math.abs((await dot(page) ?? { x: NaN }).x - first!.x - way), { timeout: 15_000 }).toBeLessThan(3);
});
