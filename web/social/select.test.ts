// Choice of the disruptions of the morning post. Run with: npm test.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Alert } from "../src/gtfsrt.ts";
import { caption, selectMorning, shorten } from "./select.ts";

const AT = Date.parse("2026-12-30T05:00:00Z"); // 6:00 in Brussels
const FOREVER = "2199-12-31T23:00:00Z";
const s = (iso: string) => Date.parse(iso) / 1000;
const alert = (header: string, from: string, to: string, lines = 1, description = "Déviation."): Alert => ({
  id: header, header, description, url: "", stops: [], periods: [[s(from), s(to)]],
  routes: Array.from({ length: lines }, (_, i) => `gr:tec:C${String(i + 1).padStart(4, "0")}-2200${i % 10}`),
});
const cancel = (trip: string, route: string, line: string): Alert =>
  ({ ...alert("Annulations", "2026-12-29T23:00:00Z", "2026-12-30T22:59:00Z", 1, `Perturbation : Annulation voyage ${trip} - ligne ${line}`), routes: [route] });
const places = (list: Alert[], at = AT) => selectMorning(list, at).items.map(i => i.place);

test("old roadworks are left out however large, what starts now is kept", () => {
  assert.deepEqual(places([
    alert("Tournai | Travaux | Lignes 1 à 60", "2026-01-18T23:01:00Z", FOREVER, 60),
    alert("Amonines | Travaux | Ligne 11", "2026-12-29T23:01:00Z", FOREVER),
    alert("Hornu | Travaux | Ligne 12", "2026-12-28T23:01:00Z", FOREVER),
    alert("Ath | Travaux | Ligne 94", "2026-12-26T23:01:00Z", FOREVER),
  ]), ["Amonines", "Hornu"]);
});

test("only what is left of the day counts", () => {
  assert.deepEqual(places([
    alert("Hier | Fête | Ligne 1", "2026-12-29T12:00:00Z", "2026-12-29T22:00:00Z"),
    alert("Ce soir | Fête | Ligne 1", "2026-12-30T17:00:00Z", "2026-12-30T21:00:00Z"),
    alert("Demain | Fête | Ligne 1", "2026-12-31T06:00:00Z", "2026-12-31T09:00:00Z"),
  ]), ["Ce soir"]);
});

test("strikes come first for two weeks, weekly markets never, a festival in the snow is no storm", () => {
  const strike = alert("Réseau | Grève | Toutes les lignes", "2026-12-20T23:00:00Z", FOREVER);
  const found = selectMorning([
    alert("Mons | Cœur en Neige | City’R et O", "2026-12-30T12:00:00Z", "2026-12-30T22:00:00Z", 12),
    alert("Charleroi | Marché | Lignes 154 - 158", "2026-12-30T00:00:00Z", "2028-01-09T00:00:00Z", 4, "Déviées tous les dimanches jusque 16h00."),
    strike,
  ], AT);
  assert.deepEqual(found.items.map(i => [i.place, i.serious]), [["Réseau", true], ["Mons", false]]);
  assert.equal(places([strike], AT + 10 * 86_400_000).length, 0);
});

test("a market held every Thursday is left out, roadworks on given Thursdays are not", () => {
  assert.deepEqual(places([
    alert("Bertrix | Marché | Lignes 8 et 40", "2026-12-30T04:00:00Z", "2026-12-30T13:00:00Z", 12, "Déviation les jeudis de 6h00 à 15h00 sur les lignes 8 et 40."),
    alert("Verlaine | Travaux | Lignes 86 et 245", "2026-12-30T08:00:00Z", "2026-12-30T16:00:00Z", 2, "Déviés les jeudis 24 et 31 décembre de 9h à 17h."),
  ]), ["Verlaine"]);
});

test("roadworks announced line by line are one disruption, and what does not fit is counted", () => {
  const found = selectMorning([
    alert("Gembloux | Travaux | Lignes 77, 831 et 832", "2026-12-29T23:01:00Z", FOREVER, 3),
    { ...alert("Gembloux | Travaux | Ligne 71", "2026-12-29T23:01:00Z", FOREVER), routes: ["gr:tec:C0071-1"] },
    ...Array.from({ length: 6 }, (_, i) => alert(`Lieu ${i} | Travaux | Ligne 1`, "2026-12-29T23:01:00Z", FOREVER)),
  ], AT);
  assert.deepEqual([found.items[0].place, found.items[0].area, found.items[0].lines, found.items[0].lineCount], ["Gembloux", "Charleroi", "Lignes 77, 831, 832, 71", 4]);
  assert.equal(found.items.length, 5);
  assert.equal(found.more, 2);
});

