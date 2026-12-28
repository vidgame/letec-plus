// The site changed address (MOVED_FROM → SITE_URL). Browsers keep favourites and settings per address, so a plain
// redirect would lose them: the app still opens at the old address, and hands them over to the new one itself.
// They travel after the "#" of the link: browsers never send that part to any server.
import { APP_URL, MOVED_FROM } from "./app.ts";
import { addFavourites } from "./favourites.ts";
import { readFollow } from "./follow.ts";

const LISTS = ["letec.favs", "letec.favLines", "letec.favTrips"] as const;
/** Kept as they are, unless the new address already has its own. Every reader of these checks what it reads. */
const SETTINGS = ["letec.recent", "letec.followSettings", "letec.detailedMap", "letec.vehicles"] as const;
/** At the old address: what was last handed over. Not sent twice, or favourites removed since would come back. */
const MARK = "letec.moved";
const PREFIX = "#reprise/";

interface Parcel { /** the view to open */ hash: string; /** opened from the installed app */ installed: boolean; data: Record<string, string> }

const get = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const set = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* private mode */ } };

/** Does the new address really serve the app? Not while its domain is not set up, nor offline. */
async function reachable(): Promise<boolean> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 2500);
  try {
    const response = await fetch(`${APP_URL}data/version.json?check`, { cache: "no-store", credentials: "omit", signal: stop.signal });
    return response.ok && typeof (await response.json()).v === "string";
  } catch { return false; } finally { clearTimeout(timer); }
}

/** At the old address, goes on to the new one with the favourites. False: stay and start as usual. */
export async function leaveOldAddress(installed: boolean): Promise<boolean> {
  // Not in the middle of a journey being followed: at the next visit.
  if (location.origin !== MOVED_FROM || readFollow() || !await reachable()) return false;
  const data: Record<string, string> = {};
  for (const key of [...LISTS, ...SETTINGS]) { const value = get(key); if (value !== null) data[key] = value; }
  const parcel = JSON.stringify(data), sent = get(MARK) === parcel || parcel === "{}";
  set(MARK, parcel);
  location.replace(APP_URL + (sent && !installed ? location.hash
    : PREFIX + encodeURIComponent(JSON.stringify({ hash: location.hash, installed, data: sent ? {} : data } satisfies Parcel))));
  return true;
}

/** At the new address, puts away what the old one handed over, and restores the address of the view asked for.
 *  Anyone can write such a link: it can only add well-formed favourites and fill in settings never chosen here. */
export function takeOver(): { favourites: number; installed: boolean } | undefined {
  if (!location.hash.startsWith(PREFIX)) return undefined;
  let parcel: Partial<Parcel> | null = null;
  try { parcel = JSON.parse(decodeURIComponent(location.hash.slice(PREFIX.length))); } catch { /* cut or altered link */ }
  const hash = typeof parcel?.hash === "string" && parcel.hash.startsWith("#") && !parcel.hash.startsWith(PREFIX) ? parcel.hash : "";
  history.replaceState(null, "", location.pathname + location.search + hash);
  const list = (key: string): unknown => { try { return JSON.parse(parcel?.data?.[key] ?? "[]"); } catch { return []; } };
  const favourites = addFavourites(list(LISTS[0]), list(LISTS[1]), list(LISTS[2]));
  for (const key of SETTINGS) {
    const value = parcel?.data?.[key];
    if (typeof value === "string" && value.length < 5000 && get(key) === null) set(key, value);
  }
  return { favourites, installed: parcel?.installed === true };
}
