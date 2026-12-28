// Accessibility: axe-core on every main view, light and dark. Any problem fails the test, minor ones included.
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { open } from "./helpers.ts";

const VIEWS = ["", "#p/0", "#l/0", "#l/2/0", "#l/2/a", "#l/2/d", "#ln", "#i", "#f", "#o", "#a", "#j/4/6", "#n", "#m/50.411/4.444/Ici"];
// Every rule but one: axe takes the app's addresses ("#l/2/a/…", links between views) for skip links to an element of
// the page, which they are not.
const counts = (v: { id: string }) => v.id !== "skip-link";

// Fourteen views and a trip, each scanned by axe: longer than the default 30 s on a loaded machine.
test.describe.configure({ timeout: 90_000 });

for (const scheme of ["light", "dark"] as const) {
  test(`no accessibility problem (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page, "", { alerts: [{ id: "a1", header: "Travaux", description: "Arrêt déplacé", routes: ["gr:tec:52"] }] });
    const found: string[] = [];
    for (const view of VIEWS) {
      await page.goto(`./${view}`);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(400);
      const { violations } = await new AxeBuilder({ page }).exclude(".maplibregl-canvas").analyze();
      for (const v of violations.filter(counts))
        found.push(`${view || "#"} ${v.id}: ${v.help}\n    ${v.nodes.slice(0, 4).map(n => n.target.join(" ") + " — " + n.failureSummary?.split("\n").slice(1, 2).join("")).join("\n    ")}`);
    }
    // A trip, reached from the stop's next departure.
    await page.goto("./#p/0");
    await page.locator("#view a[href^='#t/']").first().click();
    await expect(page.locator("#view")).not.toBeEmpty();
    await page.waitForTimeout(400);
    const { violations } = await new AxeBuilder({ page }).exclude(".maplibregl-canvas").analyze();
    for (const v of violations.filter(counts))
      found.push(`trajet ${v.id}: ${v.help}\n    ${v.nodes.slice(0, 4).map(n => n.target.join(" ")).join("\n    ")}`);
    expect(found, found.join("\n")).toEqual([]);
  });
}

test("a link followed from the keyboard puts the focus on the new view, not back at the top of the page", async ({ page }) => {
  await open(page, "#ln", {});
  const focused = () => page.evaluate(() => document.activeElement === document.body ? "body" : document.activeElement?.textContent?.trim() ?? "");
  await page.locator("#view a[href^='#l/']").first().focus();
  await page.keyboard.press("Enter");
  await expect.poll(focused).toBe("Ligne M1 Fiche horaire");
  // A departure, then back to the stop with the browser.
  await page.goto("./#p/0");
  await page.locator("#view a[href^='#t/']").first().focus();
  await page.keyboard.press("Enter");
  await expect.poll(focused).toMatch(/^Course Vers /);
  await page.keyboard.press("Tab");
  await expect(page.locator("#view :focus")).toHaveCount(1); // Tab continues inside the view
  await page.goBack();
  await expect.poll(focused).toBe("Arrêt");
});

test("search results and suggestions: valid for screen readers, walked with the arrow keys", async ({ page }) => {
  await open(page, "", {});
  const serious = async () => (await new AxeBuilder({ page }).exclude(".maplibregl-canvas").analyze()).violations
    .filter(counts).map(v => `${v.id}: ${v.nodes.map(n => n.target.join(" ")).join(", ")}`);
  const focused = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim().slice(0, 25) || "");

  // MapLibre names this button only once the browser has answered about the location permission.
  await expect(page.locator(".maplibregl-ctrl-geolocate")).toHaveAttribute("aria-label", /position/i);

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
  // The places arrive after the stops: wait for them, or the second row depends on the machine's speed.
  await expect(page.locator("#addr button.row")).toBeVisible();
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

test("with the system's reduce motion, nothing moves in the panel", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, "", {});
  for (const view of ["#p/0", "#l/2/a", "#j/4/6", "#o"]) {
    await page.goto(`./${view}`);
    await expect(page.locator("#view h2").first()).toBeVisible();
    const moving = await page.evaluate(() => [...document.querySelectorAll("body *:not(.maplibregl-map *)")].filter(e => {
      const c = getComputedStyle(e);
      return parseFloat(c.transitionDuration) > 0.01 || (c.animationName !== "none" && parseFloat(c.animationDuration) > 0.01);
    }).map(e => `${e.localName}.${[...e.classList].join(".")}`));
    expect(moving, view).toEqual([]);
  }
});

// Windows contrast themes (forced colors) replace the app's colours: the chosen filter or sort looked like the others,
// and the dark theme's invert filter turned MapLibre's white contrast icons black on black.
test("with a contrast theme, the chosen filter stands out and the map buttons keep their icons", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
  await open(page, "#p/0");
  const highlight = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.cssText = "forced-color-adjust: none; background: Highlight";
    const colour = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return colour;
  });
  const style = (selector: string, property: string) =>
    page.locator(selector).first().evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), property);
  await expect(page.locator('#view button.chip[aria-pressed="true"]').first()).toBeVisible();
  expect(await style('#view button.chip[aria-pressed="true"]', "background-color")).toBe(highlight);
  expect(await style('#view button.chip[aria-pressed="false"]', "background-color")).not.toBe(highlight);
  expect(parseFloat(await style("#view .go-here", "border-top-width"))).toBeGreaterThan(0);
  expect(await style("#map .maplibregl-ctrl-zoom-in .maplibregl-ctrl-icon", "filter")).toBe("none");
});

// MapLibre speaks English unless told otherwise, and its credits sat outside every landmark of the page: axe's
// "region" rule failed whenever the map had drawn them before the scan.
test("the map and its buttons are named in French, inside a landmark", async ({ page }) => {
  await open(page, "#p/0");
  await expect(page.locator("#map .maplibregl-ctrl-attrib-inner")).toBeAttached();
  await expect(page.getByRole("region", { name: "Carte", exact: true })).toBeVisible();
  for (const name of ["Zoom avant", "Zoom arrière", "Ma position"]) {
    await expect(page.locator("#map").getByRole("button", { name, exact: true })).toBeAttached();
  }
  await expect(page.locator("#map").getByRole("button", { name: /Zoom in|Find my location|Toggle attribution/ })).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page }).withRules(["region"]).analyze();
  expect(violations.map(v => v.nodes.map(n => n.target.join(" ")).join(", "))).toEqual([]);
});
