// Edge cases on the fixture network: night without buses, a cancelled trip, a shared journey link, timetables by date.
import { test, expect } from "@playwright/test";
import { answerOutside, chooseDirection, open, TODAY } from "./helpers.ts";

test.beforeEach(async ({ page }) => {
  page.on("pageerror", error => { throw error; });
});

test("at night, with no bus in the next three hours, the next ones are listed by day", async ({ page }) => {
  // Sunday 13 December 2026, 01:30 in Brussels: the first buses leave at 05:00.
  await page.clock.setFixedTime(new Date("2026-12-13T00:30:00Z"));
  await answerOutside(page);
  await page.goto("./#p/0");
  await expect(page.locator("#deps-note")).toContainText("Aucun départ dans les 3 prochaines heures");
  await expect(page.locator("#deps .day-label").first()).toBeVisible();
  await expect(page.locator("#deps a.dep").first()).toContainText("05:00");
});

test("a timetable that has run out says so instead of looking like a quiet stop", async ({ page }) => {
  // The fixture timetable ends on Sunday 31 January 2027, as if the nightly update had stopped since.
  await page.clock.setFixedTime(new Date("2027-02-08T09:00:00Z"));
  await answerOutside(page);
  await page.goto("./#p/0");
  await expect(page.locator("#deps .empty")).toHaveText(/Les horaires chargés se sont arrêtés le 31 janvier/);
  await page.goto("./#l/0");
  await expect(page.locator("#view .coverage")).toContainText("se sont arrêtés le 31 janvier");
  // A week before the end, the stop still lists its departures and the line says nothing.
  await page.clock.setFixedTime(new Date("2027-01-25T09:00:00Z"));
  await page.goto("./#p/0");
  await expect(page.locator("#deps a.dep").first()).toBeVisible();
  await page.goto("./#l/0");
  await expect(page.locator("#view h3")).toHaveText("Départs");
  await expect(page.locator("#view .coverage")).toHaveCount(0);
});