test("cancelled trips: once each, by line and area", () => {
  const { cancelled } = selectMorning([
    cancel("22", "gr:tec:C0001-21650", "1"), cancel("22", "gr:tec:C0001-21651", "1"), cancel("23 et 24", "gr:tec:C0001-21650", "1"),
    cancel("22", "gr:tec:L0001-24000", "1"),
  ], AT);
  assert.deepEqual(cancelled, { total: 4, lines: [{ line: "1", area: "Charleroi", trips: 3 }, { line: "1", area: "Liège", trips: 1 }] });
});

test("a calm morning is not published", () => {
  const small = alert("Amonines | Travaux | Ligne 11", "2026-12-29T23:01:00Z", FOREVER);
  assert.equal(selectMorning([], AT).publish, false);
  assert.equal(selectMorning([small], AT).publish, false);
  assert.equal(selectMorning([small, alert("Mons | Travaux | Lignes 1, 2 et 3", "2026-12-29T23:01:00Z", FOREVER, 3)], AT).publish, true);
  assert.equal(selectMorning(Array.from({ length: 20 }, (_, i) => cancel(String(i + 1), "gr:tec:C0001-1", "1")), AT).publish, true);
});

test("hours and days are Belgian, and an end at midnight is the day before", () => {
  const when = (from: string, to: string, at = AT) => selectMorning([alert("A | B | Ligne 1", from, to)], at).items[0].when;
  assert.equal(when("2026-12-30T06:00:00Z", "2026-12-30T09:30:00Z"), "Aujourd’hui, de 7h à 10h30");
  assert.equal(when("2026-12-30T12:00:00Z", "2026-12-30T22:00:00Z"), "Aujourd’hui, de 13h à 23h");
  assert.equal(when("2026-12-29T23:00:00Z", "2026-12-30T22:59:00Z"), "Aujourd’hui");
  assert.equal(when("2026-12-28T23:00:00Z", "2026-12-30T22:59:00Z"), "Dernier jour");
  assert.equal(when("2026-12-28T23:00:00Z", "2026-12-31T23:00:00Z"), "Jusqu’au 31 décembre");
  assert.equal(when("2026-12-28T23:00:00Z", FOREVER), "Depuis le 29 décembre, durée indéterminée");
  assert.equal(when("2027-07-01T05:00:00Z", "2027-07-01T08:00:00Z", Date.parse("2027-07-01T04:00:00Z")), "Aujourd’hui, de 7h à 10h");
});

test("the caption fits Instagram and says it is unofficial", () => {
  const long = "Une phrase plutôt longue sur la déviation. ".repeat(60);
  const text = caption(selectMorning(Array.from({ length: 9 }, (_, i) => alert(`Lieu ${i} | Travaux | Lignes 1, 2 et 3`, "2026-12-29T23:01:00Z", FOREVER, 3, long)), AT), "halte.norlide.com");
  assert.ok(text.length <= 2200, String(text.length));
  assert.match(text, /mercredi 30 décembre/);
  assert.match(text, /non officiel/);
  assert.equal(shorten("Un deux trois quatre", 12), "Un deux…");
});

test("on Facebook the address can be tapped, and there is no bio", () => {
  const morning = selectMorning([alert("Mons | Travaux | Ligne 1", "2026-12-29T23:01:00Z", FOREVER)], AT);
  const text = caption(morning, "https://halte.norlide.com/", "facebook");
  assert.match(text, /en direct : https:\/\/halte\.norlide\.com\/\n/);
  assert.doesNotMatch(text, /bio/);
  assert.match(caption(morning, "halte.norlide.com"), /lien dans la bio/);
  // Both start alike: the first line is how today's post is recognised.
  assert.equal(text.split("\n")[0], caption(morning, "halte.norlide.com").split("\n")[0]);
});
