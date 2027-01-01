// Several networks: the TEC alone until another one is asked for, which then costs its stops and the lines opened.
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { answerOutside, NOW, open, tablesOf, TODAY } from "./helpers.ts";
import * as tables from "../../server/networks/tables.mjs";

const T = NOW.getTime() / 1000 - 20;
const LIVE: Record<string, unknown> = {
  "stib/vehicle-position": { t: T, v: [["71", 50.8230, 4.3880, "10", "20"]] },
  // 10:00 in Brussels: the 09:45 has gone, the 10:00 comes 4 minutes late.
  "stib/trip-update": { t: T, p: { 10: [["71", [260, 1160], "DELTA"]] } },
  "stib/alert": { t: T, a: [{ h: { fr: "Travaux à Flagey" }, d: { fr: "Prenez le 81." }, l: ["71"], s: ["10"] }] },
  // The 10:00 (600 minutes) left one minute late.
  "delijn/trip-update": { t: T, u: [["2001_600", TODAY, 0, [[1, "101", 80, 60], [2, "102", 680, 60]]], ["2001_615", TODAY, 1, []]] },
  "delijn/alert": { t: T, a: [{ h: { nl: "Werken Korenmarkt" }, d: { nl: "Halte verplaatst" }, u: {}, l: ["2001"], s: ["102"], from: T }] },
};

/** The same as the site's relay sends it. */
const PUT: Record<string, (x: unknown, vehicles: unknown[]) => Record<string, unknown[]>> = { "stib/vehicle-position": tables.stibVehicles, "stib/trip-update": tables.stibTimes, "stib/alert": tables.notices,
  "delijn/vehicle-position": tables.lijnMap, "delijn/trip-update": tables.lijnTrips, "delijn/alert": tables.notices };
const sent = (path: string) => {
  const name = path.slice("/v2/".length), data = LIVE[name === "delijn/vehicle-position" ? "delijn/trip-update" : name] as { t: number };
  return tablesOf([{ t: data.t, tables: PUT[name](data, []) }]);
};

