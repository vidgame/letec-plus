import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { lineLook, METRO_SIGN, routeColour, STIB_METRO, TRAM, vehicleColour } from "./palette.ts";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
const light = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: string, b: string) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("the badges have the colours of the map, and their numbers can be read", () => {
  for (const [line, { own, ink }] of Object.entries(STIB_METRO)) {
    assert.ok(css.includes(`.badge.stib-metro-${line} { background: ${own}; color: ${ink}; }`), `line ${line}`);
    assert.ok(contrast(own, ink) >= 4.5, `line ${line}: ${contrast(own, ink).toFixed(1)}`);
  }
  assert.ok(css.includes(`background: ${METRO_SIGN}; fill: #ffffff;`) && css.includes(`.plate.tram { background: ${TRAM}; }`));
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
