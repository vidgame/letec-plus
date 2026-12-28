// A view left before its data arrived must not come back over the one opened since: neither its panel, nor its address.
import { expect, test, type Page } from "@playwright/test";
import { NOW, open } from "./helpers.ts";

/** Holds the answers to the timetable files matching `url`: `asked` once one is requested, `release` to let them go. */
async function hold(page: Page, url: RegExp) {
  let release!: () => void, seen!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  const asked = new Promise<void>(resolve => { seen = resolve; });
  await page.route(url, async route => { seen(); await released; await route.continue(); });
  return {
    asked,
    /** Lets the answers go, and leaves the view that waited for them the time to (wrongly) draw itself. */
    async release() {
      const answered = page.waitForResponse(url);
      release();
      await (await answered).finished();
      await page.waitForTimeout(300);
    },
  };
}
const go = (page: Page, hash: string) => page.evaluate(to => { location.hash = to; }, hash);

const TIMETABLE = /\/data\/[^/]+\/r\//, STOPS = /\/data\/[^/]+\/stops\.json/, META = /\/data\/[^/]+\/meta\.json/;
const DAY = NOW.toISOString().slice(0, 10);

test.beforeEach(async ({ page }) => {
  page.on("pageerror", error => { throw error; });
});

for (const slow of ["#l/2/a", "#l/2/0", "#l/2", `#t/2/2/52-1-1000-W/${DAY}/0`]) {
  test(`${slow}, left before its timetable arrives, does not replace "À proximité"`, async ({ page }) => {
    const timetables = await hold(page, TIMETABLE);
    await open(page, "#ln");
    await expect(page.locator("#view #llist a").first()).toBeVisible();
    await go(page, slow);
    await timetables.asked;
    await go(page, "#n");
    await expect(page.locator("#view #nearby")).toBeVisible();
    await timetables.release();
    await expect(page.locator("#view #nearby")).toBeVisible();
    await expect(page).toHaveURL(/#n$/);
  });
}

for (const [slow, file] of [["#p/0", STOPS], ["#j", STOPS], ["#j/4/6", STOPS], ["#m/50.41/4.44", STOPS], ["#f", STOPS], ["#s", STOPS], ["#n", STOPS],
  ["#o", META], ["#ln", META], ["#l/2", META]] as const) {
  test(`${slow}, left before the stops or lines arrive, does not replace the page opened since`, async ({ page }) => {
    const files = await hold(page, file);
    await open(page, "#a");
    await expect(page.locator("#view h2")).toContainText("Version");
    await go(page, slow);
    await expect(page).not.toHaveURL(/#a$/);
    await files.asked;
    await go(page, "#a");
    await files.release();
    await expect(page.locator("#view h2")).toContainText("Version");
    await expect(page).toHaveURL(/#a$/);
  });
}
