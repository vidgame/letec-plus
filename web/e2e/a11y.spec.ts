// Accessibility: axe-core on every main view, light and dark. Serious and critical problems fail the test.
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { open } from "./helpers.ts";

const VIEWS = ["", "#p/0", "#l/0", "#ln", "#i", "#f", "#o", "#a", "#j/4/6", "#n"];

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
      for (const v of violations.filter(v => v.impact === "serious" || v.impact === "critical"))
        found.push(`${view || "#"} ${v.id}: ${v.help}\n    ${v.nodes.slice(0, 4).map(n => n.target.join(" ") + " — " + n.failureSummary?.split("\n").slice(1, 2).join("")).join("\n    ")}`);
    }
    expect(found, found.join("\n")).toEqual([]);
  });
}
