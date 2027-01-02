// Shared set-up of the end-to-end tests: a fixed clock and answers for everything outside the site.
import { expect, type BrowserContext, type Page } from "@playwright/test";
import * as feeds from "../../server/networks/feeds.mjs";
import * as tables from "../../server/networks/tables.mjs";
import { encodeFeed, type AlertSpec, type TripUpdateSpec, type VehicleSpec } from "./gtfsrt.ts";

/** Monday 14 December 2026, 10:00 in Brussels: weekday timetable of the fixture network. */
export const NOW = new Date("2026-12-14T09:00:00Z");
export const TODAY = "20261214";
export const RELAY = "https://relay.e2e.invalid";

export interface Live { trips?: TripUpdateSpec[]; vehicles?: VehicleSpec[]; alerts?: AlertSpec[]; status?: number }

/** A map style with no tiles: the map draws a plain background, stops and vehicles on top. */
const STYLE = JSON.stringify({ version: 8, sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": "#eef0f2" } }] });

/** The JSON of the site's relay for one reading: whole, or what changed for a page that has the one before. */
export function tablesOf(readings: { t: number; tables: Record<string, unknown[]> }[], since?: string | null): string {
  const states = new tables.States();
  // Numbered 1, 2, 3… whatever the clock.
  readings.forEach(({ t, tables }, i) => { states.add(t, tables); states.list[0].id = i + 1; });
  return states.answer(Number(since));
}

/** The site's relay for the TEC, from the same specs as the TEC's own. */
async function tecTables(context: BrowserContext | Page, live: Live) {
  await context.route("**/v2/tec/**", route => {
    if (live.status) return route.fulfill({ status: live.status, body: "" });
    const url = new URL(route.request().url()), timestamp = Math.floor(NOW.getTime() / 1000) - 20;
    const [make, put, specs] = url.pathname.endsWith("/trip-update") ? [feeds.tecTrips, tables.tecTrips, { trips: live.trips }]
      : url.pathname.endsWith("/vehicle-position") ? [feeds.tecVehicles, tables.tecVehicles, { vehicles: live.vehicles }] : [feeds.tecAlerts, tables.notices, { alerts: live.alerts }];
    const reading = make(encodeFeed(timestamp, specs), timestamp + 20);
    return route.fulfill({ contentType: "application/json", body: tablesOf([{ t: reading.t, tables: put(reading) }], url.searchParams.get("since")) });
  });
}

export async function answerOutside(context: BrowserContext | Page, live: Live = {}) {
  await tecTables(context, live);
  await context.route("https://tiles.openfreemap.org/**", route => {
    if (route.request().url().includes("/styles/")) return route.fulfill({ contentType: "application/json", body: STYLE });
    return route.fulfill({ status: 404, body: "" });
  });
  await context.route(`${RELAY}/**`, route => {
    if (live.status) return route.fulfill({ status: live.status, headers: { "Access-Control-Allow-Origin": "*" }, body: "" });
    const url = route.request().url();
    const timestamp = Math.floor(NOW.getTime() / 1000) - 20;
    const body = url.endsWith("/trip-update") ? encodeFeed(timestamp, { trips: live.trips })
      : url.endsWith("/vehicle-position") ? encodeFeed(timestamp, { vehicles: live.vehicles })
      : encodeFeed(timestamp, { alerts: live.alerts });
    return route.fulfill({ contentType: "application/x-protobuf", headers: { "Access-Control-Allow-Origin": "*" }, body: Buffer.from(body) });
  });
  await context.route("https://photon.komoot.io/**", route => route.fulfill({
    contentType: "application/json",
    headers: { "Access-Control-Allow-Origin": "*" },
    body: JSON.stringify({ type: "FeatureCollection", features: [{
      type: "Feature", geometry: { type: "Point", coordinates: [4.4446, 50.4108] },
      properties: { name: "Rue de la Montagne", street: "Rue de la Montagne", housenumber: "12", city: "Charleroi", postcode: "6000", countrycode: "BE", osm_key: "place", osm_value: "house" },
    }] }),
  }));
}

/** From a line's timetable, chooses a direction, as a user does: the blue card, then the list of directions. */
export async function chooseDirection(page: Page, towards: RegExp) {
  await page.locator(".towards a.grow").click();
  await expect(page.locator("#view h2")).toContainText("Sens de circulation");
  await page.locator("#view .card").getByRole("link", { name: towards }).click();
  await expect(page.locator("#view h2")).toContainText("Fiche horaire");
}

/** Opens the site at `hash` with the fixed clock and the outside answered. */
export async function open(page: Page, hash = "", live: Live = {}) {
  await page.clock.setFixedTime(NOW);
  await answerOutside(page, live);
  await page.goto(hash ? `./${hash.startsWith("#") ? hash : `#${hash}`}` : "./");
}

/** The green dot of the only live vehicle: its middle, in pixels from the left, and its width; undefined when none is drawn. */
export async function dot(page: Page): Promise<{ x: number; width: number } | undefined> {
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
