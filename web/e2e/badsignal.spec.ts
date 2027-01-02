// Old phones and bad signals: a browser that is no longer updated, a script that takes its time, a connection gone silent.
import { test, expect, type BrowserContext } from "@playwright/test";
import { answerOutside, NOW, open } from "./helpers.ts";

test("the last browser of Android 5 (Chrome 95) shows departures, lines and journeys", async ({ page }) => {
  // Newer than that browser. (tsconfig.json also keeps those of ES2023 and later out of the code.)
  const strip = `for (const list of [Array.prototype, Object.getPrototypeOf(Int8Array.prototype)])
    for (const name of ["findLast", "findLastIndex", "toReversed", "toSorted", "toSpliced", "with"]) delete list[name];
    delete Object.groupBy; delete Map.groupBy; delete Promise.withResolvers; delete Array.fromAsync;\n`;
  await page.addInitScript(strip);
  let worker = false;
  await page.route(/planner\.worker/, async route => {
    const response = await route.fetch();
    worker = true;
    await route.fulfill({ response, body: strip + await response.text() });
  });
  await open(page, "#p/0");
  await expect(page.locator("#deps a.dep").first()).toContainText("10:00");
  await page.goto("./#ln");
  await page.locator("#view").getByRole("link", { name: /Ligne 52/ }).click();
  await expect(page.locator("#view h2")).toContainText("Fiche horaire");
  await page.goto("./#j/4/6");
  await expect(page.locator("#view details.journey").first()).toBeVisible();
  expect(worker).toBe(true);
});

test("a search typed before the script is there is answered once it is", async ({ page }) => {
  let arrive = () => {};
  const script = new Promise<void>(resolve => { arrive = resolve; });
  await page.route(/assets\/index-.*\.js$/, async route => { await script; await route.continue(); });
  await page.clock.setFixedTime(NOW);
  await answerOutside(page);
  await page.goto("./", { waitUntil: "commit" });
  await page.locator("#q").fill("gare du sud");
  arrive();
  await expect(page.locator("#results").getByRole("link", { name: /CHARLEROI Gare du Sud/ }).first()).toBeVisible();
});

test("a connection gone silent: the page says so, and tries again when asked", async ({ page }) => {
  // With the data saver on, the lines are only downloaded when a stop needs them, or the map for its vehicles (the metro).
  await page.addInitScript(() => { Object.defineProperty(navigator, "connection", { value: { saveData: true } }); localStorage.setItem("letec.vehicles", "true"); });
  await page.clock.install({ time: NOW });
  await answerOutside(page);
  await page.goto("./#ln");
  await expect(page.locator("#view").getByRole("link", { name: /Ligne 52/ })).toBeVisible();
  let asked = 0;
  const lines = /\/data\/tec\/(routes-)?[0-9a-f]{12}\.(bin|json)$/;
  await page.route(lines, () => { asked++; }); // never answered
  await page.goto("./#p/0");
  await expect(page.locator("#deps")).toContainText("Chargement des horaires");
  // Both files, before the clock moves: one asked for later would have its three minutes still to wait.
  await expect.poll(() => asked).toBe(2);
  // Said after a while; asked again by hand, then given up after a long silence.
  const notice = page.getByRole("status").filter({ hasText: "La connexion est lente ou ne répond plus." });
  await expect(notice).toHaveCount(0);
  await page.clock.fastForward(16_000);
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Réessayer" }).click();
  await expect.poll(() => asked).toBe(4);
  await page.clock.fastForward(185_000);
  await expect(page.locator("#view")).toContainText("Impossible de charger les horaires.");
  await expect(notice).toHaveCount(0);
  // More than three minutes have gone by: the 10:10 comes first.
  await page.unroute(lines);
  await page.getByRole("button", { name: "Réessayer" }).click();
  await expect(page.locator("#deps a.dep").first()).toContainText("10:10");
});

