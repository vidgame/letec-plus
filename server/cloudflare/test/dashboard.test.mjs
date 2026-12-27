// Administration page of the Worker: totals of the day, settings in the form, and data embedded safely in the script.
import assert from "node:assert/strict";
import { test } from "node:test";
import { APP_NAME, dashboard } from "../dashboard.mjs";

const settings = {
  enabled: true, api_key: "secret-key-should-not-appear", max_calls_per_minute: 4, min_interval_seconds: 5,
  cache_ttl_seconds: 30, alert_cache_seconds: 600, collect_delays: true, delay_collect_seconds: 300, delay_history_days: 10,
};
const dates = ["2026-12-11", "2026-12-12"];
const rows = [
  { date: "2026-12-12", feed: "trip-update", metric: "upstream_calls", total: 1200 },
  { date: "2026-12-12", feed: "alert", metric: "upstream_calls", total: 34 },
  { date: "2026-12-11", feed: "alert", metric: "upstream_calls", total: 999 },
  { date: "2026-12-12", feed: "alert", metric: "cache_hits", total: 7 },
];

test("today's totals add every feed and ignore earlier days", () => {
  const html = dashboard(settings, dates, rows, "n0nce");
  const totals = [...html.matchAll(/<div class="stat"><span>[^<]+<\/span><strong>([^<]+)<\/strong>/g)].map(m => m[1]);
  assert.equal(totals.length, 4);
  assert.equal(totals[0].replace(/\D/g, ""), "1234");
  assert.equal(totals[1], "7");
  assert.equal(totals[2], "0");
  assert.match(html, /Activité du 12\/12/);
});

test("the key is never shown and every script and style carries the nonce", () => {
  const html = dashboard(settings, dates, rows, "n0nce");
  assert.ok(!html.includes("secret-key-should-not-appear"));
  assert.match(html, /Clé configurée/);
  for (const tag of html.match(/<(script|style)\b[^>]*>/g)) assert.match(tag, /nonce="n0nce"/, tag);
});

test("data cannot close the script element", () => {
  const evil = [{ date: "2026-12-12", feed: "</script><script>alert(1)</script>", metric: "cache_hits", total: 1 }];
  const html = dashboard(settings, dates, evil, "n");
  assert.equal(html.match(/<\/script>/g).length, 1, "only the page's own closing tag");
  assert.ok(html.includes("\\u003c/script>"));
});

test("badge and form follow the settings", () => {
  assert.match(dashboard({ ...settings, api_key: "" }, dates, [], "n"), /Accès public/);
  const off = dashboard({ ...settings, enabled: false, collect_delays: false }, dates, [], "n");
  assert.match(off, /Flux suspendus/);
  assert.ok(!/name="enabled" checked/.test(off));
  assert.ok(!/name="collect_delays" checked/.test(off));
  assert.match(off, /Aucune course enregistrée\./);
  const on = dashboard(settings, dates, [], "n");
  assert.match(on, /name="enabled" checked/);
  assert.match(on, /name="max_calls_per_minute" type="number" value="4" min="1" max="600"/);
  assert.match(on, /name="delay_history_days" type="number" value="10" min="1" max="14"/);
});

test("delay collection status is summarised", () => {
  const html = dashboard(settings, dates, [], "n", { trips: 15000, days: 3, first: "2026-12-10", last: "2026-12-12", inMemory: 42, lastSnapshot: 1_800_000_000 });
  assert.match(html, /courses sur 3 jour\(s\) \(2026-12-10 → 2026-12-12\), 42 en cours\./);
  assert.match(html, /Dernier instantané : 2027-01-15 08:00 UTC/);
  for (const bad of ["undefined", "NaN"]) assert.ok(!html.includes(bad), bad);
});

test("the page shows the name of the app", () => {
  const html = dashboard(settings, dates, rows, "n");
  assert.ok(html.includes(`<title>Administration · ${APP_NAME}</title>`));
  assert.match(html, new RegExp(`<div class="brand"><svg class="logo".*</svg> ${APP_NAME}</div>`));
});