test("a stop or line address kept from an older timetable still opens the same stop or line", async ({ page }) => {
  await open(page, "#p/0");
  await expect(page.locator("#view .title")).toHaveText("CHARLEROI Gare du Sud");
  // The address shown carries the stop id next to its number.
  await expect(page).toHaveURL(/#p\/0~CGS\d$/);
  const kept = new URL(page.url()).hash.split("~")[1];
  // Next week's timetable numbers the stops differently: the id finds the right one again.
  await page.goto(`./#p/3~${kept}`);
  await expect(page.locator("#view .title")).toHaveText("CHARLEROI Gare du Sud");
  await expect(page).toHaveURL(new RegExp(`#p/0~${kept}$`));
  await page.goto("./#l/2~gr%3Atec%3A52");
  await expect(page.locator("#view")).toContainText("Ligne 52");
  await expect(page).toHaveURL(/#tec\/52$/);
  // The timetable of every direction, often kept as a bookmark, too.
  await page.goto("./#l/0~gr%3Atec%3A52/a");
  await expect(page.locator("#view")).toContainText("52");
  await expect(page).toHaveURL(/#l\/2~gr%3Atec%3A52\/a$/);
  // A stop removed from the network says so instead of opening another one.
  await page.goto("./#p/0~NOWHERE");
  await expect(page.locator("#toast")).toContainText("Cet arrêt ne figure plus dans les horaires actuels");
  await expect(page).toHaveURL(/#$/);
  // An itinerary too ("Aller ici" kept on the home screen): its ends carry their stop ids.
  await page.goto("./#j/3/5");
  await expect(page.locator("#from")).toHaveValue("GOSSELIES Place");
  await expect(page.locator("#to")).toHaveValue("MARCINELLE Église");
  await expect(page).toHaveURL(/#j\/3~GOS1\/5~MAR1$/);
  await page.goto("./#");
  await page.goto("./#j/0~MAR1/1~GOS1");
  await expect(page.locator("#from")).toHaveValue("MARCINELLE Église");
  await expect(page.locator("#to")).toHaveValue("GOSSELIES Place");
  await expect(page).toHaveURL(/#j\/5~MAR1\/3~GOS1$/);
  // A gone stop, or a number past the end of the timetable, no longer breaks the planner.
  for (const hash of ["#j//0~NOWHERE", "#j/99999/"]) {
    await page.goto("./#");
    await page.goto(`./${hash}`);
    await expect(page.locator("#toast")).toContainText("Cet arrêt ne figure plus dans les horaires actuels");
    await expect(page.locator(".route-form")).toBeVisible();
    await expect(page).toHaveURL(/#j$/);
  }
});

test("a cancelled trip is shown as such at the stop", async ({ page }) => {
  await open(page, "#p/0", { trips: [{ tripId: "gt:tec:52-0-1000-W", startDate: TODAY, routeId: "gr:tec:52", canceled: true }] });
  const row = page.locator("#deps a.dep", { hasText: "COUILLET" }).first();
  await expect(row).toContainText(/suppr|annul/i);
});

test("a shared journey link opens the same journey", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await page.locator("#q").fill("gosselies vers marcinelle");
  await page.locator("#q").press("Enter");
  await expect(page.locator("#view details.journey").first()).toBeVisible();
  await page.getByRole("button", { name: "Partager ce trajet" }).click();
  const link = await page.evaluate(async () => {
    try { return await navigator.clipboard.readText(); } catch { return ""; }
  });
  test.skip(!link.includes("#js/"), "navigator.share used instead of the clipboard on this device");
  const other = await context.newPage();
  await other.clock.setFixedTime(new Date("2026-12-14T09:00:00Z"));
  await answerOutside(other);
  await other.goto(link);
  await expect(other.locator("#from")).toHaveValue("GOSSELIES Place");
  await expect(other.locator("#to")).toHaveValue("MARCINELLE Église");
  await expect(other.locator("#view details.journey").first()).toContainText("1 correspondance");
});

test("a broken shared link says so and opens the planner", async ({ page }) => {
  await open(page, "#js/not-json");
  await expect(page.locator("#toast")).toContainText("n’est plus valable");
  await expect(page).toHaveURL(/#j$/);
});

test("line timetable: next day, and the weekend timetable on Saturday", async ({ page }) => {
  await open(page, "#ln");
  await page.locator("#view").getByRole("link", { name: /Ligne 1\b/ }).click();
  await chooseDirection(page, /Vers CHARLEROI Gare du Sud/);
  await expect(page.locator("#trip-chips")).toContainText("05:15");
  for (const day of ["15", "16", "17", "18", "19"]) {
    await page.getByRole("link", { name: "Jour suivant" }).click();
    await expect(page).toHaveURL(new RegExp(`2026-12-${day}`));
  }
  // Saturday 19 December: every 30 minutes, so no 05:15.
  await expect(page.locator(".day span")).toContainText("sam");
  await expect(page.locator("#trip-chips")).toContainText("05:30");
  await expect(page.locator("#trip-chips")).not.toContainText("05:15");
});

// Also on a touch screen, where the rules for a hovering mouse do not apply.
test("the chosen departure of a line stands out from the others", async ({ page }) => {
  await open(page, "#l/2");
  const colour = (chip: string) => page.locator(chip).first().evaluate(e => getComputedStyle(e).backgroundColor);
  await expect(page.locator("#trip-chips .on")).toHaveCount(1);
  expect(await colour("#trip-chips .on")).toBe("rgb(49, 84, 201)");
  expect(await colour("#trip-chips .chip:not(.on)")).toBe("rgba(0, 0, 0, 0)");
});

test("unknown addresses in the URL do not break the page", async ({ page }) => {
  for (const hash of ["#p/99999", "#l/99999", "#t/0/0/nope/20261214/0", "#m/abc/def", "#zzz"]) {
    await open(page, hash);
    await expect(page.locator("#view")).not.toContainText("Chargement");
  }
});

// The device may be set to any time zone (a traveller, a computer left on UTC): the timetable is Belgian. In
// Pago Pago it is still Sunday 13 December, 22:00, when Brussels reaches Monday 10:00.
test.describe("a device in another time zone", () => {
  test.use({ timezoneId: "Pacific/Pago_Pago" });

  test("still sees Brussels times and Brussels's day", async ({ page }) => {
    await open(page, "#p/0");
    await expect(page.locator("#deps a.dep").first()).toContainText("10:00");
    await open(page, "#ln");
    await page.locator("#view").getByRole("link", { name: /Ligne 1\b/ }).click();
    await chooseDirection(page, /Vers CHARLEROI Gare du Sud/);
    await expect(page.locator(".day span")).toContainText("lun");
    await expect(page.locator("#trip-chips")).toContainText("05:15");
    await page.getByRole("link", { name: "Jour suivant" }).click();
    await expect(page).toHaveURL(/2026-12-15/);
  });
});
