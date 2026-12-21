// Accessibility: axe-core on every main view, light and dark. Serious and critical problems fail the test.
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { open } from "./helpers.ts";

const VIEWS = ["", "#p/0", "#l/0", "#l/2/0", "#l/2/a", "#ln", "#i", "#f", "#o", "#a", "#j/4/6", "#n", "#m/50.411/4.444/Ici"];
// Beyond the serious problems: the page's landmarks (each part of the page reachable by landmark navigation).
const STRUCTURE = new Set(["region", "landmark-main-is-top-level", "landmark-no-duplicate-main", "landmark-unique"]);

// Thirteen views and a trip, each scanned by axe: longer than the default 30 s on a loaded machine.
test.describe.configure({ timeout: 90_000 });

for (const scheme of ["light", "dark"] as const) {
  test(`no serious accessibility problem (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page, "", { alerts: [{ id: "a1", header: "Travaux", description: "Arrêt déplacé", routes: ["gr:tec:52"] }] });
    const found: string[] = [];
    for (const view of VIEWS) {
      await page.goto(`./${view}`);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(400);
      const { violations } = await new AxeBuilder({ page }).exclude(".maplibregl-canvas").analyze();
      for (const v of violations.filter(v => v.impact === "serious" || v.impact === "critical" || STRUCTURE.has(v.id)))
        found.push(`${view || "#"} ${v.id}: ${v.help}\n    ${v.nodes.slice(0, 4).map(n => n.target.join(" ") + " — " + n.failureSummary?.split("\n").slice(1, 2).join("")).join("\n    ")}`);
    }
    // A trip, reached from the stop's next departure.
    await page.goto("./#p/0");
    await page.locator("#view a[href^='#t/']").first().click();
    await expect(page.locator("#view")).not.toBeEmpty();
    await page.waitForTimeout(400);
    const { violations } = await new AxeBuilder({ page }).exclude(".maplibregl-canvas").analyze();
    for (const v of violations.filter(v => v.impact === "serious" || v.impact === "critical" || STRUCTURE.has(v.id)))
      found.push(`trajet ${v.id}: ${v.help}\n    ${v.nodes.slice(0, 4).map(n => n.target.join(" ")).join("\n    ")}`);
    expect(found, found.join("\n")).toEqual([]);
  });
}

test("a link followed from the keyboard puts the focus on the new view, not back at the top of the page", async ({ page }) => {
  await open(page, "#ln", {});
  const focused = () => page.evaluate(() => document.activeElement === document.body ? "body" : document.activeElement?.textContent?.trim() ?? "");
  await page.locator("#view a[href^='#l/']").first().focus();
  await page.keyboard.press("Enter");
  await expect.poll(focused).toBe("1 Ligne 1");
  // A departure, then back to the stop with the browser.
  await page.goto("./#p/0");
  await page.locator("#view a[href^='#t/']").first().focus();
  await page.keyboard.press("Enter");
  await expect.poll(focused).toBe("Course");
  await page.keyboard.press("Tab");
  await expect(page.locator("#view :focus")).toHaveCount(1); // Tab continues inside the view
  await page.goBack();
  await expect.poll(focused).toBe("Arrêt");
});

test("search results and suggestions: valid for screen readers, walked with the arrow keys", async ({ page }) => {
  await open(page, "", {});
  const serious = async () => (await new AxeBuilder({ page }).exclude(".maplibregl-canvas").analyze()).violations
    .filter(v => v.impact === "serious" || v.impact === "critical" || STRUCTURE.has(v.id)).map(v => `${v.id}: ${v.nodes.map(n => n.target.join(" ")).join(", ")}`);
  const focused = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim().slice(0, 25) || "");

  // The search: down into the results, between them, and back up to the field.
  await page.locator("#q").fill("charleroi");
  const first = page.locator("#results a.row").first();
  await expect(first).toBeVisible();
  expect(await serious()).toEqual([]);
  await page.keyboard.press("ArrowDown");
  await expect(first).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(first).not.toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(first).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(page.locator("#q")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(page.locator("#q")).toBeFocused();

  // The itinerary: both fields share one box of suggestions, each key moves by one.
  await page.goto("./#j");
  const field = page.locator(".route-form input").first();
  await field.fill("gare");
  const suggestion = page.locator("#suggest .row").first();
  await expect(suggestion).toBeVisible();
  expect(await serious()).toEqual([]);
  await page.keyboard.press("ArrowDown");
  await expect(suggestion).toBeFocused();
  await page.keyboard.press("ArrowDown");
  const second = await focused();
  await page.keyboard.press("ArrowUp");
  await expect(suggestion).toBeFocused();
  expect(second).not.toBe(await focused());
  await page.keyboard.press("ArrowUp");
  await expect(field).toBeFocused();
});
