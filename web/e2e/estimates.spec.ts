// Vehicles without GPS, placed from the timetable (icon with a clock), at 10:00 on Monday 14 December 2026.
// The map is a canvas: what it draws is read from the "Véhicules" chip, which counts live and estimated vehicles.
import { test, expect as base, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { open, TODAY } from "./helpers.ts";

test.beforeEach(async ({ page }) => {
  page.on("pageerror", error => { throw error; });
});

/** The map as the user left it: the whole fixture network on screen at zoom 12, or farther out. */
const viewAt = (page: Page, z: number) =>
  page.addInitScript(zoom => localStorage.setItem("letec.view", JSON.stringify({ c: [4.45, 50.43], z: zoom })), z);
// The estimates come last on the page, once the map is drawn: on a busy machine, that takes a while.
const expect = base.configure({ timeout: 15_000 });
const chip = (page: Page) => page.locator("#vehicles-chip");

test("without any GPS, every running trip is estimated", async ({ page }) => {
  await viewAt(page, 12);
  await open(page);
  // At 10:00: 4 buses on line 1, 2 on line 52, 2 metros.
  await expect(chip(page)).toHaveAttribute("title", "0 véhicule en direct · 8 véhicules estimés d’après les horaires (icône avec horloge)");
});

test("a GPS position replaces its own estimate, not its line's", async ({ page }) => {
  await viewAt(page, 12);
  await open(page, "", { vehicles: [{ id: "b1", label: "1", tripId: "gt:tec:1-0-1000-W", startDate: TODAY, routeId: "gr:tec:1", lat: 50.46, lon: 4.433 }] });
  await expect(chip(page)).toHaveAttribute("title", /^1 véhicule en direct · 7 véhicules estimés/);
});

test("relay down: the estimates stay, and the problem is still told", async ({ page }) => {
  await viewAt(page, 12);
  await open(page, "", { status: 500 });
  await expect(chip(page)).toHaveAttribute("title", /^Relais indisponible \(500\) · 8 véhicules estimés/);
});

test("a slow relay does not hold the estimates back", async ({ page }) => {
  await viewAt(page, 12);
  await open(page, "", { vehicles: [{ id: "b1", label: "1", tripId: "gt:tec:1-0-1000-W", startDate: TODAY, routeId: "gr:tec:1", lat: 50.46, lon: 4.433 }] });
  let answer!: () => void;
  const held = new Promise<void>(resolve => { answer = resolve; });
  await page.route(/\/v[12]\/tec\/vehicle-position/, async route => { await held; await route.fallback(); });
  await page.reload();
  await expect(chip(page)).toHaveAttribute("title", /^0 véhicule en direct · 8 véhicules estimés/);
  answer();
  await expect(chip(page)).toHaveAttribute("title", /^1 véhicule en direct · 7 véhicules estimés/);
});

test("a whole region on screen, in a browser: the same buses, from a single download", async ({ page }) => {
  await viewAt(page, 8.5);
  const files: string[] = [];
  page.on("request", r => { const name = /\/data\/tec\/(.*)$/.exec(r.url()); if (name) files.push(name[1].replace(/[0-9a-f]{12}/, "…")); });
  await open(page);
  await expect(chip(page)).toHaveAttribute("title", /· 8 véhicules estimés/);
  // The few stops of this network are a single part; the metro, often without GPS, does not wait for the rest.
  expect(files.sort()).toEqual(["index-….json", "routes-….bin", "….json", "….json"].sort());
});

test("data saver on, the vehicles asked for: no line is downloaded for its estimates", async ({ page }) => {
  await viewAt(page, 12);
  await page.addInitScript(() => localStorage.setItem("letec.vehicles", "true"));
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  const files: string[] = [];
  page.on("request", r => { if (/\/data\/tec\//.test(r.url())) files.push(r.url()); });
  await open(page);
  await expect(chip(page)).toHaveAttribute("title", /· 2 véhicules estimés/);
  await page.goto("./#o");
  await expect(page.locator("#offline")).toContainText("économiseur de données est actif");
  expect(files.some(f => f.includes("routes-"))).toBe(false);
  // Still one tap away.
  await page.locator("#offline").getByRole("button", { name: "Télécharger maintenant" }).click();
  // On a phone the settings cover the map: its vehicles are drawn once it shows again.
  await page.goto("./#");
  await expect(chip(page)).toHaveAttribute("title", /· 8 véhicules estimés/);
});

test("a trip without GPS says so; a cancelled one is not drawn", async ({ page }) => {
  await open(page, "#p/0", { trips: [{ tripId: "gt:tec:52-1-1000-W", startDate: TODAY, routeId: "gr:tec:52", canceled: true }] });
  await page.locator("#deps a.dep", { hasText: "COUILLET" }).first().click();
  await expect(page.locator("#estimated")).toBeVisible();
  // Line 52 has two trips on the way at 10:00, one of them cancelled.
  await expect(chip(page)).toHaveAttribute("title", /sur cette ligne · 1 véhicule estimé /);
});

test("a trip whose vehicle sends its position says so", async ({ page }) => {
  await open(page, "#p/0", { vehicles: [{ id: "b2", label: "2", tripId: "gt:tec:52-0-1000-W", startDate: TODAY, routeId: "gr:tec:52", lat: 50.4045, lon: 4.4389 }] });
  await page.locator("#deps a.dep", { hasText: "COUILLET" }).first().click();
  await expect(chip(page)).toHaveAttribute("title", /^1 véhicule en direct sur cette ligne/);
  await expect(page.locator("#estimated")).toHaveText("Position en direct");
  await expect(page.locator("#estimated .mark.gps")).toBeVisible();
});

test("the minutes late are asked for from close by only", async ({ page }) => {
  let asked = 0;
  page.on("request", r => { if (r.url().endsWith("/trip-update")) asked++; });
  await viewAt(page, 12.5);
  await open(page);
  await expect(chip(page)).toHaveAttribute("title", /8 véhicules estimés/);
  expect(asked).toBe(0);
  await page.evaluate(() => localStorage.setItem("letec.view", JSON.stringify({ c: [4.45, 50.43], z: 13.5 })));
  await page.addInitScript(() => localStorage.setItem("letec.view", JSON.stringify({ c: [4.45, 50.43], z: 13.5 })));
  await page.reload();
  await expect.poll(() => asked).toBeGreaterThan(0);
});

test("what the marks of the map mean, under the number of vehicles", async ({ page }) => {
  await viewAt(page, 12);
  await open(page);
  const button = page.locator("#live"), legend = page.locator("#legend");
  await expect(button).toBeVisible();
  await expect(legend).toBeHidden();
  await button.click();
  await expect(legend).toContainText("Position en direct");
  await expect(legend).toContainText("Position calculée");
  await expect(legend).toContainText("Position estimée");
  const { violations } = await new AxeBuilder({ page }).include("#map-tools").analyze();
  expect(violations.map(v => v.id)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(legend).toBeHidden();
  await expect(button).toBeFocused();
});
