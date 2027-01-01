// Scrolling a page on a phone: nothing sends it back up, nothing is redrawn under the finger.
import { test, expect, type Page } from "@playwright/test";
import { open } from "./helpers.ts";

const top = (page: Page) => page.locator("#view").evaluate(v => v.scrollTop);

test.beforeEach(async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "phone layout");
  await page.setViewportSize({ width: 390, height: 480 });
});

test("a stop scrolled before its live data arrives stays where it is; the next page starts at its top", async ({ page }) => {
  await page.addInitScript(() => {
    const real = window.fetch;
    const gate = new Promise<void>(resolve => { (window as unknown as { arrive: () => void }).arrive = resolve; });
    window.fetch = async (...args) => { if (String(args[0] instanceof Request ? args[0].url : args[0]).includes("trip-update")) await gate; return real(...args); };
  });
  await open(page, "#p/0");
  await expect(page.locator("#deps")).toContainText("Chargement des retards");
  await page.locator("#view").evaluate(v => { v.scrollTop = 150; });
  expect(await top(page)).toBeGreaterThan(100);
  await page.evaluate(() => (window as unknown as { arrive: () => void }).arrive());
  await expect(page.locator("#deps")).not.toContainText("Chargement des retards");
  await page.waitForTimeout(300);
  expect(await top(page)).toBeGreaterThan(100);
  await page.evaluate(() => { location.hash = "#ln"; });
  await expect(page.locator("#view h2")).toHaveText("Lignes et horaires");
  await expect.poll(() => top(page)).toBe(0);
});

test("departures are not redrawn while the page scrolls, but once it is still", async ({ page }) => {
  await open(page, "#p/0");
  await expect(page.locator("#deps a.dep").first()).toBeVisible();
  await expect(page.locator("#deps")).not.toContainText("Chargement des retards");
  await page.waitForTimeout(400);
  const redrawn = await page.evaluate(async () => {
    const view = document.querySelector("#view")!, first = document.querySelector("#deps a.dep")!;
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    view.scrollTop = 1;
    await wait(50);
    document.querySelector<HTMLElement>("#reload")!.click();
    for (let i = 0; i < 20; i++) { view.scrollTop = 10 + i * 3; await wait(50); }
    const during = !first.isConnected;
    await wait(800);
    return { during, after: !first.isConnected };
  });
  expect(redrawn).toEqual({ during: false, after: true });
});
