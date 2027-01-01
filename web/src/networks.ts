// The networks shown, chosen in the "Réseaux" page and kept in this browser. The TEC alone until asked otherwise: a
// network that is not chosen costs nothing, neither its timetable nor its live data. No page code here (workers, tests).
export const TEC = "tec";
const KEY = "letec.networks";

/** Where each network runs (south, west, north, east): it is only suggested around there. */
const AREAS: Record<string, [number, number, number, number]> = {
  tec: [49.45, 2.8, 50.87, 6.45],
  stib: [50.72, 4.2, 50.96, 4.56],
  delijn: [50.66, 2.5, 51.52, 5.95],
};

export function chosenNetworks(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (Array.isArray(list) && list.length && list.every(id => typeof id === "string")) return list;
  } catch { /* storage blocked or unreadable */ }
  return [TEC];
}

/** Shows or hides a network, from the next time the page is loaded. False when it cannot be kept. The last one stays. */
export function chooseNetwork(id: string, on: boolean): boolean {
  const others = chosenNetworks().filter(n => n !== id), list = on ? [...others, id] : others;
  if (!list.length) return false;
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { return false; }
  return chosenNetworks().includes(id) === on;
}

const LIVE_KEY = "letec.live";
const LIVE_MINUTES = 30;
/** On the test site, live data only runs on request, and stops by itself. Everywhere else it is always on. */
export const LIVE_ON_REQUEST = typeof location !== "undefined" && location.hostname === "halte-test.norlide.com";
export const liveOn = () => !LIVE_ON_REQUEST || liveUntil() > 0;
/** On request: until when, 0 when it is off. */
export function liveUntil(): number {
  try {
    const until = Number(localStorage.getItem(LIVE_KEY));
    return until > Date.now() ? until : 0;
  } catch { return 0; }
}
export function setLive(on: boolean) {
  try { if (on) localStorage.setItem(LIVE_KEY, String(Date.now() + LIVE_MINUTES * 60_000)); else localStorage.removeItem(LIVE_KEY); } catch { /* stays off */ }
}

export const runsAround = (id: string, lat: number, lon: number) => {
  const area = AREAS[id];
  return !area || (lat >= area[0] && lon >= area[1] && lat <= area[2] && lon <= area[3]);
};

/** The network of a stop or line id kept in a favourite or an address: "stib:1234", "gr:delijn:1009", a bare TEC id. */
export function networkOfId(id: string): string {
  const name = /^(?:gr:)?([a-z]+):/.exec(id)?.[1] ?? TEC;
  return name === "stibmivb" ? "stib" : name;
}

const CREDITS: Record<string, string> = { tec: "LETEC – Open Data (CC BY 4.0)", stib: "STIB-MIVB (Belgian Mobility)", delijn: "De Lijn (Belgian Mobility)" };
/** Where the timetables shown come from. */
export const credits = (ids: string[]) => ids.map(id => CREDITS[id] ?? id).join(", ");
