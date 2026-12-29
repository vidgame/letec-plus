// The app's texts in its three languages (src/words.ts). A missing translation does not compile; here, the rest.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { tr, trn } from "./i18n.ts";
import { WORDS } from "./words.ts";

const entries = Object.entries(WORDS) as [string, [string, string]][];

test("each translation has the values of the French text, and French typography stays French", () => {
  const values = (text: string) => (text.match(/\{\d\}/g) ?? []).sort().join();
  for (const [french, translations] of entries) for (const text of translations) {
    assert.equal(values(text), values(french), french);
    assert.ok(text.trim() && !/[«»]| [:;?!]/.test(text), text);
    assert.deepEqual([/^\s/.test(text), /\s$/.test(text)], [/^\s/.test(french), /\s$/.test(french)], french);
  }
});

test("no translation is left without a use", () => {
  const code = [...readdirSync("src").filter(f => /\.ts$/.test(f) && !/words|test/.test(f)).map(f => `src/${f}`), "index.html", "public/manifest.webmanifest"]
    .map(f => readFileSync(f, "utf8")).join("\n");
  assert.deepEqual(entries.map(([french]) => french).filter(french => !code.includes(french)), []);
});

test("without a page, the texts are French, with their values and plurals", () => {
  assert.equal(tr("Vers {0}", "Mons $& {1}"), "Vers Mons $& {1}");
  assert.equal(trn(0, "{0} arrêt", "{0} arrêts"), "0 arrêt");
  assert.equal(trn(2, "{0} arrêt", "{0} arrêts"), "2 arrêts");
});
