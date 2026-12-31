// The journey search leaves early the ways that cannot win. Checked here against a plain one that leaves none, on made-up
// networks drawn at random: same arrivals, and same ways on after a missed vehicle.
import assert from "node:assert/strict";
import { test } from "node:test";
import { distanceMeters, fullTripId, meta, route, setDataBase, stops } from "./data.ts";
import type { TripUpdate } from "./gtfsrt.ts";
import { MAX_TRANSFERS, placeFromPlace, search, walkMinutes } from "./planner.ts";
import { epochOf } from "./time.ts";

const DAY = "2026-12-07", STOPS = 24, LINES = 10, START = 480;
const random = (seed: number) => () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const deltas = (values: number[]) => values.map((v, i) => i ? v - values[i - 1] : v);

/** Lines of 4 to 8 stops among 24, some a short walk from each other, with irregular departures. */
function draw(seed: number) {
  const next = random(seed), pick = (n: number) => Math.floor(next() * n), all = Array.from({ length: STOPS }, (_, i) => i);
  const files: Record<string, unknown> = {}, routes: unknown[] = [], serving: string[][] = all.map(() => []);
  for (let line = 0; line < LINES; line++) {
    const path = [...all].sort(() => next() - 0.5).slice(0, 4 + pick(5)), id = `r${line}`;
    const gaps = path.slice(1).map(() => 2 + pick(9));
    const starts = [420 + pick(20)];
    while (starts.length < 16) starts.push(starts[starts.length - 1] + 8 + pick(35));
    for (const stop of path) serving[stop].push(id);
    routes.push([String(line), "", "000000", "FFFFFF", 3, id, `h${line}`]);
    files[`tec/h${line}.json`] = { g: [gaps, gaps.map(g => g + 1)], k: ["W"], p: [{ h: "", d: 0, s: deltas(path), k: [0, 16], n: starts.map((_, i) => i ? 1 : 100 * (line + 1)), t: deltas(starts), g: starts.map((_, i) => i % 2) }] };
  }
  const along = (step: number) => all.map(() => pick(9) * step);
  files["tec/s.json"] = { f: 0, id: all.map(i => `S${i}`), n: all.map(i => `Stop ${i}`), g: all.map(() => 0), q: [], y: deltas(along(300).map(y => 5040000 + y)), x: deltas(along(450).map(x => 440000 + x)), r: all, l: serving };
  files["tec/index-tec00000000.json"] = { trip: "gt:tec:", stop: "gs:tec:", route: "gr:tec:", edition: "$^", day0: DAY, services: { W: "1" }, routes, stops: ["s"], bundles: { routes: "b", stops: "b" } };
  files["version.json"] = { format: 2, v: "all", published: DAY, networks: [{ id: "tec", name: "tec", published: DAY, index: "tec00000000" }] };
  globalThis.fetch = (async (url: string) => { const file = files[String(url).slice("mem://".length)]; return file ? new Response(JSON.stringify(file)) : new Response("", { status: 404 }); }) as typeof fetch;
  setDataBase("mem://");
  return next;
}

/** Every trip as it runs. */
interface Trip { stops: number[]; times: number[] }
/** The earliest arrival at one stop with 1, 2, 3… vehicles, every trip tried from every stop. */
function plainly(trips: Trip[], near: (a: number) => [number, number][], origin: [number, number][], target: number, after: number): number[] {
  let ready = new Map(origin.map(([stop, walk]) => [stop, after + walk]));
  const out: number[] = [];
  for (let legs = 1; legs <= MAX_TRANSFERS + 1; legs++) {
    const arrival = new Map<number, number>(), then = new Map<number, number>();
    const sooner = (map: Map<number, number>, stop: number, at: number) => { if (at < (map.get(stop) ?? Infinity)) map.set(stop, at); };
    for (const { stops: path, times } of trips) {
      const board = path.findIndex((stop, i) => (ready.get(stop) ?? Infinity) <= times[i]);
      if (board >= 0) for (let i = board + 1; i < path.length; i++) sooner(arrival, path[i], times[i]);
    }
    out.push(Math.min(arrival.get(target) ?? Infinity, out.at(-1) ?? Infinity));
    for (const [stop, at] of arrival) { sooner(then, stop, at + 2); for (const [other, walk] of near(stop)) sooner(then, other, at + Math.max(2, walk)); }
    ready = then;
  }
  return out;
}

for (const live of [false, true]) test(`the search misses nothing that a plain one finds${live ? ", with vehicles late or cancelled" : ""}`, async () => {
  const clock = Date.now;
  Date.now = () => epochOf(DAY, START);
  let compared = 0, ways = 0;
  try {
    for (let seed = 1; seed <= 25; seed++) {
      const next = draw(seed), [m, s] = await Promise.all([meta(), stops()]);
      const trips: Trip[] = [], updates: TripUpdate[] = [];
      for (const r of m.routes) for (const pattern of (await route(r.index)).patterns) for (const trip of pattern.trips) {
        const drawn = live ? next() : 1, late = drawn < 0.5 ? Math.floor(next() * 40) : 0, canceled = drawn > 0.5 && drawn < 0.6;
        if (late || canceled) updates.push({ trip: { tripId: fullTripId(m, r, trip), startDate: "20261207", routeId: r.id, canceled }, delay: late * 60, stops: [] });
        if (!canceled) trips.push({ stops: [...pattern.stops], times: [...trip.times].map(t => t + late) });
      }
      const near = (a: number) => s.id.flatMap((_, b): [number, number][] => {
        const meters = distanceMeters(s.lat[a], s.lon[a], s.lat[b], s.lon[b]);
        return a !== b && meters <= 500 ? [[b, walkMinutes(meters)]] : [];
      });
      for (let i = 0; i < 6; i++) {
        const [a, b] = [Math.floor(next() * s.id.length), Math.floor(next() * s.id.length)];
        if (a === b || !s.routes[a].length || !s.routes[b].length) continue;
        const [from, to] = [await placeFromPlace(s.place[a]), await placeFromPlace(s.place[b])];
        if (from.stops.length !== 1 || to.stops.length !== 1) continue;
        const list = (await search(from, to, DAY, START, live ? { live: { tec: updates, buses: [] } } : {})).filter(j => j.legs.length);
        const best = plainly(trips, near, [[a, 0]], b, START), arrive = best[best.length - 1];
        // Ways with two hours at a stop, or over eight hours, are not shown.
        if (arrive < START + 120) {
          assert.equal(Math.min(...list.map(j => j.arrive)), arrive, `seed ${seed}, ${a} to ${b}`);
          compared++;
        }
        for (const j of list) {
          const first = j.legs[0].pattern.stops[j.legs[0].from], at = Math.ceil(j.depart + j.walkStart) + 1;
          const after = plainly(trips, near, [[first, 0], ...near(first)], b, at).map((x, n) => x - at <= 480 ? x + 3 * (n + 1) : Infinity);
          const least = Math.min(...after), legs = after.indexOf(least) + 1;
          assert.equal(j.back, least < Infinity ? least - 3 * legs : undefined, `seed ${seed}, way on from ${first} at ${at}`);
          ways++;
        }
      }
    }
  } finally { Date.now = clock; }
  assert.ok(compared > 40 && ways > 200, `enough to compare: ${compared} searches, ${ways} ways on`);
});
