// Memory: a view left must not stay in memory. Listeners a view puts on the document or the map, when it is left by
// the keyboard or the browser's history, used to keep every visit of the itinerary planner and of "À proximité".
import { expect, test } from "@playwright/test";
import { open } from "./helpers.ts";

test("views left by the history do not pile up in memory", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Chromium's counters, measured once");
  test.setTimeout(120_000);
  await open(page, "", {});
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const counts = async () => {
    // Measured on the bare map, the same page each time, once a view still loading has had time to finish.
    await page.evaluate(() => { location.hash = "#"; });
    await expect(page.locator("body.home")).toBeAttached();
    await page.waitForTimeout(500);
    await cdp.send("HeapProfiler.collectGarbage");
    const { metrics } = await cdp.send("Performance.getMetrics");
    const value = (name: string) => metrics.find(m => m.name === name)!.value;
    return { nodes: value("Nodes") };
  };
  const tour = async () => {
    for (const [view, drawn] of [["#j/4/6", ".route-form"], ["#n", "#nearby"], ["#p/0", "h2"], ["#l/2/a", "h2"]]) {
      await page.evaluate(hash => { location.hash = hash; }, view);
      await expect(page.locator(`#view ${drawn}`)).toBeVisible({ timeout: 15_000 });
    }
  };
  await tour();
  await tour();
  const before = await counts();
  for (let i = 0; i < 10; i++) await tour();
  const after = await counts();
  // Ten more visits of each view: the same nodes, where each lost planner kept more than a hundred. (The count of
  // listeners moves by a few dozen with the map's own timers: not a measure.)
  expect(after.nodes - before.nodes, JSON.stringify({ before, after })).toBeLessThan(100);
});
