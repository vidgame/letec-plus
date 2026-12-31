// Live data. The TEC's comes through the app's relay (the Cloudflare Worker in server/cloudflare), the STIB's and De
// Lijn's through the one of the site itself (server/networks), only for the networks chosen. The relays share one cache
// and one Belgian Mobility quota between every user.
import { download } from "./download.ts";
import { meta, published, routesRead, stops, version } from "./data.ts";
import { decodeFeed, type Alert, type Feed, type TripUpdate, type Vehicle } from "./gtfsrt.ts";
import { tr } from "./i18n.ts";
import { lijnPositions, lijnUpdates, lijnVehicles, notices, stibUpdates, stibVehicles, type LijnPlaces, type LijnTrips, type Notices, type StibVehicles, type StibWaiting } from "./live.ts";
import { liveUntil, TEC } from "./networks.ts";
import type { LiveAnswers } from "./ontime.ts";
import { RELAY } from "./relay.ts";
import * as read from "./tables.ts";
import { compactDate, epochOf } from "./time.ts";

const BASE = (import.meta.env?.VITE_LETEC_API_BASE_URL || RELAY).replace(/\/$/, "");
const NETWORKS_BASE = (import.meta.env?.VITE_NETWORKS_RELAY || (typeof location === "undefined" ? "" : location.origin)).replace(/\/$/, "");
type Endpoint = "vehicle-position" | "trip-update" | "alert";
const FRESH: Record<Endpoint, number> = { "vehicle-position": 20_000, "trip-update": 30_000, alert: 600_000 };
/** The relay asks the STIB for new data every 30 s at most. */
const FRESH_STIB: Record<Endpoint, number> = { "vehicle-position": 30_000, "trip-update": 45_000, alert: 600_000 };
/** De Lijn's own API has something new each time: every 20 s (the map asks every 10 s). The times at every stop weigh
 *  50 KB the first time: only the pages that show them ask for those. */