/** The site with the three networks published; gives the addresses asked for the other two. */
async function published(page: Page, chosen?: string[], testSite = false) {
  const asked: string[] = [];
  if (!testSite) await page.route("**/data/version.json*", route => route.continue({ url: route.request().url().replace(/version\.json.*/, "version-networks.json") }));
  await page.route(/\/v2\/(stib|delijn)\//, route => route.fulfill({ contentType: "application/json", body: sent(new URL(route.request().url()).pathname) }));
  page.on("request", r => { if (/\/(stib|delijn)\//.test(r.url())) asked.push(new URL(r.url()).pathname); });
  if (chosen) await page.addInitScript(list => { if (!localStorage.getItem("letec.networks")) localStorage.setItem("letec.networks", list); }, JSON.stringify(chosen));
  return asked;
}

/** The pages under the address of the test site, the only one where live data is on request. Called first: the routes
 *  added after it answer before it. */
async function testSite(page: Page, base: string) {
  await page.route("https://halte-test.norlide.com/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.endsWith("/data/version.json") ? "/data/version-networks.json" : url.pathname;
    await route.fulfill({ response: await route.fetch({ url: new URL(path, base).href }) });
  });
}
const openTestSite = async (page: Page, hash = "") => {
  await page.clock.setFixedTime(NOW);
  await answerOutside(page);
  await page.goto(`https://halte-test.norlide.com/${hash}`);
};

// A file still on its way when a test ends (the offline download goes on by itself) is no failure of that test.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

test("the TEC: from the site's relay, or from its own where the site has none", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", r => { if (/\/v[12]\/tec\//.test(r.url())) asked.push(new URL(r.url()).pathname); });
  const live = { vehicles: [{ id: "rv:tec:V1", label: "", tripId: "x", startDate: TODAY, routeId: "gr:tec:x", lat: 50.41, lon: 4.44 }] };
  await page.addInitScript(() => localStorage.setItem("letec.view", JSON.stringify({ c: [4.44, 50.41], z: 13 })));
  await open(page, "", live);
  await expect(page.locator("#live")).toContainText("1 véhicule");
  expect(asked.filter(path => path.startsWith("/v1/"))).toEqual([]);
  asked.length = 0;
  await page.route("**/v2/tec/**", route => route.fulfill({ status: 404, body: "" }));
  await page.reload();
  await expect(page.locator("#live")).toContainText("1 véhicule");
  expect(asked).toContain("/v1/tec/vehicle-position");
  // Told once, it does not look for it each time.
  const tries = asked.filter(path => path.startsWith("/v2/")).length;
  await page.clock.setFixedTime(new Date(NOW.getTime() + 45_000));
  await expect.poll(() => asked.filter(path => path === "/v1/tec/vehicle-position").length, { timeout: 15_000 }).toBe(2);
  expect(asked.filter(path => path.startsWith("/v2/")).length).toBe(tries);
});

test("the TEC alone published: nothing about the others", async ({ page }) => {
  await open(page);
  await page.locator("#q").fill("gosselies");
  await expect(page.locator("#results")).toContainText("GOSSELIES Place");
  await expect(page.locator("#networks-chip")).toBeHidden();
  await expect(page.locator("#results .offer, #results .net")).toHaveCount(0);
});

test("a network that is off costs nothing; the search offers it, then goes on in it", async ({ page }) => {
  const asked = await published(page);
  await open(page);
  await page.locator("#q").fill("flagey");
  const offer = page.locator("#results .offer").filter({ hasText: "STIB" });
  await expect(offer).toContainText("Métro, tram et bus de Bruxelles");
  await expect(offer).toContainText("ko à télécharger");
  expect(asked).toEqual([]);
  await offer.click();
  await expect(page.locator("#q")).toHaveValue("flagey");
  const found = page.locator("#results a.row").first();
  await expect(found).toContainText("Flagey");
  await expect(found.locator(".net-stib")).toHaveText("STIB");
  await found.click();
  await expect(page.locator("#view .title")).toHaveText("Flagey");
  // Announced in 4 minutes: the 10:00, late. The 09:58 of the timetable's window is not made up.
  const first = page.locator("#deps a.dep").first();
  await expect(first).toContainText("4 min");
  await expect(first.locator(".badge.net-stib")).toContainText("71");
  // Only the line opened, not the network's; and nothing of De Lijn.
  expect(asked.filter(path => path.includes("/delijn/"))).toEqual([]);
});

test("a network chosen while the map is still loading does not lose the search", async ({ page }) => {
  await published(page);
  // The first page gets its map only once it is being left, and the next page comes only once the first one has gone on.
  let giveMap = () => {}, givePage = () => {};
  const mapWanted = new Promise<void>(done => { giveMap = done; }), pageWanted = new Promise<void>(done => { givePage = done; });
  await page.route(/\/assets\/map-[^/]*\.js/, async route => { await mapWanted; await route.continue(); });
  await open(page);
  await page.locator("#q").fill("flagey");
  const offer = page.locator("#results .offer").filter({ hasText: "STIB" });
  await expect(offer).toBeVisible();
  await page.route(url => url.pathname === "/", async route => { await pageWanted; await route.continue(); });
  const leaving = page.waitForRequest(r => r.isNavigationRequest());
  // Asked for at the very end of the start of a page.
  const started = page.waitForRequest(/\/v2\/tec\/vehicle-position/);
  const clicked = offer.click();
  await leaving;
  giveMap();
  await started;
  givePage();
  await clicked;
  await expect(page.locator("#results a.row").first()).toContainText("Flagey");
  await expect(page.locator("#q")).toHaveValue("flagey");
});

test("the lines of the STIB vehicles on screen come from close by only, for their minutes late", async ({ page }) => {
  const asked = await published(page, ["stib"]);
  const lines = () => asked.filter(path => /\/data\/stib\/(?!index|stops)/.test(path)).length;
  await page.addInitScript(() => { if (!localStorage.getItem("letec.view")) localStorage.setItem("letec.view", JSON.stringify({ c: [4.3880, 50.8230], z: 12.5 })); });
  await open(page);
  await expect(page.locator("#live")).toContainText("1 véhicule en direct");
  await page.waitForTimeout(500);
  const before = lines();
  expect(asked.some(path => path.endsWith("/v2/stib/trip-update"))).toBe(false);
  await page.locator(".maplibregl-ctrl-zoom-in").click();
  await expect.poll(() => asked.some(path => path.endsWith("/v2/stib/trip-update"))).toBe(true);
  expect(lines()).toBeGreaterThan(before);
});

test("without live data, the vehicles of every network chosen are placed from their timetable", async ({ page, baseURL }) => {
  await testSite(page, baseURL!);
  const asked = await published(page, ["stib", "delijn"], true);
  await page.addInitScript(() => localStorage.setItem("letec.view", JSON.stringify({ c: [4.05, 50.93], z: 8.5 })));
  await openTestSite(page);
  await expect(page.locator("#live")).toHaveText("Direct éteint · positions estimées");
  // One line each in the made-up timetable, with a trip under way at ten.
  await expect.poll(() => page.locator("#vehicles-chip").getAttribute("title")).toMatch(/2 véhicules estimés/);
  expect(asked.filter(path => path.startsWith("/v"))).toEqual([]);
});

test("live data is asked for on request only, the TEC's included", async ({ page, baseURL }) => {
  await testSite(page, baseURL!);
  await published(page, ["tec", "stib", "delijn"], true);
  const live: string[] = [];
  page.on("request", r => { if (/\/v[12]\//.test(r.url())) live.push(r.url()); });
  await openTestSite(page, "#i");
  await expect(page.locator("#live-chip")).toHaveText(/Allumer le direct/);
  await expect(page.locator("#view")).toContainText("Direct éteint");
  await page.waitForTimeout(500);
  expect(live).toEqual([]);
  await page.locator("#view [data-live-on]").click();
  await expect(page.locator("#live-chip")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#alerts")).toContainText("Travaux à Flagey");
  await page.goto("https://halte-test.norlide.com/#");
  await page.locator("#live-chip").click();
  await expect(page.locator("#live-chip")).toHaveAttribute("aria-pressed", "false");
});

test("on the official site, live data is always on, for each network chosen", async ({ page }) => {
  const asked = await published(page, ["tec", "stib"]);
  await open(page, "#i");
  await expect(page.locator("#alerts")).toContainText("Travaux à Flagey");
  await expect(page.locator("#live-chip")).toBeHidden();
  expect(asked.filter(path => path.includes("/delijn/"))).toEqual([]);
});

test("without the relay of the other networks, the TEC stays live and they keep their timetables", async ({ page }) => {
  await published(page, ["tec", "stib"]);
  const asked: string[] = [];
  page.on("request", r => { if (/\/v[12]\//.test(r.url())) asked.push(new URL(r.url()).pathname); });
  await page.addInitScript(() => localStorage.setItem("letec.view", JSON.stringify({ c: [4.44, 50.41], z: 13 })));
  const live = { vehicles: [{ id: "rv:tec:V1", label: "", tripId: "x", startDate: TODAY, routeId: "gr:tec:x", lat: 50.41, lon: 4.44 }] };
  await page.route("**/v2/stib/**", route => route.fulfill({ status: 404, body: "" }));
  await open(page, "", live);
  await page.route("**/v2/tec/**", route => route.fulfill({ status: 500, body: "" })); // out of order: its own relay, then
  await page.reload();
  await expect(page.locator("#live")).toContainText("1 véhicule");
  expect(asked).toContain("/v1/tec/vehicle-position");
  await page.locator("#q").fill("flagey");
  await page.locator("#results a.row").first().click();
  await expect(page.locator("#deps a.dep").first().locator(".badge.net-stib")).toContainText("71");
});

test("the networks page: what each one weighs, one of them always on", async ({ page }) => {
  await published(page);
  await open(page);
  await page.locator("#networks-chip").click();
  const card = (name: string) => page.locator(".net-card").filter({ hasText: name });
  await expect(card("De Lijn")).toContainText("Position en direct des véhicules");
  await expect(card("De Lijn")).toContainText("1 lignes · arrêts : 1 ko");
  await expect(page.getByRole("checkbox", { name: "Afficher le réseau TEC" })).toBeChecked();
  await page.getByRole("checkbox", { name: "Afficher le réseau TEC" }).click();
  await expect(page.getByText("Au moins un réseau reste affiché.")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Afficher le réseau TEC" })).toBeChecked();
  const results = await new AxeBuilder({ page }).include("#view").analyze();
  expect(results.violations.map(v => `${v.id}: ${v.nodes.map(n => n.html).join(" ")}`)).toEqual([]);
  await page.getByRole("checkbox", { name: "Afficher le réseau De Lijn" }).click();
  await expect(card("De Lijn").getByRole("button", { name: /Toutes les lignes hors ligne/ })).toBeVisible();
  await card("De Lijn").getByRole("button", { name: /Toutes les lignes hors ligne/ }).click();
  await expect(page.getByRole("checkbox", { name: "Afficher le réseau De Lijn" })).toBeChecked();
});

test("the short address of a line of another network shows it, its trips and its disruptions", async ({ page }) => {
  await published(page);
  await open(page, "#delijn/1");
  await expect(page.locator("#view h2")).toContainText("Fiche horaire");
  await expect(page.locator(".badge.net-delijn").first()).toContainText("1");
  await expect(page.locator('#trip-chips [data-trip^="615-"]')).toHaveClass(/cancelled/);
  await page.locator("#line-alerts summary").first().click();
  await page.locator("#line-alerts details.alert summary").click();
  await expect(page.locator("#line-alerts")).toContainText("Arrêts concernés : Korenmarkt");
});

test("lines and disruptions, by network", async ({ page }) => {
  await published(page, ["tec", "stib", "delijn"]);
  await open(page, "#ln");
  const chips = page.locator("#net-chips");
  await expect(page.locator("#llist .badge")).toHaveCount(5);
  await chips.getByRole("button", { name: "De Lijn" }).click();
  await expect(page.locator("#llist .badge")).toHaveCount(1);
  await expect(page.locator("#llist")).toContainText("Oost-Vlaanderen");
  await page.goto("./#i");
  await expect(page.locator("#alerts")).toContainText("Travaux à Flagey");
  await page.locator("#net-chips").getByRole("button", { name: "De Lijn" }).click();
  await expect(page.locator("#alerts")).toContainText("Werken Korenmarkt");
  await expect(page.locator("#alerts")).not.toContainText("Flagey");
});

/** The 09:45 left 12 minutes late: on its way. */
const LATE = { t: T, u: [["2001_585", TODAY, 0, [[1, "101", -160, 720], [2, "102", 440, 720]]]] };
const lijn = (trips: { t: number }, vehicles: unknown[] = []) => ({ t: trips.t, tables: tables.lijnMap(trips, vehicles) });

test("De Lijn on the map: followed by its live delay, told apart from the timetable alone", async ({ page }) => {
  const asked = await published(page, ["delijn"]);
  await page.route("**/v2/delijn/vehicle-position", route => route.fulfill({ body: tablesOf([lijn(LATE)]) }));
  await page.addInitScript(() => localStorage.setItem("letec.view", JSON.stringify({ c: [3.716, 51.045], z: 13 })));
  await open(page);
  await expect(page.locator("#live")).toHaveText("1 véhicule suivi d’après son retard");
  await expect(page.locator("#vehicles-chip")).toHaveAttribute("title", /1 véhicule placé d’après son retard en direct/);
  expect(asked, "the times at every stop are for the pages that show them").not.toContain("/v2/delijn/trip-update");
});

test("De Lijn on the map: a vehicle that sends its position is live, and only what changed is asked for every 20 s", async ({ page }) => {
  await published(page, ["delijn"]);
  const states = [lijn(LATE, [["2001_585", TODAY, 51.045, 3.716, 5]]), lijn(LATE, [["2001_585", TODAY, 51.046, 3.717, 5]])], since: (string | null)[] = [];
  await page.route("**/v2/delijn/vehicle-position*", route => {
    since.push(new URL(route.request().url()).searchParams.get("since"));
    return route.fulfill({ body: tablesOf(states.slice(0, since.length), since.at(-1)) });
  });
  await page.addInitScript(() => localStorage.setItem("letec.view", JSON.stringify({ c: [3.716, 51.045], z: 15 })));
  await open(page);
  // Once, and not again from its delay.
  await expect(page.locator("#live")).toHaveText("1 véhicule en direct");
  await expect(page.locator("#vehicles-chip")).not.toHaveAttribute("title", /retard/);
  expect(since).toEqual([null]);
  // The clock of the page stands still, its timers do not: 21 s later, the next time the map is drawn.
  await page.clock.setFixedTime(new Date(NOW.getTime() + 21_000));
  await expect.poll(() => since, { timeout: 15_000 }).toEqual([null, "1"]);
  await expect(page.locator("#live")).toHaveText("1 véhicule en direct");
});

test("a favourite of a network turned off is said to be off, not gone", async ({ page }) => {
  await published(page);
  await page.addInitScript(() => localStorage.setItem("letec.favs", JSON.stringify([{ stopId: "stib:0010F", name: "Flagey" }])));
  await open(page, "#f");
  await expect(page.locator(".gone-favs")).toContainText("Le réseau STIB est désactivé");
});
