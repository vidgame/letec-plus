// Favourites kept in this browser only: stops (by stop id), lines (by route id) and journeys (start and destination as
// remembered places). Ids, not indexes: indexes change with every new timetable.
import type { PlaceRef } from "./planner.ts";

export interface FavouriteStop { stopId: string; name: string }
export interface FavouriteLine { routeId: string; short: string }
export interface FavouriteJourney { from: { label: string; ref: PlaceRef }; to: { label: string; ref: PlaceRef } }

const checked = <T>(list: unknown, valid: (x: any) => boolean): T[] => Array.isArray(list) ? list.filter(valid) : [];
function read<T>(key: string, valid: (x: any) => boolean): T[] {
  try { return checked(JSON.parse(localStorage.getItem(key) ?? "[]"), valid); } catch { return []; }
}
function write(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
}

const validRef = (r: any) => r && ((r.kind === "stop" && typeof r.stopId === "string") ||
  (r.kind === "point" && Number.isFinite(r.lat) && Number.isFinite(r.lon)));

const validStop = (f: any) => typeof f?.stopId === "string";
export const favouriteStops = () => read<FavouriteStop>("letec.favs", validStop);
export const saveFavouriteStops = (list: FavouriteStop[]) => write("letec.favs", list);

const validLine = (f: any) => typeof f?.routeId === "string";
export const favouriteLines = () => read<FavouriteLine>("letec.favLines", validLine);
export function toggleFavouriteLine(line: FavouriteLine): boolean {
  const list = favouriteLines();
  const on = list.some(f => f.routeId === line.routeId);
  write("letec.favLines", on ? list.filter(f => f.routeId !== line.routeId) : [line, ...list]);
  return !on;
}

const validJourney = (f: any) => typeof f?.from?.label === "string" && typeof f?.to?.label === "string" && validRef(f.from.ref) && validRef(f.to.ref);
export const favouriteJourneys = () => read<FavouriteJourney>("letec.favTrips", validJourney);
const sameRef = (a: PlaceRef, b: PlaceRef) => a.kind === "stop"
  ? b.kind === "stop" && a.stopId === b.stopId
  : b.kind === "point" && Math.abs(a.lat - b.lat) < 1e-4 && Math.abs(a.lon - b.lon) < 1e-4;
export const isFavouriteJourney = (j: FavouriteJourney) => favouriteJourneys().some(f => sameRef(f.from.ref, j.from.ref) && sameRef(f.to.ref, j.to.ref));
export function toggleFavouriteJourney(j: FavouriteJourney): boolean {
  const list = favouriteJourneys();
  const on = isFavouriteJourney(j);
  write("letec.favTrips", on ? list.filter(f => !(sameRef(f.from.ref, j.from.ref) && sameRef(f.to.ref, j.to.ref))) : [j, ...list].slice(0, 30));
  return !on;
}
export function removeFavouriteJourney(index: number) {
  const list = favouriteJourneys();
  list.splice(index, 1);
  write("letec.favTrips", list);
}

/** Adds favourites brought from the site's previous address after the ones already here, and says how many were new. */
export function addFavourites(stops: unknown, lines: unknown, journeys: unknown): number {
  let added = 0;
  const merge = <T>(key: string, here: T[], brought: T[], same: (a: T, b: T) => boolean) => {
    const all = [...here];
    for (const f of brought) if (all.length < 200 && !all.some(g => same(f, g))) { all.push(f); added++; }
    if (all.length > here.length) write(key, all);
  };
  merge("letec.favs", favouriteStops(), checked<FavouriteStop>(stops, validStop), (a, b) => a.stopId === b.stopId);
  merge("letec.favLines", favouriteLines(), checked<FavouriteLine>(lines, validLine), (a, b) => a.routeId === b.routeId);
  merge("letec.favTrips", favouriteJourneys(), checked<FavouriteJourney>(journeys, validJourney),
    (a, b) => sameRef(a.from.ref, b.from.ref) && sameRef(a.to.ref, b.to.ref));
  return added;
}

// ---------- settings of the journey follow-up, as in the Android app ----------
export interface FollowSettings { alerts: boolean; automatic: boolean }
export function followSettings(): FollowSettings {
  try {
    const s = JSON.parse(localStorage.getItem("letec.followSettings") ?? "{}");
    return { alerts: s?.alerts !== false, automatic: s?.automatic !== false };
  } catch { return { alerts: true, automatic: true }; }
}
export const saveFollowSettings = (s: FollowSettings) => write("letec.followSettings", s);

/** "Fond de carte détaillé": colours and more points of interest. */
export function detailedMap(): boolean {
  try { return localStorage.getItem("letec.detailedMap") === "1"; } catch { return false; }
}
export function setDetailedMap(on: boolean) {
  try { localStorage.setItem("letec.detailedMap", on ? "1" : "0"); } catch { /* private mode */ }
}
