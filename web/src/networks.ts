// The networks shown, chosen in the "Réseaux" page and kept in this browser. Until one is: all of them on a phone, the
// TEC alone on a computer, none where data is to be saved. A network that is not chosen costs nothing, neither its timetable
// nor its live data. No page code here (workers, tests).
export const TEC = "tec";
const KEY = "letec.networks";
const ALL = [TEC, "stib", "delijn"];

export const saveData = () => typeof navigator !== "undefined" && !!(navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
/** By the screen, whichever way it is held, and not by the window. */
const isPhone = () => typeof screen !== "undefined" && Math.min(screen.width, screen.height) < 600;
/** Settled once for a page: the data saver turned on halfway must not take away the networks it runs on. */
let byDefault: string[] | undefined;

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
  return byDefault ??= saveData() ? [] : isPhone() ? ALL : [TEC];
}
/** Those the map is prepared for: as for the TEC while none is chosen. */
export const mapNetworks = () => { const list = chosenNetworks(); return list.length ? list : [TEC]; };

/** Shows or hides a network, from the next time the page is loaded. False when it cannot be kept. The last one stays. */
export function chooseNetwork(id: string, on: boolean): boolean {
  const others = chosenNetworks().filter(n => n !== id), list = on ? [...others, id] : others;
  if (!list.length) return false;
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { return false; }
  return chosenNetworks().includes(id) === on;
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
