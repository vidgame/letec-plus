import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { lineLook, METRO_SIGN, routeColour, STIB_METRO, TRAM, vehicleColour } from "./palette.ts";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
const light = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: string, b: string) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("the M of a badge has the colour of the map, and can be read on it", () => {
  for (const [line, { own, ink }] of Object.entries(STIB_METRO)) {
    assert.ok(css.includes(`.stib-metro-${line} .plate { background: ${own}; fill: ${ink}; }`), `line ${line}`);
    assert.ok(contrast(own, ink) >= 4.5, `line ${line}: ${contrast(own, ink).toFixed(1)}`);
  }
  assert.ok(css.includes(`background: ${METRO_SIGN}; fill: #ffffff;`));
});

test("the numbers can be read on their pale ground, light and dark", () => {
  const all = [...css.matchAll(/--([\w-]+): (#[0-9a-f]{6}); --\1-ink: (#[0-9a-f]{6});/g)]
  for (const name of ["stib", "lijn", "tram", "m-tec", "m1", "m2", "m5", "m6"]) {
    const found = all.filter(m => m[1] === name);
    assert.equal(found.length, 2, `${name}: light and dark`);
    for (const [, , ground, ink] of found) assert.ok(contrast(ground, ink) >= 5.5, `${name} ${ground}: ${contrast(ground, ink).toFixed(1)}`);
  }
});

test("only the metro of Brussels has a colour for each line", () => {
  assert.equal(lineLook("stib", "metro", "5"), "stib-metro-5");
  assert.equal(lineLook("stib", "metro", "3"), "stib-metro"); // a line to come: drawn, without a colour of its own
  assert.equal(lineLook("stib", "bus", "5"), "stib-bus");
  assert.equal(lineLook("tec", "metro", "M2"), "tec-metro");
  assert.equal(vehicleColour("stib", "tram", "5"), TRAM);
  assert.equal(vehicleColour("delijn", "tram", "1"), TRAM);
  assert.equal(routeColour("tec", "bus", "1"), undefined);
});
