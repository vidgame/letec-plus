// Reads the live data of the site's relay: tables sent whole once, then only what changed (docs/temps-reel.md says how;
// server/networks/tables.mjs writes them). Here they become what each network's own feed would have given, so that the
// rest of the app knows nothing of them. No network access (realtime.ts asks the relay).
import type { Alert, Feed, StopTimeUpdate, TripUpdate, Vehicle } from "./gtfsrt.ts";
import { LANG } from "./i18n.ts";
import type { LijnPlaces, LijnTrips, Notices, StibVehicles, StibWaiting } from "./live.ts";

type Cell = number | string | null;
/** [key, value, …], in the order of the keys. */
export type Row = [key: string, ...cells: Cell[]];
interface Whole { k?: string[]; c?: Cell[][] }
interface Changes extends Whole { g?: number[]; d?: (number | string | [Cell])[][] }
export interface TablesAnswer { id: number; t: number; since?: number; all?: Record<string, Whole>; new?: Record<string, Changes> }
export interface Tables { id: number; t: number; tables: Record<string, Row[]> }

const rowsOf = ({ k = [], c = [] }: Whole): Row[] => k.map((key, i) => [key, ...c.map(column => column[i])]);
const byKey = (a: Row, b: Row) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;

function changed(old: Row[], { g, d, k, c }: Changes): Row[] {
  const gone = new Set(g), kept = g ? old.filter((_, i) => !gone.has(i)) : old;
  // A number is a difference, 0 for no change; anything else is the value itself.
  const rows = d ? kept.map((row, i): Row => d.some(column => (column[i] ?? 0) !== 0) ? [row[0], ...row.slice(1).map((cell, j) => {
    const x = d[j]?.[i] ?? 0;
    return x === 0 ? cell : typeof x === "number" ? (cell as number) + x : typeof x === "string" ? x : x[0];
  })] : row) : kept;
  return k ? [...rows, ...rowsOf({ k, c })].sort(byKey) : rows;
}

/** The tables after this answer, from those before. Throws when they do not follow each other: they are then asked for whole. */
export function readTables(a: TablesAnswer, before?: Tables): Tables {
  if (typeof a?.id !== "number" || typeof a.t !== "number") throw new Error("not tables");
  const each = <T>(tables: Record<string, T>, make: (x: T, name: string) => Row[]) => Object.fromEntries(Object.entries(tables).map(([name, x]) => [name, make(x, name)]));
  if (a.all) return { id: a.id, t: a.t, tables: each(a.all, rowsOf) };
  if (!before || a.since !== before.id) throw new Error("changes to other tables");
  return { id: a.id, t: a.t, tables: a.new ? each(a.new, (x, name) => changed(before.tables[name] ?? [], x)) : before.tables };
}

// ---------- TEC ----------
const trip = (named: string, routeId = "", canceled = false) => { const [id, startDate] = named.split("|"); return { tripId: `gt:tec:${id}`, startDate, routeId, canceled }; };
const feed = (t: number, own: Partial<Feed>): Feed => ({ timestamp: t, tripUpdates: [], vehicles: [], alerts: [], ...own });

export const tecVehicles = ({ t, tables: { v } }: Tables): Feed => feed(t, { vehicles: (v as [string, string, string, number, number, number, number | null][])
  .map(([id, named, line, lat, lon, at, next]): Vehicle => ({ id: `rv:tec:${id}`, label: "", trip: trip(named, `gr:tec:${line}`), lat: lat / 1e5, lon: lon / 1e5,
    ...(at ? { timestamp: at } : {}), ...(next === null ? {} : { stopSequence: next }) })) });

