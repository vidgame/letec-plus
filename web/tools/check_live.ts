// Are the live feeds still what the app expects? Asks each one once and says what it holds; run it when something looks
// wrong on the map, or when a network announces a change (docs/temps-reel.md, « Si une API change »). From web/:
//   node --experimental-strip-types tools/check_live.ts [https://halte-test.norlide.com]
// It needs no key and changes nothing. It ends with an error when a check fails.
import { gzipSync } from "node:zlib";
import * as feeds from "../../server/networks/feeds.mjs";
import * as tables from "../../server/networks/tables.mjs";
import { decodeFeed, type Feed } from "../src/gtfsrt.ts";
import { RELAY } from "../src/relay.ts";
import * as read from "../src/tables.ts";

const site = (process.argv[2] ?? "https://halte-test.norlide.com").replace(/\/$/, ""), now = Math.floor(Date.now() / 1000);
let failed = 0;
const say = (ok: boolean, name: string, text: string) => { if (!ok) failed++; console.log(`${ok ? "ok     " : "PROBLEM"} ${name.padEnd(28)} ${text}`); };
const kb = (x: string | Uint8Array) => `${(gzipSync(x).length / 1024).toFixed(0)} KB`;
const age = (t: number) => `${Math.round(now - t)} s old`;
/** The relays space their calls and say when to come back: that is not a problem. */
const get = async (url: string, tries = 4): Promise<Response> => {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000) }), wait = Number(r.headers.get("Retry-After"));
  if (r.ok) return r;
  if (tries > 1 && wait > 0 && wait <= 30) { await new Promise(resolve => setTimeout(resolve, wait * 1000 + 300)); return get(url, tries - 1); }
  throw new Error(`answers ${r.status}${wait ? `, retry in ${wait} s` : ""}`);
};

// 1. The TEC's own feeds, and whether the tables made from them say the same.
const trips = (f: Feed) => new Map(f.tripUpdates.map(u => [`${u.trip.tripId}|${u.trip.startDate}`, JSON.stringify([u.trip.canceled, u.trip.canceled ? [] : u.stops.map(s => [s.sequence, s.stopId, s.skipped, s.noData, (s.departure ?? s.arrival)?.delay])])]));
const buses = (f: Feed) => new Map(f.vehicles.map(v => [v.id, JSON.stringify([v.trip.tripId, v.trip.startDate, v.trip.routeId, v.timestamp, v.stopSequence, Math.round(v.lat * 1e5), Math.round(v.lon * 1e5)])]));
const works = (f: Feed) => new Map(f.alerts.filter(a => a.periods.some(([from, to]) => from <= now && (!to || to >= now))).map(a => [a.id, JSON.stringify([a.header, a.description, a.routes, a.stops])]));
const TEC = [["vehicle-position", feeds.tecVehicles, tables.tecVehicles, read.tecVehicles, buses], ["trip-update", feeds.tecTrips, tables.tecTrips, read.tecTrips, trips], ["alert", feeds.tecAlerts, tables.notices, read.tecAlerts, works]] as const;
for (const [name, make, put, back, content] of TEC) {
  try {
    const bytes = new Uint8Array(await (await get(`${RELAY}/v1/tec/${name}`)).arrayBuffer()), reading = make(bytes, now);
    const states = new tables.States();
    states.add(reading.t, put(reading));
    const text = states.answer(undefined), own = content(decodeFeed(bytes)), ours = content(back(read.readTables(JSON.parse(text))));
    // Two trips under one name: the app keeps the newest, wherever it comes in the feed.
    const wrong = [...own].filter(([key, x]) => ours.get(key) !== x).length;
    say(wrong <= own.size / 100, `TEC ${name}`, `${own.size} entries, ${wrong} different in the tables, ${age(reading.t)}, ${kb(bytes)} → ${kb(text)}`);
  } catch (error) { say(false, `TEC ${name}`, (error as Error).message); }
}

// 2. What the site's relay sends, read as the app does.
const SENT = { "tec/vehicle-position": read.tecVehicles, "tec/trip-update": read.tecTrips, "tec/alert": read.tecAlerts, "stib/vehicle-position": read.stibVehicles, "stib/trip-update": read.stibTimes, "stib/alert": read.notices,
  "delijn/vehicle-position": read.lijnMap, "delijn/trip-update": read.lijnTrips, "delijn/alert": read.notices };
for (const [name, back] of Object.entries(SENT)) {
  try {
    const text = await (await get(`${site}/v2/${name}`)).text(), sent = read.readTables(JSON.parse(text));
    back(sent);
    say(name.endsWith("alert") || now - sent.t < 300, `site ${name}`, `${Object.entries(sent.tables).map(([table, rows]) => `${table}: ${rows.length}`).join(", ")}, ${age(sent.t)}, ${kb(text)}`);
  } catch (error) { say(false, `site ${name}`, (error as Error).message); }
}
try { console.log(`\n${site}/v1/status\n${JSON.stringify(await (await get(`${site}/v1/status`)).json(), null, 1)}`); } catch (error) { say(false, "site /v1/status", (error as Error).message); }
process.exitCode = failed ? 1 : 0;
