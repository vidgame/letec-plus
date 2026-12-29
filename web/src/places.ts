// Addresses, towns, shops and other places through Photon (OpenStreetMap data), as in the Android app. Only the text
// typed is sent, inside a box around the TEC network: never the position or the map centre.
import { LANG } from "./i18n.ts";

export interface FoundPlace { name: string; address: string; lat: number; lon: number }

const PHOTON = "https://photon.komoot.io/api/";
export const PHOTON_ORIGIN = "https://photon.komoot.io";
const BOX = { south: 49.25, west: 2.45, north: 51.65, east: 6.75 };
const cache = new Map<string, FoundPlace[]>();
/** Photon answers in French, which has the names used on the map and at the stops (it has no Dutch): only the country is translated. */
const countries = LANG === "fr" ? undefined : new Intl.DisplayNames(LANG, { type: "region" });

/** Places matching the text, best first (at most 12). Throws when Photon cannot be reached. */
export async function searchAddresses(query: string, signal?: AbortSignal): Promise<FoundPlace[]> {
  const q = query.trim();
  if (q.length < 3) return [];
  const known = cache.get(q.toLowerCase());
  if (known) return known;
  const url = `${PHOTON}?q=${encodeURIComponent(q)}&bbox=${BOX.west},${BOX.south},${BOX.east},${BOX.north}&limit=12&lang=fr`;
  const response = await fetch(url, { signal, referrerPolicy: "no-referrer", credentials: "omit" });
  if (!response.ok) throw new Error(`Photon ${response.status}`);
  const body = await response.json() as { features?: { geometry?: { coordinates?: number[] }; properties?: Record<string, unknown> }[] };
  const out: FoundPlace[] = [];
  for (const feature of body.features ?? []) {
    const [lon, lat] = feature.geometry?.coordinates ?? [];
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < BOX.south || lat > BOX.north || lon < BOX.west || lon > BOX.east) continue;
    const p = feature.properties ?? {};
    const text = (key: string) => typeof p[key] === "string" ? (p[key] as string).trim() : "";
    const street = [text("street"), text("housenumber")].filter(Boolean).join(" ");
    const city = text("city") || text("locality") || text("district");
    const name = text("name") || street || city;
    if (!name) continue;
    const code = text("countrycode"), country = text("country");
    const locality = [text("postcode"), city].filter(Boolean).join(" ");
    const address = [...new Set([street, locality, country && /^[A-Z]{2}$/i.test(code) ? countries?.of(code.toUpperCase()) ?? country : country].filter(x => x && x.toLowerCase() !== name.toLowerCase()))].join(" · ");
    if (out.some(o => o.name === name && Math.abs(o.lat - lat) < 1e-4 && Math.abs(o.lon - lon) < 1e-4)) continue;
    out.push({ name, address, lat, lon });
  }
  if (cache.size > 50) cache.clear();
  cache.set(q.toLowerCase(), out);
  return out;
}

/** Calls `run` once typing pauses; a newer call cancels the request of an older one. */
export function debounced<T>(wait: number, run: (signal: AbortSignal) => Promise<T>, done: (value: T) => void, failed?: (error: unknown) => void) {
  let timer: number | undefined;
  let controller: AbortController | undefined;
  return () => {
    clearTimeout(timer);
    controller?.abort();
    timer = window.setTimeout(() => {
      const mine = controller = new AbortController();
      run(mine.signal).then(value => { if (!mine.signal.aborted) done(value); },
        error => { if (!mine.signal.aborted) failed?.(error); });
    }, wait);
  };
}
