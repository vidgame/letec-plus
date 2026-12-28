// Favourites kept in this browser only: stops (by stop id), lines (by route id) and journeys (start and destination as
// remembered places). Ids, not indexes: indexes change with every new timetable.
import type { PlaceRef } from "./planner.ts";

export interface FavouriteStop { stopId: string; name: string }
export interface FavouriteLine { routeId: string; short: string }
export interface FavouriteJourney { from: { label: string; ref: PlaceRef }; to: { label: string; ref: PlaceRef } }

function read<T>(key: string, valid: (x: any) => boolean): T[] {
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(list) ? list.filter(valid) : [];
  } catch { return []; }
}
function write(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
}

const validRef = (r: any) => r && ((r.kind === "stop" && typeof r.stopId === "string") ||
  (r.kind === "point" && Number.isFinite(r.lat) && Number.isFinite(r.lon)));

export const favouriteStops = () => read<FavouriteStop>("letec.favs", f => typeof f?.stopId === "string");
export const saveFavouriteStops = (list: FavouriteStop[]) => write("letec.favs", list);

export const favouriteLines = () => read<FavouriteLine>("letec.favLines", f => typeof f?.routeId === "string");
export function toggleFavouriteLine(line: FavouriteLine): boolean {
  const list = favouriteLines();
  const on = list.some(f => f.routeId === line.routeId);
  write("letec.favLines", on ? list.filter(f => f.routeId !== line.routeId) : [line, ...list]);
  return !on;
}

/** Keeps favourite lines when their timetable has a new edition: `current` gives the id of a line now, if any. */
export function renewFavouriteLines(current: (id: string) => string | undefined) {
  const list = favouriteLines(), renewed = list.map(f => ({ ...f, routeId: current(f.routeId) ?? f.routeId }));
  if (renewed.some((f, i) => f.routeId !== list[i].routeId)) write("letec.favLines", renewed.filter((f, i) => renewed.findIndex(x => x.routeId === f.routeId) === i));
}

export const favouriteJourneys = () => read<FavouriteJourney>("letec.favTrips",
  f => typeof f?.from?.label === "string" && typeof f?.to?.label === "string" && validRef(f.from.ref) && validRef(f.to.ref));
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
