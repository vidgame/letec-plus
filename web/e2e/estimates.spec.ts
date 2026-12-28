// Vehicles without GPS, placed from the timetable (icon with a clock), at 10:00 on Monday 14 December 2026.
// The map is a canvas: what it draws is read from the "Véhicules" chip, which counts live and estimated vehicles.
import { test, expect, type Page } from "@playwright/test";
import { open, TODAY } from "./helpers.ts";

test.beforeEach(async ({ page }) => {
  page.on("pageerror", error => { throw error; });
});

/** The map as the user left it: the whole fixture network on screen at zoom 12, or farther out. */
const viewAt = (page: Page, z: number) =>
  page.addInitScript(zoom => localStorage.setItem("letec.view", JSON.stringify({ c: [4.45, 50.43], z: zoom })), z);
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

test("a whole region on screen, timetable kept offline: the buses are still there", async ({ page, request, baseURL }) => {
  await viewAt(page, 8.5);
  const { v } = await (await request.get(new URL("data/version.json", baseURL).href)).json();
  await page.addInitScript(version => localStorage.setItem("letec.offline", JSON.stringify(version)), v);
  await open(page);
  await expect(chip(page)).toHaveAttribute("title", /· 8 véhicules estimés/);
});

test("data saver on: no line is downloaded for its estimates", async ({ page }) => {
  await viewAt(page, 12);
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  await open(page);
  await expect(chip(page)).toHaveAttribute("title", /· 2 véhicules estimés/);
});

test("a whole region in a browser: only the metro is estimated and no other line is downloaded", async ({ page }) => {
  await viewAt(page, 8.5);
  const lines: string[] = [];
  page.on("request", r => { const file = /\/r\/(\d+)\.json/.exec(r.url()); if (file) lines.push(file[1]); });
  await open(page);
  await expect(chip(page)).toHaveAttribute("title", /· 2 véhicules estimés/);
  expect(new Set(lines).size).toBe(1);
});

test("a trip without GPS says so; a cancelled one is not drawn", async ({ page }) => {
  await open(page, "#p/0", { trips: [{ tripId: "gt:tec:52-1-1000-W", startDate: TODAY, routeId: "gr:tec:52", canceled: true }] });
  await page.locator("#deps a.dep", { hasText: "COUILLET" }).first().click();
  await expect(page.locator("#estimated")).toBeVisible();
  // Line 52 has two trips on the way at 10:00, one of them cancelled.
  await expect(chip(page)).toHaveAttribute("title", /sur cette ligne · 1 véhicule estimé /);
});

test("a trip with a GPS position is not called estimated", async ({ page }) => {
  await open(page, "#p/0", { vehicles: [{ id: "b2", label: "2", tripId: "gt:tec:52-0-1000-W", startDate: TODAY, routeId: "gr:tec:52", lat: 50.4045, lon: 4.4389 }] });
  await page.locator("#deps a.dep", { hasText: "COUILLET" }).first().click();
  await expect(chip(page)).toHaveAttribute("title", /^1 véhicule en direct sur cette ligne/);
  await expect(page.locator("#estimated")).toBeHidden();
});