const FRESH_LIJN: Record<Endpoint, number> = { ...FRESH_STIB, "vehicle-position": 18_000 };
const saveData = () => typeof navigator !== "undefined" && !!(navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
const freshFor = (network: string) => network === TEC ? FRESH : network === "delijn" && !saveData() ? FRESH_LIJN : FRESH_STIB;

/** What each "<network>/<endpoint>" answers. */
interface Answers {
  "tec/vehicle-position": Feed; "tec/trip-update": Feed; "tec/alert": Feed;
  "stib/vehicle-position": StibVehicles; "stib/trip-update": StibWaiting; "stib/alert": Notices;
  "delijn/vehicle-position": LijnPlaces; "delijn/trip-update": LijnTrips; "delijn/alert": Notices;
}
type Name = keyof Answers;
/** How the tables of the site's relay become each answer. */
const READ: { [N in Name]: (tables: read.Tables) => Answers[N] } = {
  "tec/vehicle-position": read.tecVehicles, "tec/trip-update": read.tecTrips, "tec/alert": read.tecAlerts,
  "stib/vehicle-position": read.stibVehicles, "stib/trip-update": read.stibTimes, "stib/alert": read.notices,
  "delijn/vehicle-position": read.lijnMap, "delijn/trip-update": read.lijnTrips, "delijn/alert": read.notices,
};
/** Until when the TEC's own relay is asked, whole feeds of up to 740 KB: where the site has no relay of its own
 *  (halte.norlide.com), or when that one cannot read the TEC any more. */
let tecDirectUntil = 0;
const TEC_DIRECT = 10 * 60_000;
/** `tables`: what the answer was made from, to ask only for what changed since. */
interface Entry<T> { at: number; data?: T; tables?: read.Tables; pending?: Promise<T | undefined>; retryAt: number; error?: string }
const cache = new Map<Name, Entry<Answers[Name]>>();

export const OFF = tr("Direct éteint");
/** Live data runs on request where several networks are published: nothing is asked until then. */
const isOff = async () => !liveUntil() && await published().then(v => v.networks.length > 1, () => false);

/** Latest data, asked again when older than its freshness window. Undefined while the relay is unreachable. */
async function ask<N extends Name>(name: N): Promise<Answers[N] | undefined> {
  const entry = (cache.get(name) ?? { at: 0, retryAt: 0 }) as Entry<Answers[N]>;
  cache.set(name, entry as Entry<Answers[Name]>);
  if (await isOff()) {
    Object.assign(entry, { data: undefined, tables: undefined, at: 0, error: OFF });
    indexed = undefined;
    return undefined;
  }
  const now = Date.now(), tec = name.startsWith("tec/"), [network, endpoint] = name.split("/") as [string, Endpoint];
  if (entry.data && now - entry.at < freshFor(network)[endpoint]) return entry.data;
  if (now < entry.retryAt) return entry.data;
  entry.pending ??= (async () => {
    try {
      const kept = entry.tables;
      let direct = tec && Date.now() < tecDirectUntil, answer: read.TablesAnswer | undefined;
      const get = async () => {
        const response = await download(direct ? `${BASE}/v1/${name}` : `${NETWORKS_BASE}/v2/${name}${kept ? `?since=${kept.id}` : ""}`);
        answer = !direct && response.ok ? await response.json().catch(() => undefined) : undefined;
        return response;
      };
      let response = await get();
      // No relay on this site, or it cannot read the TEC: not something that is over in a moment.
      const lasting = response.ok ? !answer : (response.status < 500 && response.status !== 429) || Number(response.headers.get("Retry-After")) >= 60;
      if (tec && !direct && lasting) {
        direct = true;
        tecDirectUntil = Date.now() + TEC_DIRECT;
        response = await get();
      }
      // The relay spaces its calls upstream: when its copy is due for a refresh and it must wait a few seconds, it
      // answers "busy, retry in N s" (429 or 503 with Retry-After). That is not an outage: wait and ask again,
      // twice at most, before telling the user anything.
      for (let attempt = 0; attempt < 2 && (response.status === 429 || response.status === 503); attempt++) {
        const wait = Number(response.headers.get("Retry-After")) || 0;
        if (wait < 1 || wait > 12) break;
        await new Promise(resolve => setTimeout(resolve, wait * 1000 + 300));
        response = await get();
      }
      if (!response.ok) {
        const retry = Number(response.headers.get("Retry-After")) || 30;
        entry.retryAt = Date.now() + retry * 1000;
        entry.error = response.status === 429 ? tr("Temps réel très demandé : nouvel essai dans un instant") : tr("Relais indisponible ({0})", response.status);
        return entry.data;
      }
      entry.tables = undefined; // if this one cannot be read, everything is asked for next time
      if (direct) entry.data = decodeFeed(new Uint8Array(await response.arrayBuffer())) as Answers[N];
      else {
        try {
          const tables = read.readTables(answer!, kept);
          entry.data = READ[name](tables);
          entry.tables = tables;
        } catch (error) {
          // Whole tables this version does not understand: the TEC's own relay has not changed.
          if (tec && !kept) tecDirectUntil = Date.now() + TEC_DIRECT;
          throw error;
        }
      }
      entry.at = Date.now();
      entry.error = undefined;
      return entry.data;
    } catch {
      entry.retryAt = Date.now() + 30_000;
      entry.error = navigator.onLine ? tr("Temps réel injoignable") : tr("Hors ligne");
      return entry.data;
    } finally {
      entry.pending = undefined;
    }
  })();
  return entry.pending;
}

/** Past ten minutes, the last reading is too old to show as live (the relay may be stuck on an old copy). */
const STALE_SECONDS = 600;
const timeOf = (data: Answers[Name] | undefined) => data && ("timestamp" in data ? data.timestamp : data.t);
const isStale = (data: Answers[Name] | undefined) => !!timeOf(data) && Date.now() / 1000 - timeOf(data)! > STALE_SECONDS;
export const STALE = tr("Le dernier relevé est trop ancien");
async function current<N extends Name>(name: N): Promise<Answers[N] | undefined> {
  const data = await ask(name);
  return isStale(data) ? undefined : data;
}

/** The networks chosen; the TEC's live data does not wait for a timetable that cannot be read. */
const shown = async () => { const list = await version().then(v => v.networks.map(n => n.id), () => []); return new Set(list.length ? list : [TEC]); };

/** Why there is no live data, for one network, or for the first of them that has none. */
export function status(endpoint: Endpoint, network?: string): string | undefined {
  for (const id of network ? [network] : [TEC, "stib", "delijn"]) {
    const entry = cache.get(`${id}/${endpoint}` as Name);
    const problem = entry?.error ?? (endpoint !== "alert" && isStale(entry?.data) ? STALE : undefined);
    if (problem) return problem;
  }
  return undefined;
}

const keptTrips = () => { const data = cache.get("delijn/trip-update")?.data as LijnTrips | undefined; return isStale(data) ? undefined : data; };
/** Whether De Lijn cancelled this trip (updateKey), as the map was told. */
export function lijnCancelled(key: string): boolean {
  const data = cache.get("delijn/vehicle-position")?.data as LijnPlaces | undefined;
  if (data !== cancelledIn) { cancelledIn = data; cancelled = new Set(data?.c.map(named => `gt:delijn:${named}`)); }
  return cancelled.has(key);
}
let cancelledIn: LijnPlaces | undefined, cancelled = new Set<string>();

let indexed: { from: unknown[]; byTrip: Map<string, TripUpdate>; feeds: (Answers[Name] | undefined)[] } | undefined;

/** Trip updates of the networks chosen, by "<trip id>|<YYYYMMDD>". For the STIB, those of the lines read so far. `map`: for
 *  the map alone, which has De Lijn's delays with its vehicles; its trips are then only those a page asked for. */
export async function tripUpdates(map = false): Promise<Map<string, TripUpdate> | undefined> {
  const on = await shown();
  const [tec, stib, lijn, lines] = await Promise.all([on.has(TEC) ? current("tec/trip-update") : undefined, on.has("stib") ? current("stib/trip-update") : undefined,
    !on.has("delijn") ? undefined : map ? keptTrips() : current("delijn/trip-update"), on.has("stib") ? routesRead().catch(() => []) : []]);
  if (!tec && !stib && !lijn) return undefined;
  const from = [tec, stib, lijn, stib && lines.length];
  if (indexed?.from.some((x, i) => x !== from[i]) ?? true) {
    const byTrip = new Map<string, TripUpdate>();
    const others = stib || lijn ? await Promise.all([meta(), stops()]).then(([m, s]) => [...stib ? stibUpdates(m, s, lines, stib) : [], ...lijn ? lijnUpdates(m, lijn) : []], () => []) : [];
    for (const u of [...tec?.tripUpdates ?? [], ...others]) {
      const key = `${u.trip.tripId}|${u.trip.startDate}`;
      const known = byTrip.get(key);
      if (!known || (u.timestamp ?? 0) >= (known.timestamp ?? 0)) byTrip.set(key, u);
    }
    indexed = { from, byTrip, feeds: [tec, stib, lijn] };
  }
  return indexed!.byTrip;
}

/** The trip updates already downloaded, if any and still current: never asks the relay for them. */
export const knownTripUpdates = () => indexed && !indexed.feeds.some(isStale) ? indexed.byTrip : undefined;

export interface Live {
  minutes: number; delay: number; cancelled: boolean; skipped: boolean;
  /** Estimated from the bus's GPS position against its timetable, when the TEC publishes no forecast ("Estim. GPS"). */
  gps?: boolean;
  /** Estimated from the delay the bus had at the last stop it served, when its network has no data for this one. */
  carried?: boolean;
}

/**
 * How long the delay at the last stop served still says something about the stops ahead. Compared with the GPS of
 * 570 buses (29 December 2026), it was within 2 minutes for 9 in 10 or more up to 10 minutes, and unreliable beyond.
 */
const CARRY_MINUTES = 10;
/** A bus running early usually waits: as for the GPS estimates, no more than 2 minutes are carried over. */
const CARRY_EARLIEST = -120;

/**
 * Predicted time at each stop of a trip, from its update. A stop without its own prediction inherits the last
 * delay seen before it, like the Android app does. The TEC marks most stops ahead of a bus "no data": they get the
 * delay of the last stop served as an estimate (`carried`), while it is recent.
 */
export function liveTimes(update: TripUpdate | undefined, stopIds: string[], times: ArrayLike<number>, date: string, now = Date.now()): (Live | undefined)[] {
  if (!update) return stopIds.map(() => undefined);
  if (update.trip.canceled) return stopIds.map((_, i) => ({ minutes: times[i], delay: 0, cancelled: true, skipped: false }));
  const counts = new Map<string, number>();
  stopIds.forEach(id => counts.set(id, (counts.get(id) ?? 0) + 1));
  const bySequence = new Map(update.stops.filter(s => s.sequence !== undefined).map(s => [s.sequence!, s]));
  const byId = new Map(update.stops.filter(s => counts.get(s.stopId) === 1).map(s => [s.stopId, s]));
  let delay: number | undefined = update.delay;
  const minute = (now - epochOf(date, 0)) / 60_000;
  let carried: number | undefined; // seconds, from the last stop with a time of its own
  return stopIds.map((id, i) => {
    const candidate = bySequence.get(i + 1);
    const p = candidate && (!candidate.stopId || candidate.stopId === id) ? candidate : byId.get(id);
    if (p?.skipped) return { minutes: times[i], delay: 0, cancelled: false, skipped: true };
    if (p?.noData || (!p && update.sparse)) {
      delay = undefined;
      return carried === undefined ? undefined
        : { minutes: times[i] + carried / 60, delay: carried, cancelled: false, skipped: false, carried: true };
    }
    const e = p?.departure ?? p?.arrival;
    if (e?.delay !== undefined) delay = e.delay;
    else if (e?.time) delay = e.time - epochOf(date, times[i]) / 1000;
    if (delay === undefined) return undefined;
    if (e) carried = minute - (times[i] + delay / 60) <= CARRY_MINUTES ? Math.max(delay, CARRY_EARLIEST) : undefined;
    return { minutes: times[i] + delay / 60, delay, cancelled: false, skipped: false };
  });
}

/** The live feeds as they came, for the planner; undefined when there is none. */
export async function liveAnswers(): Promise<LiveAnswers | undefined> {
  const on = await shown();
  const [tec, buses, stib, lijn] = await Promise.all([on.has(TEC) ? current("tec/trip-update") : undefined, on.has(TEC) ? current("tec/vehicle-position") : undefined,
    on.has("stib") ? current("stib/trip-update") : undefined, on.has("delijn") ? current("delijn/trip-update") : undefined]);
  return tec || buses || stib || lijn ? { tec: tec?.tripUpdates ?? [], buses: buses?.vehicles ?? [], stib, lijn } : undefined;
}

export const updateKey = (tripId: string, date: string) => `${tripId}|${compactDate(date)}`;

/** Vehicles seen in the last 3 minutes; with `placed`, also those of De Lijn without a position, worked out from their trips. */
export async function vehicles(placed = false): Promise<Vehicle[]> {
  const on = await shown();
  const [tec, stib, lijn] = await Promise.all([on.has(TEC) ? current("tec/vehicle-position") : undefined, on.has("stib") ? current("stib/vehicle-position") : undefined,
    on.has("delijn") ? current("delijn/vehicle-position") : undefined]);
  const now = Date.now() / 1000;
  const others = stib || lijn ? await Promise.all([meta(), stops()]).then(([m, s]) => [...stib && now - stib.t < 180 ? stibVehicles(m, stib) : [],
    ...lijn ? [...lijnPositions(m, lijn, now), ...placed ? lijnVehicles(m, s, lijn, now) : []] : []], () => []) : [];
  return [...(tec?.vehicles ?? []).filter(v => Number.isFinite(v.lat) && Number.isFinite(v.lon) && v.lat !== 0 &&
    (!v.timestamp || now - v.timestamp < 180)), ...others];
}

/** Alerts in force now (or with no period), newest first; those without a date last. */
export async function alerts(): Promise<Alert[]> {
  const on = await shown();
  const [tec, stib, lijn] = await Promise.all([on.has(TEC) ? ask("tec/alert") : undefined, on.has("stib") ? ask("stib/alert") : undefined, on.has("delijn") ? ask("delijn/alert") : undefined]);
  const others = stib || lijn ? await Promise.all([meta(), stops()]).then(([m, s]) => [...stib ? notices(m, s, "stib", stib) : [], ...lijn ? notices(m, s, "delijn", lijn) : []], () => []) : [];
  const now = Date.now() / 1000;
  return [...tec?.alerts ?? [], ...others].filter(a => !a.periods.length || a.periods.some(([s, e]) => (!s || s <= now) && (!e || now <= e)))
    .sort((a, b) => (b.periods[0]?.[0] ?? 0) - (a.periods[0]?.[0] ?? 0));
}
