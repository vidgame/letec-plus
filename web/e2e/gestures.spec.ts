// The map under the fingers: it stops where they leave it, or soon after.
import { test, expect, type CDPSession, type Page } from "@playwright/test";
import { open } from "./helpers.ts";

test.skip(({ isMobile }) => !isMobile, "touch screens");

type Point = { x: number; y: number };
const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", points: Point[]) =>
  cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((p, id) => ({ ...p, id })) });
/** Where the map is: written at the end of each of its movements. */
const view = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("letec.view")!) as { c: [number, number]; z: number });
/** The view once it no longer changes. */
async function settled(page: Page) {
  await page.waitForTimeout(1500);
  return view(page);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { if (!localStorage.getItem("letec.view")) localStorage.setItem("letec.view", JSON.stringify({ c: [4.44, 50.41], z: 12 })); });
  await open(page);
  await expect(page.locator(".maplibregl-ctrl-geolocate")).toHaveAttribute("aria-label", /position/i);
});

test("a quick pinch zooms by what the fingers did, and neither turns the map nor sends it away", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  const at = (gap: number, turn = 0): Point[] => [{ x: 200 - gap, y: 420 - turn }, { x: 200 + gap, y: 420 + turn }];
  await touch(cdp, "touchStart", at(40));
  // Not awaited one by one: released at full speed, one finger just before the other, which slides on a little.
  const moves: Promise<unknown>[] = [];
  for (let gap = 50; gap <= 120; gap += 10) { moves.push(touch(cdp, "touchMove", at(gap, gap / 3))); await page.waitForTimeout(8); }
  moves.push(touch(cdp, "touchEnd", [at(120, 40)[0]]), touch(cdp, "touchMove", [{ x: 60, y: 300 }]), touch(cdp, "touchEnd", []));
  await Promise.all(moves);
  const { c, z } = await settled(page);
  expect(z).toBeGreaterThan(12.5);
  expect(z).toBeLessThan(13.8); // fingers three times further apart: log2(3) = 1.6 levels
  expect(Math.hypot(c[0] - 4.44, c[1] - 50.41)).toBeLessThan(0.02);
});

test("a pinch made while the page is busy still counts whole", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  const at = (gap: number): Point[] => [{ x: 200 - gap, y: 420 }, { x: 200 + gap, y: 420 }];
  await touch(cdp, "touchStart", at(40));
  await touch(cdp, "touchMove", at(50));
  await page.waitForTimeout(100);
  // The rest of the gesture is read in one go, the fingers already up, before the map draws again.
  const busy = page.evaluate(() => { const end = performance.now() + 300; while (performance.now() < end); });
  await Promise.all([busy, touch(cdp, "touchMove", at(80)), touch(cdp, "touchMove", at(120)), touch(cdp, "touchEnd", [])]);
  const { z } = await settled(page);
  expect(z).toBeGreaterThan(13.2);
  expect(z).toBeLessThan(13.8);
});

test("a flick of one finger glides a little, not across the province", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await touch(cdp, "touchStart", [{ x: 340, y: 420 }]);
  const moves: Promise<unknown>[] = [];
  for (let x = 320; x >= 140; x -= 20) { moves.push(touch(cdp, "touchMove", [{ x, y: 420 }])); await page.waitForTimeout(8); }
  moves.push(touch(cdp, "touchEnd", []));
  await Promise.all(moves);
  const { c, z } = await settled(page);
  const pixels = (c[0] - 4.44) / 360 * 512 * 2 ** 12;
  expect(z).toBeCloseTo(12, 5);
  expect(pixels).toBeGreaterThan(150);
  expect(pixels).toBeLessThan(400); // 200 under the finger, 171 at most after it
});
