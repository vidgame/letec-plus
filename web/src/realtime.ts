// Live TEC data through the app's relay (the Cloudflare Worker in server/cloudflare). The relay shares one cache and
// one Belgian Mobility quota between every user, so the website adds no infrastructure of its own.
import { decodeFeed, type Alert, type Feed, type TripUpdate, type Vehicle } from "./gtfsrt.ts";
import { chosenNetworks, MAIN_NETWORK } from "./files.ts";
import { tr } from "./i18n.ts";
import { RELAY } from "./relay.ts";
import { compactDate, epochOf } from "./time.ts";

const BASE = (import.meta.env?.VITE_LETEC_API_BASE_URL || RELAY).replace(/\/$/, "");
type Endpoint = "vehicle-position" | "trip-update" | "alert";
const FRESH: Record<Endpoint, number> = { "vehicle-position": 20_000, "trip-update": 30_000, alert: 600_000 };

interface Entry { at: number; feed?: Feed; pending?: Promise<Feed | undefined>; retryAt: number; error?: string }
const cache = new Map<Endpoint, Entry>();

/** Only the TEC has live data: without it on this device, the relay is not asked for anything. */
export const hasLive = () => chosenNetworks().includes(MAIN_NETWORK);

/** Latest feed, refetched when older than its freshness window. Undefined while the relay is unreachable. */
export async function feed(endpoint: Endpoint): Promise<Feed | undefined> {
  if (!hasLive()) return undefined;
  const entry = cache.get(endpoint) ?? { at: 0, retryAt: 0 };
  cache.set(endpoint, entry);
  const now = Date.now();
  if (entry.feed && now - entry.at < FRESH[endpoint]) return entry.feed;
  if (now < entry.retryAt) return entry.feed;
  entry.pending ??= (async () => {
    try {
      // The relay spaces its calls to TEC: when its copy is due for a refresh and it must wait a few seconds, it
      // answers "busy, retry in N s" (429 or 503 with Retry-After). That is not an outage: wait and ask again,
      // twice at most, before telling the user anything.
      let response = await fetch(`${BASE}/v1/tec/${endpoint}`);
      for (let attempt = 0; attempt < 2 && (response.status === 429 || response.status === 503); attempt++) {
        const wait = Number(response.headers.get("Retry-After")) || 0;
        if (wait < 1 || wait > 12) break;
        await new Promise(resolve => setTimeout(resolve, wait * 1000 + 300));
        response = await fetch(`${BASE}/v1/tec/${endpoint}`);
      }
      if (!response.ok) {
        const retry = Number(response.headers.get("Retry-After")) || 30;
        entry.retryAt = Date.now() + retry * 1000;
        entry.error = response.status === 429 ? tr("Temps réel très demandé : nouvel essai dans un instant") : tr("Relais indisponible ({0})", response.status);
        return entry.feed;
      }
      entry.feed = decodeFeed(new Uint8Array(await response.arrayBuffer()));
      entry.at = Date.now();
      entry.error = undefined;
      return entry.feed;
    } catch {
      entry.retryAt = Date.now() + 30_000;
      entry.error = navigator.onLine ? tr("Temps réel injoignable") : tr("Hors ligne");
      return entry.feed;
    } finally {
      entry.pending = undefined;
    }
  })();
  return entry.pending;
}

/** Past ten minutes, the TEC's last reading is too old to show as live (the relay may be stuck on an old copy). */
const STALE_SECONDS = 600;
const isStale = (f: Feed | undefined) => !!f?.timestamp && Date.now() / 1000 - f.timestamp > STALE_SECONDS;
export const STALE = tr("Le dernier relevé TEC est trop ancien");

export const status = (endpoint: Endpoint) => {
  // The map says by itself that the vehicles are placed from the timetable.
  if (!hasLive()) return endpoint === "vehicle-position" ? undefined : tr("Pas de temps réel pour les réseaux choisis");
  const entry = cache.get(endpoint);
  return entry?.error ?? (endpoint !== "alert" && isStale(entry?.feed) ? STALE : undefined);
};

let indexed: { feed: Feed; byTrip: Map<string, TripUpdate> } | undefined;

/** Trip updates keyed by "<trip id>|<YYYYMMDD>". */
export async function tripUpdates(): Promise<Map<string, TripUpdate> | undefined> {
  const f = await feed("trip-update");
  if (!f || isStale(f)) return undefined;
  if (indexed?.feed !== f) {
    const byTrip = new Map<string, TripUpdate>();
    for (const u of f.tripUpdates) {
      const key = `${u.trip.tripId}|${u.trip.startDate}`;
      const known = byTrip.get(key);
      if (!known || (u.timestamp ?? 0) >= (known.timestamp ?? 0)) byTrip.set(key, u);
    }
    indexed = { feed: f, byTrip };
  }
  return indexed.byTrip;
}

/** The trip updates already downloaded, if any and still current: never asks the relay for them. */
export const knownTripUpdates = () => indexed && !isStale(indexed.feed) ? indexed.byTrip : undefined;

export interface Live {
  minutes: number; delay: number; cancelled: boolean; skipped: boolean;
  /** Estimated from the bus's GPS position against its timetable, when the TEC publishes no forecast ("Estim. GPS"). */
  gps?: boolean;
  /** Estimated from the delay the bus had at the last stop it served, when the TEC has no data for this one. */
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
    if (p?.noData) {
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

export const updateKey = (tripId: string, date: string) => `${tripId}|${compactDate(date)}`;

/** Vehicles seen in the last 3 minutes. */
export async function vehicles(): Promise<Vehicle[]> {
  const f = await feed("vehicle-position");
  if (!f || isStale(f)) return [];
  const now = Date.now() / 1000;
  return f.vehicles.filter(v => Number.isFinite(v.lat) && Number.isFinite(v.lon) && v.lat !== 0 &&
    (!v.timestamp || now - v.timestamp < 180));
}

/** Alerts in force now (or with no period), newest first. */
export async function alerts(): Promise<Alert[]> {
  const f = await feed("alert");
  if (!f) return [];
  const now = Date.now() / 1000;
  return f.alerts.filter(a => !a.periods.length || a.periods.some(([s, e]) => (!s || s <= now) && (!e || now <= e)))
    .sort((a, b) => (b.periods[0]?.[0] ?? 0) - (a.periods[0]?.[0] ?? 0));
}