test.describe("with the service worker", () => {
  test.use({ serviceWorkers: "allow" });

  test("a connection silent from the start: what is on the device is shown", async ({ page, context }) => {
    // The same worker, less patient.
    await context.route("**/sw.js", async route => {
      const response = await route.fetch(), text = await response.text(), hasty = text.replace("PATIENCE_MS = 10_000", "PATIENCE_MS = 500");
      expect(hasty).not.toBe(text);
      await route.fulfill({ response, body: hasty });
    });
    await answerOutside(context);
    await page.goto("./#p/0");
    await expect(page.locator("#view .title")).toHaveText("CHARLEROI Gare du Sud");
    await expect.poll(() => page.evaluate(() => localStorage.getItem("letec.offline")), { timeout: 15_000 }).not.toBeNull();
    await page.clock.setFixedTime(NOW);
    let silent = 0;
    await context.route(url => url.port === "4190" && !url.pathname.endsWith("/sw.js"), () => { silent++; });
    await page.reload();
    await expect(page.locator("#deps a.dep").first()).toContainText("10:00");
    expect(silent).toBeGreaterThan(0);
  });
});

/** Calls `each` before every answer that holds lines: one (the map asks for the metro by itself), or the whole network.
 *  Files of stops are named alike. */
const onLines = (context: BrowserContext, each: (name: string) => Promise<void> | void) =>
  context.route(/\/data\/tec\/(routes-)?[0-9a-f]{12}\.(bin|json)$/, async route => {
    const url = route.request().url(), response = await route.fetch();
    if (url.includes("/routes-") || "p" in await response.json()) await each(url.includes("/routes-") ? "network" : "line");
    await route.fulfill({ response });
  });

test("the lines of a journey come while the live data is still awaited", async ({ page, context }) => {
  // With the data saver on, nothing but the search asks for lines.
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  await page.clock.setFixedTime(NOW);
  await answerOutside(page);
  let answer = () => {};
  const live = new Promise<void>(resolve => { answer = resolve; });
  await page.route("**/v2/tec/trip-update*", async route => { await live; await route.fallback(); });
  const asked: string[] = [];
  await onLines(context, name => { asked.push(name); });
  await page.goto("./#j/4/6");
  await expect.poll(() => asked, { timeout: 3000 }).toContain("network");
  await expect(page.locator("#view details.journey")).toHaveCount(0);
  answer();
  await expect(page.locator("#view details.journey").first()).toBeVisible();
});

test("the whole network, in the background, waits for the end of a search", async ({ page, context }) => {
  await page.clock.setFixedTime(NOW);
  await answerOutside(page);
  let answer = () => {};
  const live = new Promise<void>(resolve => { answer = resolve; }), from: string[] = [];
  await page.route("**/v2/tec/trip-update*", async route => { await live; await route.fallback(); });
  // What the page itself asks for: the search has its own worker.
  await page.addInitScript(() => { const get = window.fetch; window.fetch = (...a) => { if (String(a[0]).includes("/data/")) console.log("asked by the page"); return get(...a); }; });
  page.on("console", m => { if (m.text() === "asked by the page") from.push(m.text()); });
  await page.goto("./#j/4/6");
  await expect(page.locator("#view")).toContainText("Calcul");
  await page.waitForTimeout(2500);
  const before = from.length;
  answer();
  await expect(page.locator("#view details.journey").first()).toBeVisible();
  // Had it come before, nothing would be left to ask for.
  await expect.poll(() => from.length).toBeGreaterThan(before);
});

test("a journey waits for the whole network already on its way, rather than asking for its lines again", async ({ page, context }) => {
  await page.clock.setFixedTime(NOW);
  await answerOutside(page);
  const asked: string[] = [];
  let arrive = () => {};
  const there = new Promise<void>(resolve => { arrive = resolve; });
  await onLines(context, name => { asked.push(name); return there; });
  await page.goto("./");
  await expect.poll(() => asked).toContain("network");
  asked.length = 0;
  await page.goto("./#j/4/6");
  await expect(page.locator("#view")).toContainText("Calcul");
  await page.waitForTimeout(1000);
  arrive();
  await expect(page.locator("#view details.journey").first()).toBeVisible();
  expect(asked).toEqual([]);
});
