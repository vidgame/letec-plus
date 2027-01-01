// Scrolling a page on a phone: nothing sends it back up, nothing is redrawn under the finger.
import { test, expect, type Page } from "@playwright/test";
import { open, TODAY } from "./helpers.ts";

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

/** The journeys from Gosselies to Marcinelle, before their live data, which `arrive` lets in. */
async function journeys(page: Page) {
  await page.addInitScript(() => {
    const real = window.fetch;
    const gate = new Promise<void>(resolve => { (window as unknown as { arrive: () => void }).arrive = resolve; });
    window.fetch = async (...args) => { if (/trip-update|vehicle-position/.test(String(args[0] instanceof Request ? args[0].url : args[0]))) await gate; return real(...args); };
  });
  const trips = ["1-0-1000-W", "1-0-1015-W", "52-0-1020-W"].map(id => ({ tripId: `gt:tec:${id}`, startDate: TODAY, routeId: `gr:tec:${id.split("-")[0]}`, delay: 60 }));
  await open(page, "", { trips });
  await page.locator("#q").fill("gosselies vers marcinelle");
  await page.locator("#q").press("Enter");
  // The search itself waits for the live data, 4 s at most.
  await expect(page.locator("#journeys details").nth(2)).toBeVisible({ timeout: 15_000 });
}
const places = (page: Page) => page.locator("#journeys details").evaluateAll(list => list.map(d => ({ key: (d as HTMLElement).dataset.key!, top: d.getBoundingClientRect().top, bottom: d.getBoundingClientRect().bottom })));

test("live data of the journeys: the one being read stays where it is, in the same order", async ({ page }) => {
  await journeys(page);
  await page.locator("#journeys details").nth(1).evaluate(d => { document.querySelector("#view")!.scrollTop += d.getBoundingClientRect().top - 20; });
  const before = await places(page), read = before.find(d => d.bottom > 0)!;
  expect(before.indexOf(read), "some of the list is above").toBeGreaterThan(0);
  await expect(page.locator("#journeys")).not.toContainText("Départ +1 min");
  await page.evaluate(() => {
    document.querySelectorAll("#journeys details").forEach(d => d.setAttribute("data-seen", ""));
    (window as unknown as { arrive: () => void }).arrive();
  });
  await expect(page.locator("#journeys")).toContainText("Départ +1 min");
  await page.waitForTimeout(500);
  const after = await places(page);
  expect(after.map(d => d.key)).toEqual(before.map(d => d.key));
  expect(Math.abs(after.find(d => d.key === read.key)!.top - read.top)).toBeLessThan(2);
  // Only the cards that say something else are new.
  const live = page.locator("#journeys details", { hasText: "Départ +1 min" });
  expect(await page.locator("#journeys details[data-seen]").count()).toBeGreaterThan(0);
  await expect(live.first()).not.toHaveAttribute("data-seen");
});

test("a journey opened under an open one stays under the finger", async ({ page }) => {
  await journeys(page);
  const cards = page.locator("#journeys details");
  await cards.nth(0).locator("summary").click();
  await expect(cards.nth(0)).toHaveAttribute("open");
  await cards.nth(1).evaluate(d => { document.querySelector("#view")!.scrollTop += d.getBoundingClientRect().top - 200; });
  const before = (await places(page))[1].top;
  await cards.nth(1).locator("summary").click();
  await expect(cards.nth(1)).toHaveAttribute("open");
  await expect(cards.nth(0)).not.toHaveAttribute("open");
  await page.waitForTimeout(300);
  expect(Math.abs((await places(page))[1].top - before)).toBeLessThan(2);
});

// The address bar of a phone's browser hides and comes back while a page scrolls: the window changes height each time.
for (const [name, hash] of [["a page", "#j"], ["a stop at full height", "#p/0"]]) test(`the address bar hides and comes back: ${name} covers the header all along`, async ({ page }) => {
  await open(page, hash);
  await expect(page.locator("#view .head")).toBeVisible();
  if (hash !== "#j") await page.locator("[data-size]").click();
  await expect(page.locator("body")).toHaveAttribute("data-sheet", "full");
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const w = window as unknown as { gap: number }, panel = document.querySelector("#panel")!;
    w.gap = 0;
    const look = () => { w.gap = Math.max(w.gap, Math.abs(panel.getBoundingClientRect().top)); requestAnimationFrame(look); };
    look();
  });
  for (const height of [540, 480, 540, 480]) { await page.setViewportSize({ width: 390, height }); await page.waitForTimeout(350); }
  expect(await page.evaluate(() => (window as unknown as { gap: number }).gap), "pixels of the header showing above").toBeLessThan(1);
});