/** "3n 5:4 1s": three stops without data, five 4 minutes late, one not served (tecRuns in server/networks/feeds.mjs). */
export function tecUpdate(named: string, runs: string, list = ""): TripUpdate {
  const stops: StopTimeUpdate[] = [], update: TripUpdate = { trip: trip(named, "", runs === "c"), stops };
  if (runs === "c") return update;
  const ids = list ? list.split(" ") : [];
  let sequence = 1;
  for (const run of runs ? runs.split(" ") : []) {
    if (run[0] === "@") { sequence = +run.slice(1); continue; }
    if (run[0] === "d") { update.delay = Math.round(+run.slice(1) * 60); continue; }
    const [, length, kind, minutes] = /^(\d+)([ns?:])(.*)$/.exec(run) ?? [];
    if (!length) throw new Error(`run "${run}"`);
    for (let i = +length; i > 0; i--) stops.push({ sequence: sequence++, stopId: ids[stops.length] ? `gs:tec:${ids[stops.length]}` : "", skipped: kind === "s", noData: kind === "n", ...(kind === ":" ? { departure: { delay: Math.round(+minutes * 60) } } : {}) });
  }
  return update;
}
/** The trips read last: most are the same 30 s later. */
let read = new Map<string, { runs: string; name: string; update: TripUpdate }>();
export function tecTrips({ t, tables: { u, s } }: Tables): Feed {
  const next: typeof read = new Map(), lists = new Map((s as [string, string][]).map(([list, name]) => [name, list]));
  for (const [named, runs, name] of u as [string, string, string][]) {
    const known = read.get(named);
    next.set(named, known?.runs === runs && known.name === name ? known : { runs, name, update: tecUpdate(named, runs, lists.get(name)) });
  }
  read = next;
  return feed(t, { tripUpdates: [...next.values()].map(x => x.update) });
}

export const tecAlerts = ({ t, tables: { a } }: Tables): Feed => feed(t, { alerts: inOrder(a).map(([id, , text]): Alert => {
  const x = JSON.parse(text as string) as Notices["a"][number] & { p: [number, number][] }, say = (said?: Partial<Record<string, string>>) => said?.[LANG] ?? said?.fr ?? Object.values(said ?? {})[0] ?? "";
  return { id, header: say(x.h), description: say(x.d), url: say(x.u), periods: x.p, routes: x.l.map(line => `gr:tec:${line}`), stops: x.s.map(stop => `gs:tec:${stop}`) };
}) });

// ---------- STIB, De Lijn ----------
const inOrder = (rows: Row[]) => [...rows].sort((a, b) => (a[1] as number) - (b[1] as number));
export const notices = ({ t, tables: { a } }: Tables): Notices => ({ t, a: inOrder(a).map(([text]) => JSON.parse(text)) });

export const stibVehicles = ({ t, tables: { v } }: Tables): StibVehicles => ({ t, v: (v as [string, number, number][]).map(([key, lat, lon]) => {
  const [line, last, terminus] = key.split("|");
  return [line, lat / 1e5, lon / 1e5, last, terminus];
}) });

export function stibTimes({ t, tables: { p } }: Tables): StibWaiting {
  const at: StibWaiting["p"] = {};
  for (const [key, first, others] of p as [string, number, string][]) {
    const [stop, line, ...to] = key.split("|");
    (at[stop] ??= []).push([line, [first - t, ...others ? others.split(" ").map(x => first - t + +x) : []], to.join("|")]);
  }
  return { t, p: at };
}

/** "12 103251 60 1798735200;13 103252": the 12th stop, a minute late, when; the 13th, not served. "c": cancelled. */
const lijnTrip = (t: number) => ([named, stops]: Row): LijnTrips["u"][number] => {
  const [id, day] = named.split("|");
  return [id, day, stops === "c" ? 1 : 0, stops === "c" || !stops ? [] : (stops as string).split(";").map(x => {
    const [sequence, stop, delay, time] = x.split(" ");
    return time === undefined ? [+sequence, stop] : [+sequence, stop, +time - t, +delay];
  })];
};
export const lijnTrips = ({ t, tables: { u } }: Tables): LijnTrips => ({ t, u: u.map(lijnTrip(t)) });
export const lijnMap = ({ t, tables: { v, u, c } }: Tables): LijnPlaces => ({ t, u: u.map(lijnTrip(t)), c: c.map(([named]) => named),
  v: (v as [string, number, number, number | null][]).map(([named, lat, lon, late]) => { const [id, day] = named.split("|"); return [id, day, lat / 1e4, lon / 1e4, late]; }) });
