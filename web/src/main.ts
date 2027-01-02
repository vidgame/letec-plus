import "./styles.css";
import { go, goHome, hash, installed, keepShortAddresses, onAddress, rename, settle, shareable } from "./address.ts";
import { ANDROID_APP_NAME, APP_NAME } from "./app.ts";
import { APP } from "./base.ts";
import {
  calendarRange, canAlight, canBoard, DATA_CACHE, departures, directions, distanceMeters, fold, fullStopId, fullTripId, isOutdated, lineById, linesFromWhole, loadEveryRoute, meta, nearby, published, route, routesOf, runs, searchPlaces, stops, tidy, version,
  type Departure, type Meta, type Pattern, type PublishedNetwork, type Route, type RouteTimetable, type Stops, type Trip,
  compactRoute, routeHere,
} from "./data.ts";
import { allStill, mapCovered, still, watchMotion } from "./calm.ts";
import { NEAR_ZOOM } from "./crowd.ts";
import { DayTrips, withoutLive } from "./estimates.ts";
import {
  favouriteJourneys, favouriteLines, favouriteStops, followSettings, isFavouriteJourney, removeFavouriteJourney, renewFavouriteLines, saveFavouriteStops,
  saveFollowSettings, setDetailedMap, detailedMap, toggleFavouriteJourney, toggleFavouriteLine,
} from "./favourites.ts";
import { askAgain } from "./download.ts";
import { Follower, readFollow, type Step } from "./follow.ts";
import type { Alert, TripUpdate, Vehicle } from "./gtfsrt.ts";
import { changeLanguage, decimal, HOME_PAGE, LANG, LANGUAGES, LOCALE, PRIVACY_PAGE, TAGLINE, tr, translatePage, trn, type Lang } from "./i18n.ts";
import type { AppMap, Feature, VehicleKind } from "./map.ts";
import { lateMap } from "./latemap.ts";
import { lineAddresses, zoneOf } from "./lines.ts";
import { stibDelays, tripOfVehicle } from "./live.ts";
import { chooseNetwork, chosenNetworks, credits, networkOfId, runsAround, saveData, TEC } from "./networks.ts";
import { noMap, type MapProblem } from "./nomap.ts";
import { keepLoadedFiles, watchForUpdates } from "./update.ts";
import { toast } from "./toast.ts";
import { legClass, legColor, lineLook, M_GLYPH, routeColour, TRAM_GLYPH, vehicleColour } from "./palette.ts";
import { debounced, searchAddresses, type FoundPlace } from "./places.ts";
import {
  centreOf, journeyKey, journeyWalk, MAX_TRANSFERS, placeFromPlace, placeFromPoint, loadJourney, outlookOf, placeFromRef, bringLines, plan, planArriving, type PlaceRef, type SavedJourney, score, sortJourneys,
  type Journey, type Leg, type Place, type Sort, type Transfer,
} from "./planner.ts";
import type { PageParts, PlannerFiles } from "./planner.worker.ts";
import { realTimes, tripLive, type LiveAnswers } from "./ontime.ts";
import { backFrom, changeRisks, DOUBT, HARMLESS, HIGH, isRisky, nextAfter, oneIn, readyAt, type ChangeRisk, type Next } from "./risk.ts";
import { alerts, knownTripUpdates, lijnCancelled, liveAnswers, liveTimes, status, tripUpdates, updateKey, vehicles, type Live } from "./realtime.ts";
import { addDays, brusselsNow, clock, epochOf } from "./time.ts";

// First: the texts of index.html, hidden until then in English and Dutch.
translatePage();

// ---------- helpers ----------
const $ = <T extends HTMLElement>(selector: string, root: ParentNode = document) => root.querySelector<T>(selector)!;
const esc = (value: unknown) => String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const view = $("#view");
// TEC gives almost every line the same yellow: like the Android app, badges are pale blue (blue for the line being looked at).
// Those of the STIB are orange and squarer, De Lijn's yellow (.net-stib, .net-delijn in styles.css). A metro and a tram have a
// plate in front, the same for every network, and the metro lines of Brussels their own colour.
const plate = (kind: VehicleKind) => kind === "bus" ? "" : `<svg class="plate ${kind}" viewBox="0 0 24 24" aria-hidden="true"><path d="${kind === "metro" ? M_GLYPH : TRAM_GLYPH}"/></svg>`;
/** The metro of Charleroi has the M in the name of its lines already ("M1"). */
const namedM = (r: Route) => kindOf(r) === "metro" && /^M\d/.test(r.short);
const lineWord = (r: Route) => kindOf(r) === "bus" || namedM(r) ? tr("Ligne") : modeName(r);
const badge = (r: Route, size = "") => {
  const kind = kindOf(r), word = `${lineWord(r)} ${several() ? `${esc(netName(r.net))} ` : ""}`;
  // "M1" is read out whole, and shown as the plate and its number.
  const name = namedM(r) ? `<span class="sr-only">${word}${esc(r.short)}</span><span class="n" data-n="${esc(r.short.slice(1))}" aria-hidden="true"></span>`
    : `<span class="sr-only">${word}</span><span class="n">${esc(r.short || "?")}</span>`;
  return `<span class="badge net-${r.net}${kind === "bus" ? "" : ` rail ${lineLook(r.net, kind, r.short)}`} ${size}">${plate(kind)}${kind === "bus" ? `<span class="sr-only">${word}</span>${esc(r.short || "?")}` : name}</span>`;
};
/** The metro first, then the tram and the buses. */
const rank = (r: Route) => r.type === 1 ? 0 : r.type === 0 ? 1 : 2;
/** The timetable shown, for the rows that only need to name its networks. */
let shownMeta: Meta | undefined;
const several = () => (shownMeta?.networks.length ?? 1) > 1;
const netName = (id: string) => (shownMeta?.networks ?? publishedNetworks).find(n => n.id === id)?.name ?? publishedNetworks.find(n => n.id === id)?.name ?? id;
/** Whose stop, line or disruption it is, as soon as several networks are shown. */
const netTag = (id: string) => several() ? `<span class="net net-${id}">${esc(netName(id))}</span> ` : "";
const placeNet = (s: Stops, place: number) => shownMeta?.networks[s.network[s.placeStops[place][0]]]?.id ?? TEC;
const modeName = (r: Route) => r.type === 1 ? tr("Métro") : r.type === 0 ? tr("Tram") : tr("Bus");
/** "Charleroi - Gosselies" → "Charleroi · Gosselies", as in the app. */
const longName = (r: Route) => r.long.replace(/\s+-\s+/g, " · ");
const ICONS: Record<string, string> = {
  back: '<path d="M19 12H5M11 18l-6-6 6-6"/>',
  next: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  pin: '<path d="M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z"/><circle cx="12" cy="9" r="2.5"/>',
  star: '<path d="m12 2.8 2.9 5.9 6.6 1-4.8 4.6 1.1 6.6-5.8-3.1-5.8 3.1 1.1-6.6-4.8-4.6 6.6-1z"/>',
  starOn: '<path fill="currentColor" d="m12 2.8 2.9 5.9 6.6 1-4.8 4.6 1.1 6.6-5.8-3.1-5.8 3.1 1.1-6.6-4.8-4.6 6.6-1z"/>',
  reduce: '<path d="m20 4-7 7M13 5v6h6M4 20l7-7M5 13h6v6"/>',
  expand: '<path d="m14 10 6-6M15 4h5v5M10 14l-6 6M9 20H4v-5"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="M14.5 14.5 20 20"/>',
  warning: '<path fill="currentColor" d="M12 3.5 2.5 20h19z"/><path class="mark" d="M12 9.5v5M12 17.2v.1"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  swap: '<path d="M8 20V4M4 8l4-4 4 4M16 4v16M12 16l4 4 4-4"/>',
  locate: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  timetable: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h4"/>',
  directions: '<path d="M12 2.5 21.5 12 12 21.5 2.5 12z"/><path d="M9 14v-2.5a1.5 1.5 0 0 1 1.5-1.5H15m-2-2 2 2-2 2"/>',
  alert: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/>',
  walk: '<circle cx="13" cy="4" r="2"/><path d="m9 21 2.5-7L14 16v5M7 11l2.5-3.5L14 9l2 3 3 1M11.5 14 10 9.5"/>',
  bus: '<rect x="5" y="3" width="14" height="15" rx="3"/><path d="M5 11h14M8 18v2M16 18v2"/>',
  place: '<path d="M4 20h16M6 20V9l6-5 6 5v11M10 20v-5h4v5"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  lines: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  calendar: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.6-4.4M8.2 13.2l7.6 4.4"/>',
};
const icon = (name: keyof typeof ICONS) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
const back = () => `<a href="#" class="square" aria-label="${tr("Retour")}">${icon("back")}</a>`;
/** Phones: the sheet under the map to the whole screen and back (hidden on pages and computers, see styles.css). */
const sizeLabel = () => document.body.dataset.sheet === "full" ? tr("Réduire le panneau") : tr("Afficher en plein écran");
const sizeButton = () => `<button class="square sheet-size" data-size aria-label="${sizeLabel()}" title="${sizeLabel()}">${icon(document.body.dataset.sheet === "full" ? "reduce" : "expand")}</button>`;
const head = (title: string, extra = "") => `<div class="head">${back()}<h2>${title}</h2>${extra}${sizeButton()}</div>`;
const placeRow = (s: Stops, place: number, end: string) => `
  <a class="row" href="#p/${place}"><span class="pin">${icon("pin")}</span>
    <span class="grow">${esc(s.placeName[place])}<small>${netTag(placeNet(s, place))}${trn(s.placeStops[place].length, "{0} point d’arrêt", "{0} points d’arrêt")}</small></span>
    <span class="end">${end}${icon("chevron")}</span></a>`;
const stopLabel = (s: Stops, stop: number) => {
  const place = s.placeName[s.place[stop]], name = s.name[stop];
  const rest = name.startsWith(place) ? name.slice(place.length).replace(/^[\s,-]+/, "") : "";
  return rest || (name !== place ? name : "");
};
const minutesUntil = (date: string, minutes: number) => Math.round((epochOf(date, minutes) - Date.now()) / 60000);
const loading = (text = tr("Chargement…")) => { view.innerHTML = `<p class="empty">${esc(text)}</p>`; };

/** The address if it is an ordinary web page; anything else (javascript:, data:…) from a feed is dropped. */
const webLink = (url: string | undefined) => {
  try { return url && /^https?:$/.test(new URL(url).protocol) ? url : ""; } catch { return ""; }
};

// "Retour" links that go back in history (the page that opened a trip) rather than home; no inline handlers (CSP).
view.addEventListener("click", event => {
  if (!(event.target as Element).closest?.("[data-back]")) return;
  event.preventDefault();
  if (history.length > 1) history.back(); else go("#");
});

const delayClass = (delay: number) => delay > 5 ? "very-late" : delay > 1 ? "late" : delay < -1 ? "early" : "ontime";

function timeCell(date: string, scheduled: number, live: Live | undefined, showCountdown = true) {
  if (live?.cancelled) return `<span class="time"><s>${clock(scheduled)}</s><small class="late">${tr("Supprimé")}</small></span>`;
  if (live?.skipped) return `<span class="time"><s>${clock(scheduled)}</s><small class="late">${tr("Arrêt non desservi")}</small></span>`;
  const actual = live ? live.minutes : scheduled;
  const until = minutesUntil(date, actual);
  const delay = live ? Math.round(live.delay / 60) : 0;
  const liveTag = live ? `<small class="${delayClass(delay)}"${estimateTitle(live)}>${live.gps || live.carried ? "≈ " : ""}${delay > 0 ? `+${delay} min` : delay < 0 ? `${delay} min` : tr("à l’heure")}</small>` : "";
  const countdown = showCountdown && until >= 0 && until < 60 ? `<b class="${live ? "live" : ""}">${until <= 0 ? tr("maint.") : `${until} min`}</b>` : "";
  const shown = live && Math.abs(delay) >= 1 ? `<s class="old">${clock(scheduled)}</s> ${clock(actual)}` : clock(actual);
  return `<span class="time">${countdown || shown}${countdown ? `<small>${shown}</small>` : ""}${liveTag}</span>`;
}

/** Time on the left of a timeline row: scheduled time, or the live one with its delay. */
function atCell(scheduled: number, live?: Live) {
  if (live?.cancelled || live?.skipped) return `<span class="at"><s>${clock(scheduled)}</s><small class="late">${live.cancelled ? tr("Supprimé") : tr("Non desservi")}</small></span>`;
  if (!live) return `<span class="at">${clock(scheduled)}</span>`;
  const delay = Math.round(live.delay / 60);
  return `<span class="at ${delayClass(delay)}"${estimateTitle(live)}>${clock(live.minutes)}<small>${live.gps || live.carried ? "≈ " : ""}${delay > 0 ? `+${delay} min` : delay < 0 ? `${delay} min` : tr("à l’heure")}</small></span>`;
}
/** Where an estimated ("≈") delay comes from. */
const estimateTitle = (live: Live) => live.gps ? ` title="${tr("Estim. GPS : d’après la position du bus, le TEC ne publie pas de prévision pour cette course")}"`
  : live.carried ? ` title="${tr("Estimation : retard du bus à son dernier arrêt desservi, aucune prévision n’est publiée pour cet arrêt")}"` : "";

/** Live vehicles by full trip id, for the GPS estimates. */
const busesByTrip = (list: Vehicle[]) => new Map(list.filter(v => v.trip.tripId && !v.estimated).map(v => [v.trip.tripId, v]));

// ---------- favourites (kept by stop id: indexes change with every timetable) ----------
const favourites = favouriteStops;
const saveFavourites = saveFavouriteStops;
function placeOfStopId(s: Stops, stopId: string) {
  const i = s.id.indexOf(stopId);
  return i < 0 ? -1 : s.place[i];
}

// ---------- map ----------
let appMap: AppMap;
/** Until appMap is the map itself (or what stands for it when it cannot be shown) instead of the stand-in of latemap.ts. */
let mapComing: Promise<void> | undefined;
let selectedTrip: string | undefined;
/** GTFS route_id of the line being looked at (line, timetable or trip page): only its vehicles are drawn. */
let selectedRoute: string | undefined;
/** Trips of the journey on the map (itinerary, follow-up): only their vehicles are drawn, at every zoom. */
let selectedTrips: Set<string> | undefined;
/** The lines of selectedTrips, to place those without GPS from the timetable. */
let selectedTripRoutes: number[] = [];
let pollTimer: number | undefined;
const poll = (fn: () => void, every = 30_000) => {
  clearInterval(pollTimer);
  pollTimer = window.setInterval(() => { if (!document.hidden) fn(); }, every);
};

/** GTFS route_type: 1 is a metro (Charleroi, Brussels), 0 a tram, everything else a bus. */
const kindOf = (r: Route | undefined): VehicleKind => r?.type === 1 ? "metro" : r?.type === 0 ? "tram" : "bus";

/** Below this zoom the map draws no vehicles (VEHICLES_MIN_ZOOM in map.ts, imported only with the map library). */
const VEHICLES_FROM_ZOOM = 8;
/** Draws the caption again for the part of the map now on screen. */
let drawLiveCaption = () => {};
function liveCaption(features: Feature[], selection: boolean, problem: string | undefined): string {
  let seen = features;
  // A line's or a journey's vehicles are all counted; the network's, only those on screen.
  if (!selection && !document.body.classList.contains("no-map")) {
    if (appMap.map.getZoom() < VEHICLES_FROM_ZOOM) return tr("Zoomez pour voir les véhicules");
    const b = appMap.map.getBounds();
    seen = features.filter(f => b.contains((f.geometry as GeoJSON.Point).coordinates as [number, number]));
  }
  const tracked = seen.filter(f => f.properties.tracked).length, live = seen.filter(f => !f.properties.estimated).length - tracked, estimated = seen.length > live + tracked;
  if (problem) return estimated ? tr("Direct indisponible · positions estimées") : tr("Positions en direct indisponibles");
  if (live) return trn(live, "{0} véhicule en direct", "{0} véhicules en direct");
  if (tracked) return trn(tracked, "{0} véhicule suivi d’après son retard", "{0} véhicules suivis d’après leur retard");
  return estimated ? tr("Aucun GPS visible · positions estimées") : tr("Aucun véhicule visible");
}

const nearEnough = () => appMap.map.getZoom() >= NEAR_ZOOM;
let vehiclesRun = 0, vehiclesDrawn = false, vehiclesOver = new AbortController();
/** Today's trips of the lines whose timetable is here, to place the vehicles without GPS. */
let today: DayTrips | undefined;
let lastVehicles: Vehicle[] = [];
async function refreshVehicles() {
  const run = ++vehiclesRun;
  // The drawing before this one, if it still waits for the map to stop, has nothing left to do.
  vehiclesOver.abort();
  const over = (vehiclesOver = new AbortController()).signal;
  // Nobody sees them: drawn when the map shows again (setSheet).
  if (mapCovered()) return;
  // A slow relay does not hold the others back: they come first, and the live positions replace theirs on arrival.
  const hidden = document.body.classList.contains("no-map") || $("#vehicles-chip").getAttribute("aria-pressed") !== "true";
  const live = vehicles(!hidden).then(list => { lastVehicles = list; });
  let late = false, timer = 0;
  const patience = new Promise<void>(resolve => { timer = window.setTimeout(() => { late = true; resolve(); }, 1500); });
  const [m, s] = await Promise.all([meta(), stops(), Promise.race([live, patience])]);
  clearTimeout(timer);
  await allStill(over);
  // A newer call (view changed, timetables arrived) draws instead.
  if (run !== vehiclesRun) return;
  // The lines whose vehicles are placed from the timetable: those of the journey or line looked at, else all of them
  // (syncOffline brings them). The metro of Charleroi, often without GPS, does not wait: four lines, a few KB.
  const wanted = selectedTrips ? [...new Set(selectedTripRoutes)]
    : selectedRoute ? m.routes.filter(r => r.id === selectedRoute).map(r => r.index)
    : hidden ? [] : undefined;
  const { date } = brusselsNow();
  if (today?.date !== date) today = new DayTrips(m, date);
  const day = today;
  // The minutes late are only read from close by: only then are the times of the trips asked for, to spare the connection.
  const times = !hidden && nearEnough() && !saveData() ? stibOnScreen(m).then(() => tripUpdates(true)) : undefined;
  // Most often they are here already: one drawing with them, rather than one without and one with.
  if (times && vehiclesDrawn) {
    await Promise.race([times.catch(() => {}), new Promise(resolve => setTimeout(resolve, 300))]);
    await allStill(over);
    if (run !== vehiclesRun) return;
  }
  // What is known now, then again with what was still to download or to read.
  const known = knownTripUpdates();
  let read = day.size;
  drawVehicles(m, s, lastVehicles, day, wanted);
  vehiclesDrawn = true;
  const again = async () => { await allStill(over); if (run === vehiclesRun && !mapCovered()) { read = day.size; drawVehicles(m, s, lastVehicles, day, wanted); } };
  if (late) live.then(again, () => {});
  times?.then(() => { if (knownTripUpdates() !== known) again(); }, () => {});
  await allStill(over);
  if (run !== vehiclesRun) return;
  await routesOf(wanted ?? m.routes.filter(r => r.type === 1 && r.net === TEC).map(r => r.index)).catch(() => {});
  await day.add(wanted ?? m.routes.keys(), over);
  if (day.size !== read) await again();
}

/** Brings the STIB lines on screen here, a few KB each the first time: the delays of a line are read against its timetable. */
async function stibOnScreen(m: Meta) {
  const box = appMap.map.getBounds(), ids = new Set(lastVehicles.filter(v => box.contains([v.lon, v.lat])).map(v => v.trip.routeId));
  await routesOf(m.routes.filter(r => r.net === "stib" && ids.has(r.id)).map(r => r.index)).catch(() => {});
}

/** Seconds late of the vehicles whose position is live, for those close enough on screen for it to show. */
function delaysOf(m: Meta, s: Stops, list: Vehicle[], day: DayTrips, updates: ReturnType<typeof knownTripUpdates>): (v: Vehicle) => number | undefined {
  const near = nearEnough() && !document.body.classList.contains("no-map");
  if (!updates || !near && !selectedTrip) return () => undefined;
  const byId = new Map(m.routes.map(r => [r.id, r])), box = near ? appMap.map.getBounds() : undefined;
  const wanted = (v: Vehicle) => !v.estimated && (v.trip.tripId && v.trip.tripId === selectedTrip || !!box?.contains([v.lon, v.lat]));
  const out = new Map<string, number>(), lines = new Set<Route>();
  for (const v of list) {
    const r = byId.get(v.trip.routeId);
    if (!r || !wanted(v)) continue;
    if (r.net === "stib") { lines.add(r); continue; }
    const trip = day.find(r.index, v.trip.tripId, v.trip.startDate);
    if (!trip) continue;
    // The delay at its next stop, as its page says it.
    const live = tripLive(m, s, Int32Array.from(trip.stops), Int32Array.from(trip.times), trip.date, updates.get(updateKey(v.trip.tripId, trip.date)), v);
    const next = live.find(x => x && !x.cancelled && !x.skipped && minutesUntil(trip.date, x.minutes) >= 0);
    if (next) out.set(v.id, next.delay);
  }
  // Those of a line are told apart by their order: all of them are needed, on screen or not.
  for (const r of lines) if (routeHere(r.index)) {
    const own = list.filter(v => v.trip.routeId === r.id && !v.estimated);
    for (const [id, delay] of stibDelays(s, own, compactRoute(r.index), [...updates.values()].filter(u => u.trip.routeId === r.id))) out.set(id, delay);
  }
  return v => out.get(v.id);
}

/** The times each live update gives its trip: the same at every drawing until the next update. Worked out again after a
 *  while all the same, an old delay no longer saying anything (CARRY_MINUTES in realtime.ts). */
const ranAs = new WeakMap<TripUpdate, { at: number; real: ReturnType<typeof realTimes> }>();
const RAN_MS = 30_000;

function drawVehicles(m: Meta, s: Stops, list: Vehicle[], day: DayTrips, wanted: number[] | undefined) {
  const byId = new Map(m.routes.map(r => [r.id, r]));
  const feature = (id: string, tripId: string, r: Route | undefined, lon: number, lat: number, from: "gps" | "delay" | "est", delay?: number): Feature => {
    const late = Math.round((delay ?? 0) / 60);
    const kind = kindOf(r), selected = selectedTrips ? selectedTrips.has(tripId) : !!selectedTrip && tripId === selectedTrip;
    return {
      type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] },
      properties: { id, trip: tripId, trips: r ? day.trips(r.index) : 0, line: r?.short ?? "", late: late ? `${late > 0 ? "+" : "−"}${Math.abs(late)} min` : "", kind, estimated: from === "est", tracked: from === "delay", color: vehicleColour(r?.net ?? TEC, kind, r?.short),
        icon: lineLook(r?.net ?? TEC, kind, r?.short) + (selected ? "-sel" : "") + `-${from}`, selected, faded: !!selectedTrip && !selected && !!tripId },
    };
  };
  const trips = selectedTrips;
  const updates = knownTripUpdates();
  // A trip whose delay is known stands where that puts it, stop by stop, once its line is here.
  const placed = day.at(s, brusselsNow().seconds, wanted, updates && ((id, date, stopsOf, trip) => {
    const update = updates.get(updateKey(id, date));
    if (!update) return undefined;
    const known = ranAs.get(update);
    if (known && Date.now() - known.at < RAN_MS) return known.real;
    const times = [trip.start];
    for (const gap of trip.gaps) times.push(times[times.length - 1] + gap);
    const real = realTimes(times, liveTimes(update, Array.from(stopsOf, i => fullStopId(m, s, i)), times, date));
    ranAs.set(update, { at: Date.now(), real });
    return real;
  }));
  const byDelay = new Set(placed.filter(e => e.delay !== undefined).map(e => e.tripId));
  list = list.filter(v => !v.estimated || !byDelay.has(v.trip.tripId));
  const shown = trips ? list.filter(v => trips.has(v.trip.tripId)) : selectedRoute ? list.filter(v => v.trip.routeId === selectedRoute) : list;
  const lateOf = delaysOf(m, s, shown, day, updates);
  const features = shown.map(v => feature(v.id, v.trip.tripId, byId.get(v.trip.routeId), v.lon, v.lat, !v.estimated ? "gps" : v.delay === undefined ? "est" : "delay", v.delay ?? lateOf(v)));
  // The others are placed from the timetable, unless a GPS position shows them already or the TEC cancelled them.
  const live = shown.filter(v => !v.estimated).length; let tracked = features.filter(f => f.properties.tracked).length;
  let estimated = shown.length - live - tracked;
  // The STIB does not say which trip a vehicle runs: it stands for its whole line, but not for the trip of a journey.
  for (const e of withoutLive(placed, trips ? list.filter(v => v.trip.tripId) : list)) {
    const { tripId } = e;
    if (trips && !trips.has(tripId)) continue;
    if (updates?.get(updateKey(tripId, e.date))?.trip.canceled || lijnCancelled(updateKey(tripId, e.date))) continue;
    if (e.delay === undefined) estimated++; else tracked++;
    // Its id is the trip page: a tap opens it, as for a live vehicle.
    features.push(feature(`#t/${e.route}/${e.pattern}/${encodeURIComponent(e.trip)}/${e.date}/${e.position}`, tripId, m.routes[e.route], e.lon, e.lat, e.delay === undefined ? "est" : "delay", e.delay));
  }
  appMap.vehicles(features, !!selectedRoute || !!trips);
  // Under the button, what the map shows now, in the app's words; the whole count is on hover.
  const problem = status("vehicle-position");
  const line = selectedRoute ? byId.get(selectedRoute)?.short : undefined, selection = !!trips || !!selectedRoute;
  const where = trips ? tr(" sur ce trajet") : selectedRoute ? tr(" sur cette ligne") : "";
  $("#vehicles-label").textContent = `${tr("Véhicules")}${line ? ` · ${line}` : ""}`;
  $("#vehicles-chip").title = (problem ?? trn(live, "{0} véhicule en direct", "{0} véhicules en direct") + where) +
    (tracked ? ` · ${trn(tracked, "{0} véhicule placé d’après son retard en direct (anneau vert)", "{0} véhicules placés d’après leur retard en direct (anneau vert)")}` : "") +
    (estimated ? ` · ${trn(estimated, "{0} véhicule estimé d’après les horaires (icône avec horloge)", "{0} véhicules estimés d’après les horaires (icône avec horloge)")}` : "");
  drawLiveCaption = () => { $("#live-text").textContent = liveCaption(features, selection, list.length ? undefined : problem); };
  drawLiveCaption();
}

// ---------- views ----------
async function home() {
  const left = viewLeft();
  selectedTrip = undefined;
  appMap.route([]);
  // The bare map: its panel is hidden, nothing to list (nearby stops are one tap away on "Arrêts proches").
  if (document.body.classList.contains("home")) { view.innerHTML = ""; return; }
  // The map too: the stops are those around its centre.
  if (mapComing) loading();
  const [m, s] = await Promise.all([meta(), stops(), mapComing]);
  if (left.aborted) return;
  const favs = favourites().map(f => placeOfStopId(s, f.stopId)).filter(place => place >= 0);
  view.innerHTML = `
    <div class="pad">
      <div class="section"><h2>${tr("Arrêts proches")}</h2><button id="near" class="square" aria-label="${tr("Autour de ma position")}" title="${tr("Autour de ma position")}">${icon("locate")}</button><a class="close" href="#">${tr("Fermer")}</a></div>
      <p id="near-note" class="muted small">${document.body.classList.contains("no-map") ? tr("Autour de Charleroi : touchez la cible pour les arrêts autour de vous.") : tr("Dans un rayon de 2 km autour du centre de la carte.")}</p>
      <div id="nearby" class="card"></div>
      ${favs.length ? `<h3>${tr("Favoris")}</h3><div class="card">${favs.slice(0, 5).map(place => placeRow(s, place, "")).join("")}</div>` : ""}
    </div>`;

  // Nearby stops follow the map, like the phone's "Arrêts proches" (no location permission needed).
  const box = $("#nearby");
  const showNearby = () => {
    if (!box.isConnected) return;
    if (appMap.map.getZoom() < 11) {
      box.innerHTML = `<p class="empty">${tr("Zoomez sur la carte pour voir les arrêts proches.")}</p>`;
      return;
    }
    const c = appMap.map.getCenter();
    const seen = new Set<number>();
    const places = nearby(s, c.lat, c.lng, 2000).map(n => ({ ...n, place: s.place[n.stop] }))
      .filter(n => !seen.has(n.place) && seen.add(n.place)).slice(0, 12);
    box.innerHTML = places.length
      ? places.map(n => placeRow(s, n.place, distance(n.meters))).join("")
      : `<p class="empty">${tr("Aucun arrêt dans un rayon de 2 km.")}</p>`;
    box.insertAdjacentHTML("beforeend", offers([{ lat: c.lat, lon: c.lng }]));
  };
  appMap.map.on("moveend", showNearby);
  left.addEventListener("abort", () => appMap.map.off("moveend", showNearby));
  showNearby();
  $("#near").addEventListener("click", () => locate((lat, lon) => {
    $("#near-note").textContent = tr("Autour de votre position.");
    appMap.map.flyTo({ center: [lon, lat], zoom: 15 });
  }));
}

const distance = (meters: number) => meters < 1000 ? `${Math.round(meters / 10) * 10} m` : `${decimal(meters / 1000, 1)} km`;

/** Lines whose number starts with the query (or whose name contains it), shortest numbers first. */
function searchLines(m: Meta, query: string, limit: number): Route[] {
  const q = fold(query);
  if (!q) return [];
  const exact = (r: Route) => fold(r.short) === q;
  return m.routes.filter(r => fold(r.short).startsWith(q) || (q.length > 3 && fold(r.long).includes(q)))
    .sort((a, b) => Number(exact(b)) - Number(exact(a)) || a.short.length - b.short.length || a.short.localeCompare(b.short, "fr", { numeric: true }))
    .slice(0, limit);
}
const lineRow = (r: Route) => `<a class="row" href="#l/${r.index}">${badge(r)}<span class="grow">${modeName(r)}${lineZone(r)}<small>${netTag(r.net)}${esc(longName(r))}</small></span>${icon("chevron")}</a>`;
/** De Lijn has the same numbers in each province: " · Limburg". */
const lineZone = (r: Route) => { const zone = r.net === "delijn" && shownMeta && zoneOf(shownMeta, r); return zone ? ` · ${esc(zone.name)}` : ""; };
/** A row and its star side by side, as in the app's lists. */
const starred = (row: string, on: boolean, attribute: string, name: string) => `<div class="row-wrap">${row}
  <button class="star${on ? " on" : ""}" ${attribute} aria-pressed="${on}" aria-label="${esc(name)}" title="${esc(name)}">${icon(on ? "starOn" : "star")}</button></div>`;
const lineStarRow = (r: Route, row = lineRow(r)) => {
  const on = favouriteLines().some(f => f.routeId === r.id);
  return starred(row, on, `data-fav-line="${r.index}"`, tr(on ? "Retirer la ligne {0} des favoris" : "Ajouter la ligne {0} aux favoris", r.short));
};
// The stars of the lists. In Favoris the row goes away with its star; elsewhere only the star changes.
view.addEventListener("click", async event => {
  const star = (event.target as Element).closest<HTMLElement>("[data-fav-line], [data-fav-stop]");
  if (!star) return;
  if (star.dataset.favStop) saveFavourites(favourites().filter(f => f.stopId !== star.dataset.favStop));
  else {
    const line = (await meta()).routes[Number(star.dataset.favLine)];
    toggleFavouriteLine({ routeId: line.id, short: line.short });
    if (hash() !== "#f") {
      const row = star.closest(".row-wrap")!;
      row.outerHTML = lineStarRow(line);
      view.querySelector<HTMLElement>(`[data-fav-line="${line.index}"]`)?.focus();
      return;
    }
  }
  await favouritesView();
  focusView();
});

function locate(done: (lat: number, lon: number) => void) {
  if (!navigator.geolocation) return alert(tr("Géolocalisation indisponible sur cet appareil."));
  navigator.geolocation.getCurrentPosition(p => done(p.coords.latitude, p.coords.longitude),
    () => alert(tr("Position refusée ou indisponible.")), { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
}

async function placeView(place: number) {
  const left = viewLeft();
  selectedTrip = undefined;
  const [m, s] = await Promise.all([meta(), stops()]);
  if (left.aborted) return;
  if (!s.placeName[place]) return home();
  const own = s.placeStops[place];
  const fav = favourites().some(f => own.includes(s.id.indexOf(f.stopId)));
  view.innerHTML = `
    ${head(tr("Arrêt"))}
    <div class="pad">
      <div class="section">
        <div class="grow"><p class="title">${esc(s.placeName[place])}</p>
          <span class="muted">${netTag(placeNet(s, place))}${trn(own.length, "{0} point d’arrêt", "{0} points d’arrêt")}</span></div>
        <button id="fav" class="square${fav ? " on" : ""}" aria-label="${fav ? tr("Retirer des favoris") : tr("Ajouter aux favoris")}" aria-pressed="${fav}">${icon(fav ? "starOn" : "star")}</button>
      </div>
      <div class="actions">
        <a class="go-here" href="#j//${place}">${icon("directions")} ${tr("Aller ici")}</a>
        <a class="outline" href="#j/${place}/">${icon("up")} ${tr("Partir d’ici")}</a>
      </div>
      <hr>
      <div class="section"><h3>${tr("Prochains départs")}</h3><button id="reload" class="square" aria-label="${tr("Actualiser les départs")}">${icon("refresh")}</button></div>
      <p id="deps-note" class="muted small">${tr("Horaires prévus pour les 3 prochaines heures, avec les retards en direct ; heure belge.")}</p>
      <div id="lines" class="chips" role="group" aria-label="${tr("Filtrer par ligne")}"></div>
      <div id="deps" class="card"><p class="empty">${tr("Chargement des horaires…")}</p></div>
    </div>`;
  $("#fav").addEventListener("click", () => {
    const list = favourites().filter(f => !own.includes(s.id.indexOf(f.stopId)));
    if (!fav) list.unshift({ stopId: s.id[own[0]], name: s.placeName[place] });
    saveFavourites(list);
    placeView(place);
  });
  const points = own.map(i => [s.lon[i], s.lat[i]] as [number, number]);
  appMap.route(own.map(i => ({ type: "Feature", geometry: { type: "Point", coordinates: [s.lon[i], s.lat[i]] }, properties: { stop: i, main: true } })));
  appMap.fit(points, 17);

  let list: Departure[] = [];
  /** Departures after the next three hours (later today, tomorrow…), only when the next three hours have few. */
  let later: Departure[] = [];
  let only: number | undefined; // route index chosen in the line filter
  const box = $("#deps");
  const lines = $("#lines");
  const drawLines = () => {
    const routes = [...new Map([...list, ...later].map(d => [d.route.index, d.route])).values()]
      .sort((a, b) => rank(a) - rank(b) || a.short.localeCompare(b.short, "fr", { numeric: true }));
    lines.hidden = routes.length < 2;
    lines.innerHTML = `<button class="chip${only === undefined ? " on" : ""}" data-r="" aria-pressed="${only === undefined}">${tr("Toutes")}</button>` +
      routes.map(r => `<button class="chip${only === r.index ? " on" : ""}" data-r="${r.index}" aria-pressed="${only === r.index}">${plate(kindOf(r))}${kindOf(r) === "bus" || namedM(r) ? "" : `<span class="sr-only">${modeName(r)} </span>`}${esc(r.short)}</button>`).join("");
  };
  lines.addEventListener("click", e => {
    const chip = (e.target as HTMLElement).closest<HTMLElement>("[data-r]");
    if (!chip) return;
    only = chip.dataset.r ? Number(chip.dataset.r) : undefined;
    drawLines();
    draw(lastUpdates); // at once, with the delays already known
  });
  let lastUpdates: Awaited<ReturnType<typeof tripUpdates>> | null = null;
  // Draws the timetable at once (updates === null while the live feed loads), then again with live delays.
  const draw = (updates: Awaited<ReturnType<typeof tripUpdates>> | null) => {
    if (!box.isConnected) return;
    const rows = list.map(d => {
      const live = updates ? liveTimes(updates.get(updateKey(fullTripId(m, d.route, d.trip), d.date)), [...d.pattern.stops].map(i => fullStopId(m, s, i)), d.trip.times, d.date)[d.position] : undefined;
      return { d, live };
    }).filter(({ d, live }, _, all) => !(d.route.net === "stib" && (!live || live.carried) && alreadyGone(d, all)) && (only === undefined || d.route.index === only) && minutesUntil(d.date, live ? live.minutes : d.minutes) >= -1)
      // The STIB and De Lijn: as they will come, delays included. The TEC keeps the order of its timetable.
      .sort((a, b) => a.d.route.net === "tec" && b.d.route.net === "tec" ? 0 : epochOf(a.d.date, a.live?.minutes ?? a.d.minutes) - epochOf(b.d.date, b.live?.minutes ?? b.d.minutes));
    const row = (d: Departure, live: Live | undefined, countdown = true) => `
      <a class="row dep" href="#t/${d.route.index}/${d.pattern.index}/${encodeURIComponent(d.trip.id)}/${d.date}/${d.position}">
        ${badge(d.route)}
        <span class="grow">${esc(d.pattern.headsign || s.name[d.pattern.stops[d.pattern.stops.length - 1]])}<small>${esc(stopLabel(s, d.stop))}</small></span>
        ${timeCell(d.date, d.minutes, live, countdown)}${icon("chevron")}
      </a>`;
    const next = later.filter(d => only === undefined || d.route.index === only);
    let lastDay = "";
    const laterRows = next.slice(0, 12).map(d => {
      const day = dayLabel(epochOf(d.date, d.minutes));
      const label = day !== lastDay ? `<p class="results-label day-label">${esc(day)}</p>` : "";
      lastDay = day;
      return label + row(d, undefined, false);
    }).join("");
    $("#deps-note").textContent = rows.length || !next.length
      ? tr("Horaires prévus pour les 3 prochaines heures, avec les retards en direct ; heure belge.")
      : tr("Aucun départ dans les 3 prochaines heures. Prochains passages prévus, heure belge :");
    const problem = updates === null ? undefined : status("trip-update", placeNet(s, place));
    // Redrawn every 30 seconds: the keyboard focus stays on the same departure.
    const focusedHref = box.contains(document.activeElement) ? (document.activeElement as HTMLElement).getAttribute("href") : null;
    box.innerHTML = rows.slice(0, 40).map(({ d, live }) => row(d, live)).join("")
      + (rows.length ? (updates && !problem ? "" : `<p class="empty small">${updates === null ? tr("Chargement des retards en direct…") : `${tr("{0} : horaires théoriques.", esc(problem ?? tr("Temps réel indisponible")))}`}</p>`) : "")
      + laterRows
      || `<p class="empty">${esc(coverageEnd(m, brusselsNow().date, 7, s.network[own[0]]) ?? tr("Aucun passage prévu dans les sept prochains jours."))}</p>`;
    if (focusedHref) [...box.querySelectorAll<HTMLElement>("a")].find(a => a.getAttribute("href") === focusedHref)?.focus({ preventScroll: true });
  };
  let shown = false;
  const render = async () => {
    if (!shown) { shown = true; draw(null); }
    lastUpdates = await tripUpdates();
    await still(left);
    draw(lastUpdates);
  };
  const load = async () => {
    const now = brusselsNow();
    list = await departures(own, now.date, now.minutes - 2, now.minutes + 180, 80);
    later = list.length < 6 ? await laterDepartures(own, now.date, now.minutes + 181) : [];
    if (shown) await still(left);
    if (left.aborted) return;
    drawLines();
    await render();
  };
  $("#reload").addEventListener("click", () => load());
  await load();
  // Left meanwhile, or drawn again (its star): the timer belongs to the view shown now.
  if (!left.aborted && box.isConnected) poll(load);
}

/** The STIB announces the next vehicles of each line: one due before the first of them, but not announced, has gone. */
const alreadyGone = (d: Departure, all: { d: Departure; live: Live | undefined }[]) => {
  const announced = all.filter(x => x.live && !x.live.carried && x.d.route === d.route && x.d.stop === d.stop).map(x => epochOf(x.d.date, x.live!.minutes));
  return announced.length > 0 && Math.min(...announced) > epochOf(d.date, d.minutes);
};

/** Departures after `from` today, then on the next days, until a dozen are found or a week has been looked at. */
async function laterDepartures(at: number[], date: string, from: number): Promise<Departure[]> {
  const out: Departure[] = [];
  // Today until midnight; the next days from 00:00 (their night trips come with the day before, once).
  if (from < 1440) out.push(...await departures(at, date, from, 1439, 20));
  for (let day = 1; day <= 7 && out.length < 12; day++) out.push(...await departures(at, addDays(date, day), 0, 1439, 20));
  return out;
}

/** "Plus tard aujourd’hui", "Demain" or "Mercredi 16 décembre", for a moment in Brussels. */
function dayLabel(epoch: number): string {
  const today = brusselsNow().date, that = brusselsNow(epoch).date;
  if (that === today) return tr("Plus tard aujourd’hui");
  if (that === addDays(today, 1)) return tr("Demain");
  const text = new Intl.DateTimeFormat(LOCALE, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${that}T12:00:00Z`));
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The same inside a sentence; English keeps the capitals of days and months. */
const lowerDay = (label: string) => LANG === "en" && label !== tr("Demain") && label !== tr("Plus tard aujourd’hui") ? label : label.toLowerCase();

/** A long press on the map, or a place found by address: where it is, the stops around, and a journey to or from it. */
async function pinView(lat: number, lon: number, label?: string) {
  const left = viewLeft();
  selectedTrip = undefined;
  const s = await stops();
  if (left.aborted) return;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return home();
  appMap.route([]);
  appMap.pin([lat, lon]);
  const title = label || tr("Repère sur la carte");
  const seen = new Set<number>();
  const near = nearby(s, lat, lon, 800).filter(n => !seen.has(s.place[n.stop]) && seen.add(s.place[n.stop])).slice(0, 8);
  view.innerHTML = `${head(label ? tr("Lieu") : tr("Repère sélectionné"))}
    <div class="pad">
      <p class="title">${esc(title)}</p>
      <span class="muted small">${decimal(lat, 5)} · ${decimal(lon, 5)}</span>
      <div class="actions">
        <button class="go-here" data-end="to">${icon("directions")} ${tr("Itinéraire vers ici")}</button>
        <button class="outline" data-end="from">${icon("up")} ${tr("Partir d’ici")}</button>
      </div>
      <h3>${tr("Arrêts proches")}</h3>
      <div class="card">${near.length ? near.map(n => placeRow(s, s.place[n.stop], distance(n.meters))).join("") : `<p class="empty">${tr("Aucun arrêt dans un rayon de 800 m.")}</p>`}${offers([{ lat, lon }])}</div>
    </div>`;
  view.querySelectorAll<HTMLButtonElement>("[data-end]").forEach(b => b.addEventListener("click", async () => {
    const end = b.dataset.end as "from" | "to";
    journeyState[end] = await placeFromPoint(title, lat, lon);
    journeyState.results = undefined;
    go("#j");
  }));
  appMap.fit([[lon, lat]], Math.max(15, appMap.map.getZoom()));
}

/** A tram is drawn green, the metro of Charleroi purple, that of Brussels in the colour of each line; buses: the STIB orange, De Lijn ochre; TEC buses keep the map's own colour. */
const lineColour = (r: Route): { color?: string } => { const color = routeColour(r.net, kindOf(r), r.short); return color ? { color } : {}; };

/** Said at the stops where the TEC does not let passengers get on, or off (near Brussels or the border, say). */
const accessNote = (p: Pattern, position: number) => {
  const on = canBoard(p, position), off = canAlight(p, position);
  return on && off ? "" : `<small>${on ? tr("Montée uniquement") : off ? tr("Descente uniquement") : tr("Ni montée ni descente")}</small>`;
};

async function tripView(routeIndex: number, patternIndex: number, tripId: string, date: string, position: number) {
  const left = viewLeft();
  const [m, s, timetable] = await Promise.all([meta(), stops(), route(routeIndex)]);
  if (left.aborted) return;
  const pattern: Pattern | undefined = timetable.patterns[patternIndex];
  const trip = pattern?.trips.find(t => t.id === tripId);
  if (!pattern || !trip) return home();
  const r = m.routes[routeIndex];
  selectedRoute = r?.id;
  selectedTrip = fullTripId(m, r, trip);
  const ids = [...pattern.stops].map(i => fullStopId(m, s, i));
  view.innerHTML = `
    <div class="head trip-head"><a href="#" class="square" aria-label="${tr("Retour")}" data-back>${icon("back")}</a>
      ${badge(r, "blue")}<div class="grow"><h2><span class="sr-only">${tr("Course")} </span>${tr("Vers {0}", esc(headsignOf(s, pattern)))}</h2><small id="estimated" class="muted" hidden>${tr("Position estimée")}</small></div>
      <a class="square" href="#l/${r.index}/${pattern.index}/${date}/${encodeURIComponent(trip.id)}" aria-label="${tr("Fiche horaire de la ligne")}" title="${tr("Fiche horaire de la ligne")}">${icon("timetable")}</a>${sizeButton()}</div>
    <ol id="stops" class="timeline"></ol>`;
  const coords = [...pattern.stops].map(i => [s.lon[i], s.lat[i]] as [number, number]);
  appMap.route([
    { type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: lineColour(r) },
    ...[...pattern.stops].map((stop, i) => ({ type: "Feature", geometry: { type: "Point", coordinates: coords[i] }, properties: { stop, main: i === position, ...lineColour(r) } }) as Feature),
  ]);
  appMap.fit(coords);
  const list = $("#stops");
  const draw = (updates: Awaited<ReturnType<typeof tripUpdates>>, buses?: Map<string, Vehicle>) => {
    if (!list.isConnected) return;
    const update = updates?.get(updateKey(selectedTrip!, date));
    const live = tripLive(m, s, pattern.stops, trip.times, date, update, buses?.get(selectedTrip!));
    // On its way: where its position on the map comes from. The STIB gives those of a line without saying which trip they are.
    const from = buses?.has(selectedTrip!) || r.net === "stib" && !status("vehicle-position", "stib") ? "gps" : live.some(Boolean) ? "delay" : "est";
    $("#estimated").innerHTML = `${mark(from)} ${from === "gps" ? tr("Position en direct") : from === "delay" ? tr("Position calculée d’après le retard") : tr("Position estimée")}`;
    $("#estimated").hidden = !buses || !!update?.trip.canceled ||
      minutesUntil(date, trip.times[0]) > 0 || minutesUntil(date, trip.times[trip.times.length - 1]) <= 0;
    list.innerHTML = [...pattern.stops].map((stop, i) => {
      const past = minutesUntil(date, live[i]?.minutes ?? trip.times[i]) < 0;
      return `<li class="${past ? "past" : ""} ${i === position ? "here" : ""}">
        ${atCell(trip.times[i], live[i])}<a href="#p/${s.place[stop]}" class="name">${esc(s.name[stop])}${accessNote(pattern, i)}</a>${icon("chevron")}</li>`;
    }).join("");
  };
  const render = async () => {
    const [updates, buses] = await Promise.all([tripUpdates(), vehicles().catch(() => [] as Vehicle[])]);
    await still(left);
    if (left.aborted) return;
    draw(updates, busesByTrip(buses));
    refreshVehicles().catch(() => {});
  };
  // Timetable first, so the stops show at once; live delays follow when the feed arrives.
  draw(undefined);
  // Bring the boarding stop into view, as the phone does, instead of always starting at the first stop.
  // Near the top (scroll-margin in styles.css), one stop above it: the same place whatever height the sheet slides to.
  list.children[position]?.scrollIntoView({ block: "start" });
  render();
  poll(render);
}

/** The mark of a vehicle on the map (map.ts): where its position comes from. */
const mark = (from: "gps" | "delay" | "est") => `<svg class="mark ${from}" viewBox="0 0 12 12" aria-hidden="true">${from === "est" ? '<circle cx="6" cy="6" r="5.5"/><path d="M6 3v3l2 1.2"/>' : `<circle cx="6" cy="6" r="${from === "gps" ? 5 : 3.8}"/>`}</svg>`;

/** What the marks of the map mean, one tap away under "Véhicules". */
function setupLegend() {
  const button = $("#live"), box = $("#legend");
  box.innerHTML = `<p>${mark("gps")}<span><b>${tr("Position en direct")}</b>${tr("Envoyée par le véhicule ou son réseau.")}</span></p>
    <p>${mark("delay")}<span><b>${tr("Position calculée")}</b>${tr("D’après son retard en direct : le réseau ne donne pas sa position.")}</span></p>
    <p>${mark("est")}<span><b>${tr("Position estimée")}</b>${tr("D’après l’horaire seul, sans info en direct.")}</span></p>
    <p class="muted">${tr("De près, le retard s’affiche sous le numéro.")}</p>`;
  const show = (on: boolean) => { box.hidden = !on; button.setAttribute("aria-expanded", String(on)); };
  button.addEventListener("click", () => show(!!box.hidden));
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !box.hidden) { show(false); button.focus(); } });
  document.addEventListener("pointerdown", e => { if (!box.hidden && !(e.target as Element).closest?.("#legend, #live")) show(false); });
}

/** The options of the map, behind one button on phones: the vehicles, the detailed map, the networks. */
function setupMapMenu() {
  const button = $("#map-options"), tools = $("#map-tools"), detailed = $("#detailed-chip");
  const show = (on: boolean) => { tools.classList.toggle("menu", on); button.setAttribute("aria-expanded", String(on)); };
  const open = () => tools.classList.contains("menu");
  button.addEventListener("click", () => show(!open()));
  document.addEventListener("keydown", e => { if (e.key === "Escape" && open()) { show(false); button.focus(); } });
  document.addEventListener("pointerdown", e => { if (open() && !(e.target as Element).closest?.("#map-menu, #map-options")) show(false); });
  $("#networks-chip").addEventListener("click", () => show(false));
  detailed.setAttribute("aria-pressed", String(detailedMap()));
  detailed.addEventListener("click", () => chooseDetailed(!detailedMap()));
}
function chooseDetailed(on: boolean) {
  setDetailedMap(on);
  $("#detailed-chip").setAttribute("aria-pressed", String(on));
  appMap.detailed(on);
}

/** Column titles above a list of stops. */
const TIMELINE_HEAD = `<div class="tl-head" aria-hidden="true"><span>${tr("Horaire")}</span><span>${tr("Arrêt")}</span></div>`;

async function vehicleView(id: string) {
  const left = viewLeft();
  const [m, list] = await Promise.all([meta(), vehicles(true)]);
  const v = list.find(x => x.id === id);
  const r = v && m.routes.find(x => x.id === v.trip.routeId);
  if (!v || !r) return;
  const [t, s] = await Promise.all([route(r.index), stops()]);
  // Another page opened while this one was looked up: it stays.
  if (left.aborted) return;
  if (r.net === "stib") {
    const p = tripOfVehicle(m, s, t, v);
    return go(p ? `#t/${r.index}/${p.pattern.index}/${encodeURIComponent(p.trip.id)}/${p.date}/${p.position}` : `#l/${r.index}`);
  }
  const date = `${v.trip.startDate.slice(0, 4)}-${v.trip.startDate.slice(4, 6)}-${v.trip.startDate.slice(6, 8)}`;
  const same = t.patterns.flatMap(p => p.trips.filter(x => fullTripId(m, r, x) === v.trip.tripId).map(x => ({ p, x })));
  const found = same.find(({ x }) => runs(m, x.service, date)) ?? same[0];
  if (found) go(`#t/${r.index}/${found.p.index}/${encodeURIComponent(found.x.id)}/${date}/${Math.max(0, (v.stopSequence ?? 1) - 1)}`);
  else if (r.net !== TEC) go(`#l/${r.index}`);
}

// Journey planner state survives navigation to trip details and back. "when" is empty for "leave now".
const journeyState: {
  from?: Place; to?: Place; results?: Journey[]; when?: string; note?: string; date?: string; sort: Sort; open?: string;
  /** "Arriver à" rather than "Partir à" (with `when`); `by` is the arrival time of the results shown, in minutes. */
  arrive?: boolean; by?: number;
  /** The journey advised, so that it stays first through small changes of the live times. */
  first?: string;
  /** The order the list was last drawn in: kept for whoever is reading further down. */
  order?: string[];
} = { sort: "best" };
/** What was in the two fields when a network was added (activate). */
let typed: { from: string; to: string; active: "from" | "to" } | undefined;
const nowValue = () => { const n = brusselsNow(); return `${n.date}T${clock(n.minutes)}`; };

// ---------- journey search in a worker (the page stays fluid), on the page when workers are not available ----------
let plannerWorker: Worker | null | undefined;
let planSeq = 0;
const planWaiting = new Map<number, { resolve: (j: Journey[]) => void; reject: (e: unknown) => void; progress: (lines: number) => void }>();
const inlinePlan = (arrive: boolean, from: Place, to: Place, date: string, minutes: number, progress: (lines: number) => void, live?: LiveAnswers) =>
  (arrive ? planArriving : plan)(from, to, date, minutes, { onProgress: progress, live });

/** Live data says something about the next two hours; a slow relay does not hold a search back. */
async function liveFor(date: string, minutes: number): Promise<LiveAnswers | undefined> {
  if (Math.abs(epochOf(date, minutes) - Date.now()) > 2 * 3600_000) return undefined;
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(undefined), 4000);
    liveAnswers().catch(() => undefined).then(answers => { clearTimeout(timer); resolve(answers); });
  });
}

/** Starts the worker, which brings its script and the stops at once: a search that waits for the map or for the live
 *  data then only has the journeys left to work out. */
function startPlanner() {
  if (plannerWorker === undefined) {
    try {
      plannerWorker = new Worker(new URL("./planner.worker.ts", import.meta.url), { type: "module" });
      plannerWorker.onmessage = async (e: MessageEvent<{ id: number; progress?: number; journeys?: SavedJourney[]; error?: string } | { need: number; network: string; hashes: string[] }>) => {
        if ("need" in e.data) {
          const { need, network, hashes } = e.data;
          // Dozens of lines one by one take longer than the whole network, which syncOffline is about to bring.
          const soon = hashes.length > 20 && network === TEC && !saveData();
          const parts = await linesFromWhole(network, hashes, soon).catch(() => []);
          plannerWorker?.postMessage({ need, parts } satisfies PageParts);
          return;
        }
        const waiting = planWaiting.get(e.data.id);
        if (!waiting) return;
        if (e.data.progress !== undefined) return waiting.progress(e.data.progress);
        planWaiting.delete(e.data.id);
        if (e.data.error) return waiting.reject(new Error(e.data.error));
        const list = await Promise.all((e.data.journeys ?? []).map(loadJourney));
        waiting.resolve(list.filter((j): j is Journey => !!j));
      };
      // A worker that cannot start (old browser, blocked script): every waiting search runs on the page instead.
      plannerWorker.onerror = () => {
        plannerWorker = null;
        for (const [, w] of planWaiting) w.reject(new Error("worker"));
        planWaiting.clear();
      };
      plannerWorker.postMessage({ base: `${APP}data/`, networks: chosenNetworks() } satisfies PlannerFiles);
    } catch { plannerWorker = null; }
  }
}

/** Searches going on, and what waits for the last one to end: a download in the background would share the connection. */
let searches = 0;
const afterSearches = new Set<() => void>();
const noSearch = () => new Promise<void>(resolve => { if (searches) afterSearches.add(resolve); else resolve(); });
const searchOver = () => { if (--searches) return; for (const go of afterSearches) go(); afterSearches.clear(); };

/** The lines between two places start coming before the live data is there. A failure shows in the search itself. */
function bringLinesFor(from: Place, to: Place) {
  startPlanner();
  if (plannerWorker) plannerWorker.postMessage({ base: `${APP}data/`, networks: chosenNetworks(), lines: [from, to] } satisfies PlannerFiles);
  else bringLines(from, to).catch(() => {});
}

function planInBackground(arrive: boolean, from: Place, to: Place, date: string, minutes: number, progress: (lines: number) => void, live?: LiveAnswers): Promise<Journey[]> {
  startPlanner();
  if (!plannerWorker) return inlinePlan(arrive, from, to, date, minutes, progress, live);
  const id = ++planSeq;
  const base = `${APP}data/`;
  return new Promise<Journey[]>((resolve, reject) => {
    planWaiting.set(id, { resolve, reject, progress });
    plannerWorker!.postMessage({ id, base, networks: chosenNetworks(), arrive, from, to, date, minutes, live });
  }).catch(error => {
    if (plannerWorker !== null) throw error;
    return inlinePlan(arrive, from, to, date, minutes, progress, live);
  });
}

/** What makes a search pointless, with the Android app's words; undefined when it can run. */
function journeyProblem(m: Meta, s: Stops, date: string, minutes: number): string | undefined {
  const from = journeyState.from!, to = journeyState.to!;
  const [aLat, aLon] = centreOf(s, from), [bLat, bLon] = centreOf(s, to);
  const same = (!!from.ref && JSON.stringify(from.ref) === JSON.stringify(to.ref)) || distanceMeters(aLat, aLon, bLat, bLon) < 30;
  if (same) return tr("Choisissez deux points différents.");
  // Wallonia and around (the same box as the place search).
  const outside = (p: Place) => p.label === tr("Ma position") && p.lat !== undefined && p.lon !== undefined &&
    (p.lat < 49.25 || p.lat > 51.65 || p.lon < 2.45 || p.lon > 6.75);
  if (outside(from) || outside(to)) return tr("Votre position est hors de la zone de recherche.");
  if (journeyState.when && epochOf(date, minutes) < Date.now() - 60_000) {
    return journeyState.arrive ? tr("Choisissez une heure d’arrivée à venir.") : tr("Choisissez une heure de départ à venir.");
  }
  const { first, last } = calendarRange(m);
  if (date < first || date > last) {
    return tr("Les horaires chargés ne couvrent pas cette date : ils vont du {0} au {1}. Une nouvelle version sera chargée dès sa publication.", longDay(first), longDay(last));
  }
  return undefined;
}

/** « 31 janvier », « 1er février »; "31 January", "31 januari". */
const longDay = (d: string) =>
  new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`)).replace(/^1 /, LANG === "fr" ? "1er " : "1 ");

/** The loaded timetable ends within `days` days of `date` (the nightly update did not run): says until when it goes. */
function coverageEnd(m: Meta, date: string, days: number, network: number): string | undefined {
  const { last } = calendarRange(m, network);
  if (last >= addDays(date, days)) return undefined;
  return last < date
    ? tr("Les horaires chargés se sont arrêtés le {0}. Les suivants seront chargés dès leur publication.", longDay(last))
    : tr("Les horaires chargés s’arrêtent le {0}. Les suivants seront chargés dès leur publication.", longDay(last));
}

/** A link that reopens this journey: both ends (stop or point) and the chosen time, nothing else. */
function journeyLink(): string | undefined {
  const f = journeyState.from, t = journeyState.to;
  if (!f?.ref || !t?.ref) return undefined;
  // A position is shared as a plain point, rounded to about ten metres, under a neutral name.
  const end = (p: Place) => ({ l: p.label === tr("Ma position") ? tr("Point de départ") : p.label, r: p.ref!.kind === "point" ? { kind: "point", lat: +p.ref!.lat.toFixed(4), lon: +p.ref!.lon.toFixed(4) } : p.ref });
  const data: Record<string, unknown> = { f: end(f), t: end(t) };
  if (journeyState.when) { data.w = journeyState.when; if (journeyState.arrive) data.a = 1; }
  return `${APP}#js/${encodeURIComponent(JSON.stringify(data))}`;
}

function shareJourney() {
  const url = journeyLink();
  if (url) return share(tr("Itinéraire {0} → {1}", journeyState.from!.label, journeyState.to!.label), url, "journey");
}

/** The phone's own share menu, or the link copied on computers. */
async function share(title: string, url: string, what: "journey" | "line") {
  try {
    if (navigator.share && !wide()) return await navigator.share({ title, url });
    await navigator.clipboard.writeText(url);
    appMap.toast(tr(what === "journey" ? "Lien du trajet copié." : "Lien de la ligne copié."));
  } catch (error) {
    if ((error as Error)?.name !== "AbortError") prompt(tr(what === "journey" ? "Copiez le lien du trajet :" : "Copiez le lien de la ligne :"), url);
  }
}

/** Opens a shared journey link, then shows it as the itinerary page. */
async function openSharedJourney(text: string) {
  const left = viewLeft();
  try {
    const data = JSON.parse(decodeURIComponent(text)) as { f: { l: string; r: PlaceRef }; t: { l: string; r: PlaceRef }; w?: string; a?: number };
    const valid = (r: PlaceRef) => r && (r.kind === "stop" ? typeof r.stopId === "string" : Number.isFinite(r.lat) && Number.isFinite(r.lon));
    if (!valid(data.f?.r) || !valid(data.t?.r)) throw new Error("bad link");
    const [from, to] = await Promise.all([placeFromRef(String(data.f.l).slice(0, 120), data.f.r), placeFromRef(String(data.t.l).slice(0, 120), data.t.r)]);
    if (left.aborted) return;
    if ((!from && data.f.r.kind === "stop" && bringNetwork(data.f.r.stopId)) || (!to && data.t.r.kind === "stop" && bringNetwork(data.t.r.stopId))) return;
    if (!from || !to) throw new Error("stop gone");
    const when = typeof data.w === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(data.w) && epochOf(...whenParts(data.w)) > Date.now() - 60_000 ? data.w : "";
    Object.assign(journeyState, { from, to, results: undefined, when, arrive: !!when && data.a === 1 });
  } catch {
    if (left.aborted) return;
    appMap.toast(tr("Ce lien de trajet n’est plus valable : un arrêt a peut-être changé."));
  }
  rename("#j");
  await journeyView();
}
const whenParts = (w: string): [string, number] => { const [d, t] = w.split("T"); const [h, m] = t.split(":").map(Number); return [d, h * 60 + m]; };

/** The position without asking: only when the browser already allows it (no prompt, no error message). */
async function quietPosition(): Promise<{ lat: number; lon: number } | undefined> {
  try {
    if ((await navigator.permissions?.query({ name: "geolocation" }))?.state !== "granted") return undefined;
    return await new Promise(resolve => navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }), () => resolve(undefined),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }));
  } catch { return undefined; }
}

/** "1 h 05" or "42 min". */
const duration = (exact: number) => {
  const minutes = Math.round(exact); // live times have seconds
  return minutes >= 60 ? `${Math.floor(minutes / 60)} ${tr("h")} ${String(minutes % 60).padStart(2, "0")}` : `${minutes} min`;
};
const changes = (j: Journey) => !j.legs.length ? tr("à pied") : j.transfers.length === 0 ? tr("direct") : trn(j.transfers.length, "{0} correspondance", "{0} correspondances");
const delayText = (delay: number) => delay > 0 ? `+${delay} min` : delay < 0 ? `${delay} min` : tr("à l’heure");

/** Live times of a leg's boarding and alighting stops, in minutes on the journey's date. */
function legLive(m: Meta, s: Stops, l: Leg, updates: Map<string, TripUpdate> | undefined, buses?: Map<string, Vehicle>): { dep?: Live; arr?: Live } {
  const id = fullTripId(m, l.route, l.trip);
  const live = tripLive(m, s, l.pattern.stops, l.trip.times, l.date, updates?.get(updateKey(id, l.date)), buses?.get(id));
  const shift = (x?: Live) => x && { ...x, minutes: x.minutes - l.shift };
  return { dep: shift(live[l.from]), arr: shift(live[l.to]) };
}

/** The vehicle after each doubtful change, looked up once: null when there is none. */
const nexts = new Map<string, Next | null>();
/** A leg whose next vehicle is wanted, for someone at its stop from `there` on. */
interface Missed { leg: Leg; there: number }
const nextKey = ({ leg: l, there }: Missed, date: string) => `${date}|${there}|${l.route.index}|${l.pattern.index}|${l.trip.id}|${l.from}|${l.to}|${l.shift}`;
/** `lost`: the minutes that missing it costs, by the next vehicle or any other way on; Infinity without any, undefined while unknown. */
type Risk = ChangeRisk & { next?: Next | null; back?: number; lost?: number; risky: boolean };
type ChangeOf = Risk & { /** the arrival once it is missed, for the outlook */ onward?: number };

/** The risk of the first vehicle and of each change of a journey, from leg `first` on, and of all together; `missing` gets those whose next vehicle is still to be looked up. */
function journeyRisks(j: Journey, date: string, lives: { dep?: Live; arr?: Live }[], missing?: Missed[], first = 0): { start: Risk; risks: ChangeOf[]; total: number; costly: number; off: number } {
  const { start, changes, total, off } = changeRisks(j, lives, date, first);
  const cost = (r: ChangeRisk, leg: Leg, back: number | undefined, wanted = false): Risk => {
    const missed = { leg, there: r.there }, next = nexts.get(nextKey(missed, date));
    if (next === undefined && (wanted || r.broken || r.chance >= DOUBT)) missing?.push(missed);
    const ways = [next === null ? Infinity : next?.lost, back === undefined ? undefined : Math.max(0, back - j.arrive)].filter(x => x !== undefined);
    const lost = ways.length ? Math.min(...ways) : undefined;
    return { ...r, next, back, lost, risky: isRisky(r, lost) };
  };
  const change = (r: ChangeRisk, leg: Leg, t: Transfer): ChangeOf => {
    // The way on of the search may have left before the traveller, late since, gets there: the next vehicle takes its place.
    const back = backFrom(t, r.there), gone = back !== t.back, risk = cost(r, leg, back, gone), { next } = risk;
    return { ...risk, onward: !gone || next === undefined ? t.back : next ? j.arrive + next.lost : undefined };
  };
  const risks = changes.map((r, i) => change(r, j.legs[i + 1], j.transfers[i]));
  const away = { chance: start, broken: false, there: j.legs[0]?.depart ?? 0 }, own = j.legs.length ? cost(away, j.legs[0], j.back) : { ...away, risky: false };
  // The chance that one of those that cost something is missed.
  const costly = 1 - [own, ...risks].reduce((ok, r) => r.lost !== undefined && r.lost < HARMLESS ? ok : ok * (1 - r.chance), 1);
  return { start: own, total, costly, off, risks };
}

/** Reads the timetables of these lines (the journey uses them already); true when something new is known. */
async function findNexts(m: Meta, s: Stops, list: Missed[], date: string): Promise<boolean> {
  const found = await Promise.all(list.map(async x => {
    try { nexts.set(nextKey(x, date), await nextAfter(m, s, x.leg, date, x.there)); return true; } catch { return false; } // offline: not known
  }));
  return found.some(Boolean);
}

const missedText = (r: Risk) => r.broken ? tr("D’après le direct, elle sera ratée.") : tr("Elle est ratée environ 1 fois sur {0}.", oneIn(r.chance));
/** How often the whole journey goes as planned. */
const successText = (total: number) => total < 0.05 ? tr("Ce trajet se passe comme prévu plus de 9 fois sur 10.")
  : tr("Ce trajet se passe comme prévu environ {0} fois sur 10.", Math.max(0, Math.min(9, Math.round(10 * (1 - total)))));
/** What comes after a missed vehicle: the next one of its line, or another way on when that is sooner. */
const nextText = (l: Leg, { next, back, lost }: Risk) => back !== undefined && lost !== undefined && (next === null || (next && next.lost > lost + 2))
  ? tr("Sinon, par un autre trajet : arrivée vers {0}, {1} plus tard.", clock(back), duration(lost))
  : next === undefined ? "" : next === null ? tr("Pas d’autre {0} dans les 3 heures qui suivent.", lineName(l.route))
  : tr("{0} suivant : {1}, arrivée {2} min plus tard.", lineName(l.route), clock(next.depart), next.lost);

/** The place's position, for the walks drawn at both ends of a journey. */
function endPoint(s: Stops, place: Place | undefined): [number, number] | undefined {
  if (!place) return undefined;
  const [lat, lon] = centreOf(s, place);
  return Number.isFinite(lat) ? [lon, lat] : undefined;
}

/** A journey on the map: one colour per leg, dotted walks, the start and the destination. */
function drawJourney(s: Stops, j: Journey, from?: Place, to?: Place) {
  const features: Feature[] = [];
  const coords: [number, number][] = [];
  const at = (stop: number): [number, number] => [s.lon[stop], s.lat[stop]];
  const walk = (a: [number, number] | undefined, b: [number, number] | undefined) => {
    if (!a || !b || (a[0] === b[0] && a[1] === b[1])) return;
    features.push({ type: "Feature", geometry: { type: "LineString", coordinates: [a, b] }, properties: { walk: true } });
  };
  const start = endPoint(s, from), end = endPoint(s, to);
  if (!j.legs.length) walk(start, end);
  j.legs.forEach((l, i) => {
    const color = legColor(i);
    const line = [...l.pattern.stops.slice(l.from, l.to + 1)].map(at);
    coords.push(...line);
    if (i === 0) walk(start, line[0]);
    else walk(at(j.legs[i - 1].pattern.stops[j.legs[i - 1].to]), line[0]);
    features.push({ type: "Feature", geometry: { type: "LineString", coordinates: line }, properties: { color } });
    for (const end of [l.from, l.to]) {
      const stop = l.pattern.stops[end];
      features.push({ type: "Feature", geometry: { type: "Point", coordinates: at(stop) }, properties: { stop, main: true, color } });
    }
  });
  if (j.legs.length) { const last = j.legs[j.legs.length - 1]; walk(at(last.pattern.stops[last.to]), end); }
  if (start) { coords.push(start); features.push({ type: "Feature", geometry: { type: "Point", coordinates: start }, properties: { main: true, end: "from", color: "#5c6577" } }); }
  if (end) { coords.push(end); features.push({ type: "Feature", geometry: { type: "Point", coordinates: end }, properties: { main: true, end: "to", color: "#d93025" } }); }
  appMap.route(features);
  appMap.fit(coords);
  // Its buses, live, as in the Android app.
  meta().then(m => {
    selectedTrips = new Set(j.legs.map(l => fullTripId(m, l.route, l.trip)));
    selectedTripRoutes = j.legs.map(l => l.route.index);
    refreshVehicles().catch(() => {});
  });
}

/** Itinerary, as in Google Maps: start and destination stacked with a swap button, suggestions under the field
 * being typed in ("Ma position" first, then stops, then addresses and places), "Partir maintenant" or a chosen
 * time, and results as soon as both ends are known; "Trouver un itinéraire" searches again. */
async function journeyView(fromPlace?: number, toPlace?: number) {
  const left = viewLeft();
  selectedTrip = undefined;
  appMap.route([]);
  const [m, s] = await Promise.all([meta(), stops()]);
  if (left.aborted) return;
  const given = (n?: number) => n !== undefined && !Number.isNaN(n);
  // Ends given in the address (search box, "Itinéraire vers ici"): results of an earlier search no longer apply.
  if (given(fromPlace) || given(toPlace)) journeyState.results = undefined;
  if (given(fromPlace)) journeyState.from = await placeFromPlace(fromPlace!);
  if (given(toPlace)) journeyState.to = await placeFromPlace(toPlace!);
  if (left.aborted) return;
  view.innerHTML = `
    ${head(tr("Itinéraire"), `<button id="share-journey" class="square" hidden aria-label="${tr("Partager ce trajet")}" title="${tr("Partager ce trajet")}">${icon("share")}</button><button id="fav-journey" class="square" hidden></button>`)}
    <div class="pad">
      <div class="route-form">
        <div class="rf-main">
          <div class="rf-icons" aria-hidden="true"><span class="rf-start"></span><span class="rf-dots"></span><span class="rf-end"></span></div>
          <div class="rf-fields">
            <label for="from">${tr("Départ")}</label>
            <input id="from" type="search" placeholder="${tr("Ville, adresse, commerce ou arrêt")}" autocomplete="off" enterkeyhint="next" value="${esc(journeyState.from?.label ?? "")}">
            <label for="to">${tr("Destination")}</label>
            <input id="to" type="search" placeholder="${tr("Ville, adresse, commerce ou arrêt")}" autocomplete="off" enterkeyhint="search" value="${esc(journeyState.to?.label ?? "")}">
          </div>
          <button id="swap" class="square on" title="${tr("Inverser le départ et la destination")}" aria-label="${tr("Inverser le départ et la destination")}">${icon("swap")}</button>
        </div>
        <div class="rf-when">
          <span class="rf-mode">${icon("clock")}<select id="when-mode" aria-label="${tr("Heure du trajet")}">
            <option value="now">${tr("Départ maintenant")}</option>
            <option value="at"${journeyState.when && !journeyState.arrive ? " selected" : ""}>${tr("Partir à…")}</option>
            <option value="arrive"${journeyState.when && journeyState.arrive ? " selected" : ""}>${tr("Arriver à…")}</option>
          </select>${icon("chevron")}</span>
          <span class="rf-day">
            <button id="day-prev" class="square" type="button" aria-label="${tr("Jour précédent")}" title="${tr("Jour précédent")}">${icon("back")}</button>
            <input id="when" type="datetime-local" aria-label="${tr("Date et heure")}" value="${esc(journeyState.when || nowValue())}"${journeyState.when ? "" : " hidden"}>
            <button id="day-next" class="square" type="button" aria-label="${tr("Jour suivant")}" title="${tr("Jour suivant")}">${icon("next")}</button>
          </span>
        </div>
      </div>
      <div id="suggest" class="card" role="group" aria-label="${tr("Suggestions")}" hidden></div>
      <button id="find" class="primary wide">${tr("Trouver un itinéraire")}</button>
    </div>
    <div class="pad" id="journeys-box">
      <div id="sorts" class="chips sorts" role="group" aria-label="${tr("Trier les itinéraires")}" hidden></div>
      <p id="journeys-note" class="muted small" hidden></p><div id="journeys" class="card"></div>
      <p id="live-note" class="muted small" hidden></p>
      <p class="muted small">${tr("Jusqu’à {0} correspondances. Les trajets des deux prochaines heures tiennent compte des retards en direct, quand ils sont connus. Les temps de marche sont estimés ; heures belges.", MAX_TRANSFERS)}</p></div>`;
  const from = $<HTMLInputElement>("#from"), to = $<HTMLInputElement>("#to");
  const suggest = $("#suggest"), mode = $<HTMLSelectElement>("#when-mode"), when = $<HTMLInputElement>("#when");
  const favButton = $<HTMLButtonElement>("#fav-journey");
  const inputs = { from, to };
  let active: "from" | "to" = "from";

  // The star of the journey: as soon as both ends are known.
  const drawFav = () => {
    const f = journeyState.from, t = journeyState.to;
    favButton.hidden = !f?.ref || !t?.ref;
    $<HTMLButtonElement>("#share-journey").hidden = favButton.hidden;
    if (favButton.hidden) return;
    const on = isFavouriteJourney({ from: { label: f!.label, ref: f!.ref! }, to: { label: t!.label, ref: t!.ref! } });
    favButton.classList.toggle("on", on);
    favButton.innerHTML = icon(on ? "starOn" : "star");
    favButton.title = favButton.ariaLabel = on ? tr("Retirer le trajet des favoris") : tr("Ajouter le trajet aux favoris");
    favButton.setAttribute("aria-pressed", String(on));
  };
  $("#share-journey").addEventListener("click", () => shareJourney());
  favButton.addEventListener("click", () => {
    const f = journeyState.from, t = journeyState.to;
    if (!f?.ref || !t?.ref) return;
    // "Ma position" is kept as the place it was: say so in the name.
    const label = (p: Place) => p.label === tr("Ma position") ? tr("Position enregistrée") : p.label;
    toggleFavouriteJourney({ from: { label: label(f), ref: f.ref }, to: { label: label(t), ref: t.ref } });
    drawFav();
  });

  const lookup = debounced(350, signal => searchAddresses(inputs[active].value, signal), list => drawAddresses(list),
    () => { const box = document.getElementById("addr"); if (box) box.innerHTML = `<p class="empty small">${tr("La recherche de lieux est indisponible. Les arrêts restent accessibles.")}</p>`; });
  const drawAddresses = (list: FoundPlace[]) => {
    const box = document.getElementById("addr");
    if (!box) return;
    box.innerHTML = list.length
      ? `<p class="results-label">${tr("Lieux")}</p>` + list.slice(0, 6).map(p => `<button class="row" data-ll="${p.lat},${p.lon}" data-label="${esc(p.name)}"><span class="pin">${icon("place")}</span><span class="grow">${esc(p.name)}<small>${esc(p.address)}</small></span></button>`).join("")
        + `<p class="attrib">${tr("Lieux via Photon · © OpenStreetMap")}</p>`
      : `<p class="empty small">${tr("Aucun lieu trouvé. Précisez le nom ou ajoutez la ville.")}</p>`;
  };
  const showSuggestions = () => {
    const query = inputs[active].value.trim();
    const favs = favourites().map(f => placeOfStopId(s, f.stopId)).filter(p => p >= 0);
    const places = query ? searchPlaces(s, query, 6) : favs.slice(0, 5);
    const here = !query && navigator.geolocation
      ? `<button class="row" data-here><span class="pin">${icon("locate")}</span><span class="grow">${tr("Ma position")}</span></button>` : "";
    const pinRow = !query ? `<button class="row" data-mappin><span class="pin">${icon("pin")}</span><span class="grow">${tr("Repère sur la carte")}<small>${tr("Appui long sur la carte pour en placer un")}</small></span></button>` : "";
    suggest.innerHTML = here + places.map(p => `<button class="row" data-p="${p}"><span class="pin">${icon(favs.includes(p) && !query ? "star" : "bus")}</span><span class="grow">${esc(s.placeName[p])}<small>${tr("Arrêt {0}", esc(netName(placeNet(s, p))))}</small></span></button>`).join("")
      + pinRow + (query.length >= 3 ? `<div id="addr"><p class="empty small">${tr("Recherche du lieu…")}</p></div>` : "") + (query.length >= 2 ? offers() : "");
    suggest.hidden = !suggest.innerHTML;
    if (query.length >= 3) lookup();
  };
  const choose = (key: "from" | "to", place: Place) => {
    journeyState[key] = place;
    journeyState.results = undefined;
    inputs[key].value = place.label;
    suggest.hidden = true;
    drawFav();
    const other = key === "from" ? "to" : "from";
    if (!journeyState[other]) inputs[other].focus();
    else { inputs[key].blur(); search(); }
  };
  for (const key of ["from", "to"] as const) {
    const input = inputs[key];
    input.addEventListener("focus", () => {
      active = key;
      // On a phone the keyboard takes half the screen: give the sheet all the height for the suggestions.
      if (!wide()) setSheet("full");
      showSuggestions();
    });
    input.addEventListener("input", () => { journeyState[key] = undefined; drawFav(); showSuggestions(); });
    input.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); suggest.querySelector<HTMLButtonElement>(".row:not(.offer)")?.click(); }
      if (e.key === "Escape") { suggest.hidden = true; input.blur(); }
    });
  }
  arrowKeys([from, to], suggest, () => inputs[active]);
  // The suggestion row is tapped before the field loses focus: no blur handler needed to keep it alive.
  suggest.addEventListener("click", async e => {
    const row = (e.target as HTMLElement).closest<HTMLElement>("[data-p], [data-here], [data-ll], [data-mappin]");
    if (!row) return;
    const key = active;
    if (row.dataset.p) return choose(key, await placeFromPlace(Number(row.dataset.p)));
    if (row.dataset.ll) {
      const [lat, lon] = row.dataset.ll.split(",").map(Number);
      return choose(key, await placeFromPoint(row.dataset.label ?? tr("Lieu"), lat, lon));
    }
    if (row.dataset.mappin !== undefined) {
      suggest.hidden = true;
      inputs[key].blur();
      if (!wide()) setSheet("peek");
      appMap.toast(tr("Appuyez longuement sur la carte (clic droit sur ordinateur) pour placer un repère, puis choisissez « Itinéraire vers ici » ou « Partir d’ici »."));
      return;
    }
    locate(async (lat, lon) => choose(key, await placeFromPoint(tr("Ma position"), lat, lon)));
  });
  // A tap anywhere else closes the suggestions.
  const outside = (e: PointerEvent) => {
    if (!(e.target as Element).closest?.(".rf-main, #suggest")) suggest.hidden = true;
  };
  document.addEventListener("pointerdown", outside, { signal: left });
  $("#swap").addEventListener("click", () => {
    [journeyState.from, journeyState.to] = [journeyState.to, journeyState.from];
    [from.value, to.value] = [to.value, from.value];
    suggest.hidden = true;
    drawFav();
    search();
  });
  // Both ends known: search (again). Otherwise, to the end that is missing.
  $("#find").addEventListener("click", () => {
    const empty = !journeyState.from ? from : !journeyState.to ? to : undefined;
    if (!empty) return void search();
    toast(tr("Sélectionnez un départ et une destination dans les suggestions."));
    empty.focus();
  });
  const drawDay = () => {
    // Only once a time is chosen; "Jour précédent" makes no sense before today.
    const today = brusselsNow().date;
    $<HTMLButtonElement>("#day-prev").hidden = !journeyState.when || journeyState.when.split("T")[0] <= today;
    $<HTMLButtonElement>("#day-next").hidden = !journeyState.when;
  };
  mode.addEventListener("change", () => {
    when.hidden = mode.value === "now";
    journeyState.arrive = mode.value === "arrive";
    journeyState.when = mode.value === "now" ? "" : when.value || nowValue();
    if (mode.value !== "now") when.focus();
    drawDay();
    search();
  });
  when.addEventListener("change", () => { if (when.value) { journeyState.when = when.value; drawDay(); search(); } });
  // A day earlier or later at the same time, as the phone's "Jour précédent" / "Jour suivant".
  const shiftDay = (days: number) => {
    const [date, time] = (journeyState.when || nowValue()).split("T");
    journeyState.when = when.value = `${addDays(date, days)}T${time}`;
    if (mode.value === "now") { mode.value = "at"; journeyState.arrive = false; }
    when.hidden = false;
    drawDay();
    search();
  };
  $("#day-prev").addEventListener("click", () => shiftDay(-1));
  $("#day-next").addEventListener("click", () => shiftDay(1));
  drawDay();

  let generation = 0;
  async function search() {
    const box = $("#journeys");
    if (!journeyState.from?.stops.length || !journeyState.to?.stops.length) {
      const here = [journeyState.from, journeyState.to].some(p => p?.label === tr("Ma position") && !p.stops.length);
      box.innerHTML = journeyState.from && journeyState.to
        ? `<p class="empty">${here ? tr("Votre position est hors de la zone de recherche.") : tr("Aucun arrêt à moins de 2 km de ce lieu.")}</p>${offers([journeyState.from, journeyState.to])}` : "";
      $("#sorts").hidden = true;
      return;
    }
    const mine = ++generation;
    $("#sorts").hidden = true;
    const start = journeyState.when || nowValue();
    const [date, time] = start.split("T");
    const [h, mi] = time.split(":").map(Number);
    // As the Android app checks before searching.
    const problem = journeyProblem(m, s, date, h * 60 + mi);
    if (problem) {
      journeyState.results = undefined;
      box.innerHTML = `<p class="empty">${esc(problem)}</p>`;
      announce(problem);
      $("#journeys-note").hidden = true;
      return;
    }
    box.innerHTML = `<p class="empty">${tr("Calcul des trajets possibles…")}</p>`;
    searches++;
    bringLinesFor(journeyState.from, journeyState.to);
    let results: Journey[] = [];
    const arrive = !!journeyState.when && !!journeyState.arrive;
    try {
      const options = { onProgress: (lines: number) => { if (mine === generation && box.isConnected) box.innerHTML = `<p class="empty">${lines > 20 ? tr("Chargement de {0} lignes…", lines) : tr("Calcul de l’itinéraire…")}</p>`; } };
      results = await planInBackground(arrive, journeyState.from, journeyState.to, date, h * 60 + mi, options.onProgress, await liveFor(date, h * 60 + mi));
    } catch (error) {
      console.error(error);
      if (isOutdated(error) && mine === generation && reloadOnce()) return;
      if (mine === generation && box.isConnected) box.innerHTML = `<p class="empty">${tr(navigator.onLine ? "Le calcul a échoué. Réessayez." : "Le calcul a échoué : certaines lignes ne sont pas disponibles hors ligne. Réessayez.")}</p>`;
      return;
    } finally { searchOver(); }
    if (mine !== generation || left.aborted) return;
    const buses = results.filter(j => j.legs.length);
    journeyState.results = results;
    journeyState.date = date;
    journeyState.open = journeyState.first = journeyState.order = undefined;
    // Late in the evening, the first journeys found may be tomorrow's.
    journeyState.by = arrive ? h * 60 + mi : undefined;
    journeyState.note = arrive ? tr("Pour arriver au plus tard à {0} : les départs les plus tardifs d’abord.", clock(h * 60 + mi))
      : buses.length && buses.every(j => j.depart >= 1440) ? tr("Plus de bus ce jour-là : voici les premiers départs du lendemain.") : undefined;
    renderJourneys(m, s);
    const count = Math.min(results.length, 8);
    announce(count ? `${trn(count, "{0} itinéraire trouvé.", "{0} itinéraires trouvés.")}${journeyState.note ? ` ${journeyState.note}` : ""}` : tr("Aucun itinéraire trouvé."));
    refreshLive();
  }

  // Live delays: at once, then every 30 seconds while the results are shown.
  let updates: Map<string, TripUpdate> | undefined;
  let buses: Map<string, Vehicle> | undefined;
  const refreshLive = async () => {
    if (!journeyState.results?.length) return;
    const [u, list] = await Promise.all([tripUpdates(), vehicles().catch(() => [] as Vehicle[])]);
    await still(left);
    if (left.aborted) return;
    updates = u;
    buses = busesByTrip(list);
    const note = document.getElementById("live-note");
    if (note) {
      const problem = u ? undefined : status("trip-update") ?? tr("Temps réel indisponible");
      note.hidden = !problem;
      note.textContent = problem ? tr("{0} : horaires théoriques.", problem) : "";
    }
    renderJourneys(m, s, updates, buses);
    refreshVehicles().catch(() => {});
  };
  poll(refreshLive);

  drawFav();
  // Back from a network added while looking for a place: the search goes on where it was.
  if (typed) {
    const { from: a, to: b, active: key } = typed;
    typed = undefined;
    if (!journeyState.from) from.value = a;
    if (!journeyState.to) to.value = b;
    if (!journeyState[key]) return inputs[key].focus();
  }
  if (journeyState.results && journeyState.from && journeyState.to) { renderJourneys(m, s); refreshLive(); }
  else if (journeyState.from && journeyState.to) search();
  // Start where something is missing: the departure, or the destination when the start is already chosen.
  const missing = !journeyState.from ? from : !journeyState.to ? to : undefined;
  if (missing && wide()) missing.focus();
  // As Google Maps does, start from the current position when the browser already shares it.
  if (!journeyState.from && !from.value) {
    const here = await quietPosition();
    if (here && !journeyState.from && !from.value && !left.aborted) {
      journeyState.from = await placeFromPoint(tr("Ma position"), here.lat, here.lon);
      from.value = journeyState.from.label;
      drawFav();
      if (document.activeElement === from) to.focus();
      search();
    }
  }
}

const SORTS: [Sort, string][] = [
  ["best", tr("Recommandé")], ["arrival", tr("Arrivée la plus tôt")], ["transfers", tr("Moins de correspondances")],
  ["walk", tr("Moins de marche")], ["margin", tr("Plus de marge aux correspondances")],
];

/** The follow-up is for a journey about to start (within six hours), not for one days ahead. */
const followable = (j: Journey) => !!journeyState.date && epochOf(journeyState.date, j.depart) - Date.now() < 6 * 3600_000;

/** What each card of the journeys was drawn from. */
const cardHtml = new WeakMap<Element, string>();
/** Draws the cards of `html` in `box`, and gives those that are new. One that says the same stays the same element, and
 *  the card being read stays where it is on the screen: the live times change the list while a finger scrolls it. */
function drawCards(box: HTMLElement, html: string): Element[] {
  const template = document.createElement("template");
  template.innerHTML = html;
  const name = (e: Element) => (e as HTMLElement).dataset.key ?? e.className;
  const top = view.getBoundingClientRect().top;
  const read = view.scrollTop > 0 ? [...box.querySelectorAll<HTMLElement>("details")].find(d => d.getBoundingClientRect().bottom > top) : undefined;
  const readAt = read?.getBoundingClientRect().top;
  const before = new Map([...box.children].map(e => [name(e), e]));
  const fresh: Element[] = [];
  const cards = [...template.content.children].map(card => {
    const old = before.get(name(card));
    if (old && cardHtml.get(old) === card.outerHTML) return old;
    cardHtml.set(card, card.outerHTML);
    fresh.push(card);
    return card;
  });
  const wanted = new Set(cards);
  for (const node of [...box.childNodes]) if (!wanted.has(node as Element)) node.remove();
  // Only what is not in its place moves.
  let at = box.firstChild;
  for (const card of cards) if (card === at) at = at.nextSibling; else box.insertBefore(card, at);
  for (const d of box.querySelectorAll<HTMLDetailsElement>("details")) {
    const open = d.dataset.key === journeyState.open;
    if (d.open !== open) d.open = open;
  }
  const same = read && [...box.querySelectorAll<HTMLElement>("details")].find(d => d.dataset.key === read.dataset.key);
  if (same) view.scrollTop += same.getBoundingClientRect().top - readAt!;
  return fresh;
}

/** Opens this journey and closes the others, as on the phone, without moving it on the screen: one that closes above it
 *  would otherwise send it out of sight. */
function openJourney(d: HTMLDetailsElement) {
  const before = d.getBoundingClientRect().top;
  d.open = true;
  d.parentElement!.querySelectorAll<HTMLDetailsElement>("details[open]").forEach(o => { if (o !== d) o.open = false; });
  view.scrollTop += d.getBoundingClientRect().top - before;
}

function renderJourneys(m: Meta, s: Stops, updates?: Map<string, TripUpdate>, buses?: Map<string, Vehicle>) {
  const box = $("#journeys");
  const all = journeyState.results ?? [];
  const note = $("#journeys-note");
  note.hidden = !journeyState.note;
  note.textContent = journeyState.note ?? "";
  const sorts = $("#sorts");
  sorts.hidden = all.length < 2;
  const arriveBy = journeyState.by !== undefined;
  const labels = SORTS.map(([key, label]): [Sort, string] => [key, arriveBy && key === "arrival" ? tr("Départ le plus tard") : label]);
  const chips = labels.map(([key, label]) => `<button class="chip${journeyState.sort === key ? " on" : ""}" data-sort="${key}" aria-pressed="${journeyState.sort === key}">${esc(label)}</button>`).join("");
  // Not under the finger that slides them.
  if (cardHtml.get(sorts) !== chips) { sorts.innerHTML = chips; cardHtml.set(sorts, chips); }
  // What to expect of each one moves with the live times: so does the order.
  const date = journeyState.date ?? brusselsNow().date, missing: Missed[] = [];
  if (updates) for (const j of all) if (j.legs.length) {
    const { start, risks, off } = journeyRisks(j, date, j.legs.map(l => legLive(m, s, l, updates, buses)), missing);
    j.outlook = outlookOf(j, start.chance, risks, off, risks.map(r => r.onward));
  }
  let list = sortJourneys(all, journeyState.sort, journeyState.by).slice(0, 8);
  // The one advised gives way to another only when that one is clearly better: no swapping back and forth.
  const kept = list.findIndex(j => journeyKey(j) === journeyState.first);
  if (journeyState.sort === "best" && !arriveBy && kept > 0 && score(list[kept]) < score(list[0]) + 3) list.unshift(...list.splice(kept, 1));
  // Further down the list, nothing changes places under the eyes: the new order waits for the return to the top.
  const order = journeyState.order;
  if (order && view.scrollTop > 0) {
    const drawn = order.map(key => all.find(j => journeyKey(j) === key)).filter(j => j !== undefined);
    if (drawn.length === list.length) list = drawn;
  }
  journeyState.order = list.map(journeyKey);
  journeyState.first = journeyState.sort === "best" && list.length ? journeyKey(list[0]) : undefined;
  const sortLabel = labels.find(([key]) => key === journeyState.sort)?.[1] ?? "";
  if (!list.length) {
    box.innerHTML = `<p class="empty">${tr(arriveBy ? "Aucun itinéraire trouvé pour arriver à cette heure (8 h de trajet au plus), avec {0} correspondances au maximum. Essayez une autre heure ou un arrêt proche."
      : journeyState.when ? "Aucun itinéraire trouvé après cette heure, avec {0} correspondances au maximum. Essayez une autre heure ou un arrêt proche."
      : "Aucun itinéraire trouvé pour ce départ, avec {0} correspondances au maximum. Essayez une autre heure ou un arrêt proche.", MAX_TRANSFERS)}</p>${offers([journeyState.from, journeyState.to])}`;
    return;
  }
  const to = journeyState.to, from = journeyState.from;
  // Live refreshes redraw the list: keep the keyboard focus on the same journey and control.
  const active = document.activeElement as HTMLElement | null;
  const activeKey = active && box.contains(active) ? active.closest<HTMLElement>("details")?.dataset.key ?? active.dataset.map ?? active.dataset.follow : undefined;
  const activeQuick = !!active?.closest(".quick");
  const activePart = active?.matches("summary") ? "summary" : active?.matches("[data-map]") ? "[data-map]" : active?.matches("[data-follow]") ? "[data-follow]" : active?.matches("a") ? "a" : undefined;
  const seen = list.map(j => {
    const lives = j.legs.map(l => legLive(m, s, l, updates, buses));
    return { lives, ...journeyRisks(j, date, lives, missing), cancelled: lives.some(x => x.dep?.cancelled || x.dep?.skipped || x.arr?.skipped) };
  });
  if (missing.length) {
    const results = journeyState.results;
    findNexts(m, s, missing, date).then(async news => {
      if (!news) return;
      await still();
      if (box.isConnected && journeyState.results === results) renderJourneys(m, s, updates, buses);
    });
  }
  /** Instead of a journey with a change, or its first vehicle, at risk (`risks`): the first to arrive without one, if it does better than missing the change. */
  const saferThan = (j: Journey, risks: Risk[]) => {
    const lost = Math.max(0, ...risks.filter(r => r.risky || r.chance >= DOUBT).map(r => r.lost ?? 0));
    return list.filter((o, i) => o !== j && !seen[i].cancelled && !seen[i].start.risky && !seen[i].risks.some(r => r.risky) && seen[i].costly < HIGH && o.arrive < j.arrive + lost).sort((a, b) => a.arrive - b.arrive)[0];
  };
  const fresh = drawCards(box, list.map((j, n) => {
    const key = journeyKey(j);
    const { lives, start, risks, total, costly, cancelled } = seen[n];
    const firstDep = lives[0]?.dep, lastArr = lives[lives.length - 1]?.arr;
    // When to leave: before a late vehicle does, for it may make up some of its delay.
    const ready = firstDep && !firstDep.cancelled && !firstDep.skipped ? readyAt(j.legs[0], lives[0], date, j.walkStart) : undefined;
    const departLive = ready !== undefined ? ready - j.walkStart : undefined;
    const arriveLive = lastArr && !lastArr.cancelled && !lastArr.skipped ? lastArr.minutes + j.walkEnd : undefined;
    const broken = risks.some(r => r.broken), risky = risks.filter(r => r.risky);
    const delay = firstDep ? Math.round(firstDep.delay / 60) : undefined;
    const liveTag = cancelled ? `<span class="tag bad">${tr("Course supprimée")}</span>`
      : broken ? `<span class="tag bad">${tr("Correspondance compromise")}</span>`
      : delay !== undefined ? `<span class="tag ${delayClass(delay)}">${tr("Départ {0}", delayText(delay))}</span>` : "";
    const doubtful = start.risky || risky.length > 0 || costly >= HIGH;
    const riskTag = !cancelled && !broken && doubtful
      ? `<span class="tag risk">${icon("alert")} ${tr(start.chance >= DOUBT || !risks.length ? "Trajet risqué · un départ raté 1 fois sur {0}" : risks.length > 1 ? "Correspondances risquées · une ratée 1 fois sur {0}" : "Correspondance risquée · ratée 1 fois sur {0}", oneIn(costly))}</span>` : "";
    const safer = !cancelled && doubtful ? saferThan(j, [start, ...risks]) : undefined;
    const times = `${clock(departLive ?? j.depart)} → ${clock(arriveLive ?? j.arrive)}`;
    const strip = j.legs.length
      ? j.legs.map((l, i) => `<span class="legchip ${legClass(i)}">${badge(l.route, "mini")}</span>`).join(`<span class="legsep" aria-hidden="true">›</span>`)
      : `<span class="legchip walkchip">${icon("walk")}</span>`;
    const walkTotal = journeyWalk(j);
    const early = ready !== undefined && Math.round(firstDep!.minutes) - Math.round(ready) >= 1;
    const startNote = (early ? `<small>${tr("Soyez à l’arrêt vers {0} : le retard peut se réduire.", clock(ready))}</small>` : "")
      + (start.risky && !cancelled ? `<small class="late">${tr("Ce départ est raté environ 1 fois sur {0}.", oneIn(start.chance))} ${nextText(j.legs[0], start)}</small>` : "");
    const steps: string[] = [];
    const stopName = (stop: number) => esc(s.name[stop]);
    if (!j.legs.length) {
      steps.push(`<li class="walk"><span class="at">${clock(j.depart)}</span><span class="name">${tr("À pied jusqu’à {0}", esc(to?.label ?? tr("la destination")))}<small>${tr("env. {0} min", j.walkStart)}</small></span></li>`);
    }
    j.legs.forEach((l, i) => {
      const color = legClass(i), live = lives[i];
      const boardStop = l.pattern.stops[l.from], alightStop = l.pattern.stops[l.to];
      if (i === 0 && j.walkStart > 0) steps.push(`<li class="walk"><span class="at">${clock(departLive ?? j.depart)}</span><span class="name">${tr("À pied jusqu’à {0}", stopName(boardStop))}<small>${tr("env. {0} min", j.walkStart)}</small></span></li>`);
      if (i > 0) {
        const t = j.transfers[i - 1];
        const r = risks[i - 1];
        steps.push(`<li class="walk"><span class="at"></span><span class="name">${r.broken ? `<b class="very-late">${tr("Correspondance compromise par le retard")}</b>` : tr("Correspondance · {0} min d’attente", t.wait)}<small>${t.walk ? tr("{0} min à pied ({1} m) jusqu’à {2}", t.walk, t.meters, stopName(boardStop)) : tr("au même arrêt")}</small>${r.risky ? `<small class="${r.broken ? "very-late" : "late"}">${esc(`${missedText(r)} ${nextText(l, r)}`.trim())}</small>` : ""}</span></li>`);
      }
      const ride = l.arrive - l.depart, count = l.to - l.from;
      steps.push(`<li class="board ${color}">${atCell(l.depart, live.dep)}<span class="name">${tr("Monter à {0}", stopName(boardStop))}${i ? "" : startNote}</span></li>`);
      steps.push(`<li class="leg ${color}"><span class="at"></span><a class="name" href="#t/${l.route.index}/${l.pattern.index}/${encodeURIComponent(l.trip.id)}/${l.date}/${l.from}">${badge(l.route, "mini")}<span>${tr("Direction {0}", esc(headsignOf(s, l.pattern)))}<small>${netTag(l.route.net)}${trn(count, "{0} arrêt", "{0} arrêts")} · ${duration(ride)}${(live.dep ?? live.arr)?.gps ? tr(" · estim. GPS") : (live.dep ?? live.arr)?.carried ? tr(" · estimation") : live.dep || live.arr ? tr(" · direct") : tr(" · prévu")}</small></span></a>${icon("chevron")}</li>`);
      steps.push(`<li class="alight ${color}">${atCell(l.arrive, live.arr)}<span class="name">${tr("Descendre à {0}", stopName(alightStop))}</span></li>`);
    });
    if (j.legs.length && j.walkEnd > 0) steps.push(`<li class="walk"><span class="at">${clock(arriveLive ?? j.arrive)}</span><span class="name">${tr("À pied jusqu’à {0}", esc(to?.label ?? tr("la destination")))}<small>${tr("env. {0} min", j.walkEnd)}</small></span></li>`);
    // At the top of an open journey, and under the first one while it is closed: no need to open it to be guided.
    const actions = `${safer ? `<button class="outline safer" data-safer="${esc(journeyKey(safer))}">${icon("check")} ${tr("Plus sûr : {0} → {1}", clock(safer.depart), clock(safer.arrive))}</button>` : ""}
        <button class="outline" data-map="${esc(key)}">${icon("pin")} ${tr("Voir sur la carte")}</button>
        ${!j.legs.length ? "" : followable(j) ? `<button class="go-here" data-follow="${esc(key)}">${icon("directions")} ${tr("Lancer le suivi")}</button>`
          : `<p class="muted small">${tr("Le suivi pas à pas se lance au plus tôt 6 h avant le départ.")}</p>`}`;
    return `
    <details class="journey" data-key="${esc(key)}">
      <summary>
        <span class="grow"><b>${times}</b>
          <small>${duration((arriveLive ?? j.arrive) - (departLive ?? j.depart))} · ${changes(j)}${j.legs.length && walkTotal ? ` · ${tr("{0} min à pied", walkTotal)}` : ""}</small>
          <span class="tags">${n === 0 ? `<span class="tag best">${esc(sortLabel)}</span>` : ""}${liveTag}${riskTag}</span></span>
        <span class="legs">${strip}</span>
      </summary>
      <div class="jactions">${actions}</div>
      ${j.legs.length && !broken && !cancelled ? `<p class="legend chances">${successText(total)}</p>` : ""}
      <ol class="timeline jl">${steps.join("")}</ol>
      <p class="legend">${tr(j.legs.length ? "Sur la carte : une couleur par étape, les pointillés pour la marche, et les bus du trajet en direct." : "Sur la carte : une couleur par étape, les pointillés pour la marche.")}</p>
    </details>${n === 0 ? `<div class="jactions quick">${actions}</div>` : ""}`;
  }).join(""));

  if (activeKey && activePart) {
    const details = [...box.querySelectorAll<HTMLElement>("details")].find(d => d.dataset.key === activeKey);
    (activeQuick ? box.querySelector(".quick") : details)?.querySelector<HTMLElement>(activePart)?.focus({ preventScroll: true });
  }
  const byKey = new Map(list.map(j => [journeyKey(j), j]));
  // The cards still there have theirs.
  const added = <E extends HTMLElement>(what: string) => fresh.flatMap(card => [...(card.matches(what) ? [card] : []), ...card.querySelectorAll(what)]) as E[];
  added<HTMLDetailsElement>("details").forEach(d => {
    d.querySelector("summary")!.addEventListener("click", e => { if (!d.open) { e.preventDefault(); openJourney(d); } });
    d.addEventListener("toggle", () => {
      // Replaced, or closed by a redraw: nothing the user did.
      if (!d.isConnected) return;
      if (!d.open) { if (journeyState.open === d.dataset.key) journeyState.open = undefined; return; }
      if (journeyState.open === d.dataset.key) return;
      journeyState.open = d.dataset.key;
      drawJourney(s, byKey.get(d.dataset.key!)!, from, to);
    });
  });
  added<HTMLButtonElement>("[data-map]").forEach(b => b.addEventListener("click", () => {
    const key = b.dataset.map!;
    if (!wide()) setSheet("half");
    drawJourney(s, byKey.get(key)!, from, to);
    [...box.querySelectorAll<HTMLElement>("details")].find(d => d.dataset.key === key)?.scrollIntoView({ block: "start" });
  }));
  added<HTMLButtonElement>("[data-safer]").forEach(b => b.addEventListener("click", () => {
    const other = [...box.querySelectorAll<HTMLDetailsElement>("details")].find(d => d.dataset.key === b.dataset.safer);
    if (!other) return;
    openJourney(other);
    other.querySelector("summary")!.focus({ preventScroll: true });
    other.scrollIntoView({ block: "start" });
  }));
  added<HTMLButtonElement>("[data-follow]").forEach(b => b.addEventListener("click", () => {
    startFollow(byKey.get(b.dataset.follow!)!);
  }));
  // One for the row, which stays from one drawing to the next: with the live times of the last.
  sorts.onclick = e => {
    const chip = (e.target as Element).closest<HTMLElement>("[data-sort]");
    if (!chip) return;
    journeyState.sort = chip.dataset.sort as Sort;
    journeyState.order = undefined;
    renderJourneys(m, s, updates, buses);
  };
  // The open journey (or the first one) on the map.
  const shown = (journeyState.open && byKey.get(journeyState.open)) || list[0];
  if (!updates) drawJourney(s, shown, from, to);
}

async function infoView() {
  const left = viewLeft();
  selectedTrip = undefined;
  appMap.route([]);
  view.innerHTML = `${head(tr("Infos trafic"))}
    <div class="pad"><input id="filter" type="search" placeholder="${tr("Filtrer (ligne, commune…)")}" aria-label="${tr("Filtrer les infos trafic")}">
      <div id="net-chips"></div>
      <div id="alerts" class="card"><p class="empty">${tr("Chargement…")}</p></div></div>`;
  const [m, list] = await Promise.all([meta(), alerts()]);
  // The feed takes a while: if another tab was opened meanwhile, this view is gone and must not be drawn.
  if (left.aborted) return;
  const byId = new Map(m.routes.map(r => [r.id, r]));
  let only = "";
  netChips($("#net-chips"), m, id => { only = id; render(); });
  const render = () => {
    const q = $<HTMLInputElement>("#filter").value.toLowerCase();
    const shown = list.filter(a => (!only || (a.network ?? TEC) === only) && (!q || (a.header + " " + a.description).toLowerCase().includes(q) ||
      a.routes.some(id => byId.get(id)?.short.toLowerCase() === q)));
    $("#alerts").innerHTML = shown.length ? shown.slice(0, 100).map(a => alertCard(a, byId)).join("")
      : `<p class="empty">${esc(status("alert", only || undefined) ?? tr("Aucune perturbation en cours."))}</p>`;
  };
  $("#filter").addEventListener("input", render);
  render();
}

/** "1.1.0-rc.1" → "1.1 RC 1", "1.1.0" → "1.1". */
const versionLabel = (v: string) => v.replace(/^(\d+\.\d+)\.0/, "$1").replace(/-rc\.(\d+)$/, " RC $1").replace(/-beta\.(\d+)$/, ` ${tr("bêta")} $1`);
const VERSION = versionLabel(__APP_VERSION__);

/** What "bêta" means, opened from the version in the settings. */
function stageView() {
  selectedTrip = undefined;
  appMap.route([]);
  view.innerHTML = `${head(tr("Version {0}", esc(VERSION)))}
    <div class="pad">
      <p>${tr("Ce site est en dernière phase de test avant sa version 1.2.1 : tout ce qui est décrit ici marche et est vérifié automatiquement à chaque modification. Si quelque chose ne va pas, signalez-le sur GitHub.")}</p>
      <h3>${tr("Ce qui marche")}</h3>
      <p class="small">${tr("Recherche d’arrêts, de lignes et d’adresses, prochains départs avec retards en direct, véhicules sur la carte, fiches horaires, infos trafic, favoris (arrêts, lignes, trajets), itinéraires jusqu’à {0} correspondances avec suivi pas à pas, et horaires hors ligne.", MAX_TRANSFERS)}</p>
      <h3>${tr("Limites connues")}</h3>
      <p class="small">${tr("Les itinéraires des deux prochaines heures tiennent compte des retards en direct, quand ils sont connus ; les autres suivent les horaires théoriques. Le suivi d’itinéraire s’arrête si la page est fermée. Certains véhicules n’envoient pas leur position, surtout dans le métro de Charleroi : ils sont placés d’après l’horaire, avec une petite horloge sur leur icône.")}</p>
      <p class="small muted">${tr("Projet indépendant, non affilié au TEC, à la STIB ni à De Lijn.")}</p>
    </div>`;
}

// Installing the site (PWA) is offered in the settings only, after the Android app: the browser's own banner is
// kept away and its prompt saved for the "Installer ce site" button.
let installPrompt: (Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }) | undefined;
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installPrompt = e as typeof installPrompt; });
window.addEventListener("appinstalled", () => {
  installPrompt = undefined;
  // Even with the data saver on: an installed site is meant to work anywhere.
  syncOffline(true);
  if (hash() === "#o") optionsView();
});

// ---------- whole timetable, downloaded by itself ----------
// Every line, for the vehicles without GPS and to work without network: about 550 KB the first time, then only the
// lines that changed. Not by itself when the browser's data saver is on. The service worker stores it gzipped.
/** A remembered value, or null when storage is blocked, empty or unreadable. */
function stored<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") as T | null; } catch { return null; }
}
const OFFLINE_KEY = "letec.offline";
const offline = { running: false, done: 0, total: 0, failed: false, reason: "" };
/** Whether the service worker keeps what this page downloads. */
let offlineReady: Promise<boolean> = Promise.resolve(false);

/** Waits for the service worker to be in charge of this page, a few seconds the first time. */
async function workerInCharge() {
  if (navigator.serviceWorker.controller) return true;
  // Reloaded while the worker was starting, the page can be left out for the whole visit: it asks.
  navigator.serviceWorker.ready.then(registration => { if (!navigator.serviceWorker.controller) registration.active?.postMessage({ claim: true }); }, () => {});
  await Promise.race([
    new Promise(resolve => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true })),
    new Promise(resolve => setTimeout(resolve, 5000)),
  ]);
  return !!navigator.serviceWorker.controller;
}

/** Networks other than the TEC whose lines were all asked for, with the timetable kept: kept up to date from then on. */
const FULL_KEY = "letec.offline.networks";
const fullNetworks = () => stored<Record<string, string>>(FULL_KEY) ?? {};

/** The networks without live positions at the last check, and those without any twice in a row: the timetable is all there
 *  is to place their vehicles, and it comes whole. */
let lacking = new Set<string>();
const timetableOnly = new Set<string>();
function checkLive() {
  const now = new Set(publishedNetworks.map(n => n.id).filter(id => navigator.onLine && id !== TEC && !timetableOnly.has(id) && !fullNetworks()[id] &&
    status("vehicle-position", id) && !lastVehicles.some(v => networkOfId(v.trip.routeId) === id)));
  const still = [...now].filter(id => lacking.has(id));
  lacking = now;
  if (!still.length || offline.running) return;
  still.forEach(id => timetableOnly.add(id));
  syncOffline();
}

/** `extra`: another network to bring here whole. The lines of the others only come when they are opened, unless their live
 *  data is missing (checkLive). */
async function syncOffline(manual = false, extra?: string) {
  if (offline.running) return;
  const shown = await version().then(v => v.networks, () => []);
  let list = shown.filter(n => n.id === TEC || n.id === extra || timetableOnly.has(n.id) || fullNetworks()[n.id]);
  if (!list.length && manual) list = shown;
  if (offline.running) return;
  if (!manual && (saveData() || (shown.length && !list.length))) {
    if (await offlineReady) await tidy().catch(() => {});
    return;
  }
  offline.running = true; offline.failed = false; offline.reason = ""; offline.done = 0; offline.total = 0;
  drawOffline();
  try {
    const kept = await offlineReady;
    await loadEveryRoute((done, total) => { offline.done = done; offline.total = total; drawOffline(); }, shown.length ? list.map(n => n.id) : undefined);
    refreshVehicles().catch(() => {});
    if (kept) {
      // Not before the worker has them: a visit without network would wait for the missing one, on an empty page.
      const complete = await keepLoadedFiles();
      await tidy();
      if (!complete) { offline.failed = true; return; }
      const { v } = await version();
      const full = { ...fullNetworks(), ...Object.fromEntries(list.filter(n => n.id !== TEC).map(n => [n.id, n.index])) };
      for (const id of Object.keys(full)) if (!shown.some(n => n.id === id)) delete full[id];
      try { localStorage.setItem(FULL_KEY, JSON.stringify(full)); } catch { /* private mode */ }
      try { localStorage.setItem(OFFLINE_KEY, JSON.stringify(v)); } catch { /* private mode */ }
    }
  } catch (error) {
    offline.failed = true;
    offline.reason = isOutdated(error) ? tr("de nouveaux horaires ont été publiés") : error instanceof Error ? error.message : String(error);
    console.error("Téléchargement des horaires", error);
  } finally {
    offline.running = false;
    drawOffline();
  }
}
// Another window of the site may finish the download: show it here too.
window.addEventListener("storage", e => { if (e.key === OFFLINE_KEY) drawOffline(); });

/** Space the stored timetable takes on this device, as stored (gzipped). */
async function timetableBytes() {
  try {
    const cache = await caches.open(DATA_CACHE);
    let bytes = 0;
    for (const key of await cache.keys()) bytes += (await (await cache.match(key))?.blob())?.size ?? 0;
    return bytes;
  } catch { return 0; }
}

/** The "Hors ligne" line of the settings, kept up to date while the download runs. */
async function drawOffline() {
  drawNetworkOffline();
  const box = document.getElementById("offline");
  if (!box) return;
  const v = await version().then(x => x.v, () => "");
  if (!box.isConnected) return;
  if (offline.running) {
    const share = offline.total ? offline.done / offline.total : 0;
    box.innerHTML = `<p class="small">${tr("Téléchargement des horaires…")}${share ? ` ${Math.round(share * 100)} %` : ""}</p><progress max="1"${share ? ` value="${share}"` : ""}></progress>`;
  } else if (v && stored<string>(OFFLINE_KEY) === v) {
    const bytes = await timetableBytes();
    if (!box.isConnected) return;
    box.innerHTML = `<p class="small">${icon("star")} ${bytes ? tr("Tous les horaires sont disponibles hors ligne ({0} sur cet appareil). Ensuite, seules les lignes modifiées sont téléchargées.", megabytes(bytes))
      : tr("Tous les horaires sont disponibles hors ligne. Ensuite, seules les lignes modifiées sont téléchargées.")}</p>`;
  } else if (offline.failed) {
    box.innerHTML = `<p class="small">${offline.reason ? tr("Le téléchargement des horaires n’a pas abouti ({0}).", esc(offline.reason)) : tr("Le téléchargement des horaires n’a pas abouti.")}</p><button id="dl" class="wide">${icon("download")} ${tr("Réessayer")}</button>`;
    $("#dl").addEventListener("click", () => syncOffline(true));
  } else {
    box.innerHTML = `<p class="small">${saveData() ? tr("L’économiseur de données est actif : seuls les arrêts et lignes consultés restent disponibles sans réseau.") : tr("Les arrêts et lignes consultés restent disponibles sans réseau.")} ${tr("Tous les horaires pèsent environ 1 Mo.")}</p><button id="dl" class="wide">${icon("download")} ${tr("Télécharger maintenant")}</button>`;
    $("#dl").addEventListener("click", () => syncOffline(true));
  }
}

/** The same for each network of the "Réseaux" page. */
async function drawNetworkOffline() {
  const boxes = [...view.querySelectorAll<HTMLElement>("[data-net-offline]")];
  if (!boxes.length) return;
  const { networks, v } = await version();
  for (const box of boxes) {
    const n = networks.find(x => x.id === box.dataset.netOffline);
    if (!n) continue;
    const done = n.id === TEC ? stored<string>(OFFLINE_KEY) === v : fullNetworks()[n.id] === n.index;
    const share = offline.total ? offline.done / offline.total : 0;
    box.innerHTML = done && !offline.running ? `<p class="small">${icon("check")} ${tr("Toutes les lignes sont disponibles hors ligne.")}</p>`
      : offline.running ? `<p class="small">${tr("Téléchargement des horaires…")}${share ? ` ${Math.round(share * 100)} %` : ""}</p>`
      : `<button class="wide" data-net-dl="${n.id}">${icon("download")} ${tr("Toutes les lignes hors ligne ({0})", weight(n.bytes?.routes))}</button>`;
  }
}

/** "42 ko", "1,2 Mo". */
const weight = (bytes = 0) => bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1000))} ${tr("ko")}` : megabytes(bytes);

// ---------- networks (src/networks.ts) ----------
/** All those published, chosen or not. */
let publishedNetworks: PublishedNetwork[] = [];
const isOff = (id: string) => publishedNetworks.some(n => n.id === id) && !chosenNetworks().includes(id);
const NETWORK_NOTES: Record<string, { where: string; live: string }> = {
  tec: { where: tr("Bus et métro de Charleroi, tram de Liège : la Wallonie"), live: tr("Positions des véhicules en direct (GPS du réseau).") },
  stib: { where: tr("Métro, tram et bus de Bruxelles"), live: tr("Positions des véhicules en direct (GPS du réseau).") },
  delijn: { where: tr("Bus et tram de Flandre"), live: tr("Position en direct des véhicules. Sans elle, ils sont placés d’après leur retard (anneau vert) ou d’après l’horaire (petite horloge).") },
};

/** One row for each network that is off: to look there too, and what it costs. Only those running around `places`, if given. */
function offers(places?: ({ lat?: number; lon?: number } | undefined)[]): string {
  const near = (id: string) => !places || places.some(p => p?.lat !== undefined && p.lon !== undefined && runsAround(id, p.lat, p.lon));
  return publishedNetworks.filter(n => isOff(n.id) && near(n.id)).map(n => `<button class="row offer" data-net-on="${n.id}"><span class="net net-${n.id}">${esc(n.name)}</span>
    <span class="grow">${tr("Chercher aussi chez {0}", esc(n.name))}<small>${[NETWORK_NOTES[n.id]?.where, n.bytes && tr("{0} à télécharger", weight(n.bytes.stops + n.bytes.routes))].filter(Boolean).join(" · ")}</small></span></button>`).join("");
}

/** Shows or hides a network: the page is loaded again, on the same view, and a search being typed goes on. */
function switchNetwork(id: string, on: boolean, link = false): boolean {
  if (follower && !confirm(tr("Le suivi d’itinéraire en cours sera arrêté. Continuer ?"))) return false;
  if (!on && chosenNetworks().every(n => n === id)) { toast(tr("Au moins un réseau reste affiché.")); return false; }
  if (!chooseNetwork(id, on)) { toast(tr("Ce choix n’a pas pu être enregistré sur cet appareil.")); return false; }
  follower?.stop();
  // Opened from a link: its address says it all.
  if (link) { location.reload(); return true; }
  const field = (key: string) => (document.getElementById(key) as HTMLInputElement | null)?.value ?? "";
  const end = (p?: Place) => p?.ref && { label: p.label, ref: p.ref };
  const { from, to, when, arrive } = journeyState;
  try {
    sessionStorage.setItem("letec.resume", JSON.stringify({ q: field("q"), from: end(from), to: end(to), when, arrive,
      typed: hash().startsWith("#j") && { from: field("from"), to: field("to"), active: from && !to ? "to" : "from" } }));
  } catch { /* the search is typed again */ }
  // A chosen end stays, without the index it has in the address: indexes change with the networks.
  if (hash().startsWith("#j/")) rename("#j");
  location.reload();
  return true;
}
interface KeptSearch { q?: string; from?: { label: string; ref: PlaceRef }; to?: { label: string; ref: PlaceRef }; when?: string; arrive?: boolean; typed?: typeof typed }
/** Takes what switchNetwork() kept, once. At the very start of a page: one still starting when a network is chosen runs
 *  on until the next page comes, and must not take what it has just kept for it. */
function takeKeptSearch(): KeptSearch | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem("letec.resume") ?? "null");
    sessionStorage.removeItem("letec.resume");
    return kept;
  } catch { return null; }
}
async function resumeSearch(kept: KeptSearch | null) {
  if (!kept) return;
  const [from, to] = await Promise.all([kept.from, kept.to].map(p => p && placeFromRef(p.label, p.ref)));
  Object.assign(journeyState, { from, to, when: kept.when, arrive: kept.arrive });
  typed = kept.typed || undefined;
  if (kept.q) { const q = $<HTMLInputElement>("#q"); q.value = kept.q; q.focus(); q.dispatchEvent(new Event("input")); }
}
document.addEventListener("click", event => {
  const button = (event.target as Element).closest?.<HTMLElement>("[data-net-on], [data-net-dl]");
  if (button?.dataset.netOn) switchNetwork(button.dataset.netOn, true);
  else if (button?.dataset.netDl) syncOffline(true, button.dataset.netDl);
});

/** One chip for each network shown, to see only its lines or disruptions. */
function netChips(box: HTMLElement, m: Meta, choose: (id: string) => void) {
  if (m.networks.length < 2) return;
  const draw = (only: string) => { box.innerHTML = `<div class="chips types" role="group" aria-label="${tr("Filtrer par réseau")}">${[{ id: "", name: tr("Tous les réseaux") }, ...m.networks]
    .map(n => `<button class="chip${n.id === only ? " on" : ""}" data-only="${n.id}" aria-pressed="${n.id === only}">${esc(n.name)}</button>`).join("")}</div>`; };
  box.addEventListener("click", e => {
    const id = (e.target as Element).closest<HTMLElement>("[data-only]")?.dataset.only;
    if (id === undefined) return;
    draw(id);
    box.querySelector<HTMLElement>(`[data-only="${id}"]`)?.focus();
    choose(id);
  });
  draw("");
}

/** The networks published: which ones to show, and what each one weighs. */
async function networksView() {
  const left = viewLeft();
  selectedTrip = undefined;
  appMap.route([]);
  const all = (await published()).networks;
  if (left.aborted) return;
  const on = chosenNetworks();
  view.innerHTML = `${head(tr("Réseaux"))}
    <div class="pad">${on.length ? "" : `<p id="no-network"><b>${tr("L’économiseur de données est actif : aucun réseau n’est activé. Activez ceux que vous utilisez.")}</b></p>`}<p class="muted">${tr("Choisissez les réseaux à afficher. Un réseau désactivé ne télécharge rien. Un réseau activé télécharge ses arrêts, puis ses horaires : en entier pour le TEC, ligne par ligne quand vous les ouvrez pour la STIB et De Lijn, sauf si leur direct manque. Avec l’économiseur de données, toujours ligne par ligne.")}</p>
      ${all.map(n => `<div class="card net-card">
        <label class="switch"><span class="grow"><span class="net net-${n.id}">${esc(n.name)}</span><small>${esc(NETWORK_NOTES[n.id]?.where ?? "")}</small></span>
          <input type="checkbox" data-net="${n.id}" aria-label="${tr("Afficher le réseau {0}", esc(n.name))}"${on.includes(n.id) ? " checked" : ""}></label>
        <p class="note">${[n.lines && tr("{0} lignes", n.lines), n.bytes && tr("arrêts : {0}", weight(n.bytes.stops)), n.bytes && tr("toutes les lignes : {0}", weight(n.bytes.routes))].filter(Boolean).join(" · ")}<br>${NETWORK_NOTES[n.id]?.live ?? ""}</p>
        ${on.includes(n.id) ? `<div data-net-offline="${n.id}"></div>` : ""}</div>`).join("")}
    </div>`;
  drawNetworkOffline().catch(() => {});
  view.querySelectorAll<HTMLInputElement>("[data-net]").forEach(box => box.addEventListener("change", () => {
    if (!switchNetwork(box.dataset.net!, box.checked)) box.checked = !box.checked;
  }));
}

/** How to install the site when the browser gives no button for it (iPhone, Firefox…), in plain words. */
function installSteps() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) {
    return tr("Sur iPhone ou iPad, dans Safari : touchez le bouton Partager (le carré avec une flèche vers le haut), puis « Sur l’écran d’accueil ».");
  }
  if (/Android/.test(ua)) return tr("Sur Android : ouvrez le menu du navigateur (les trois points ⋮), puis « Installer l’application » ou « Ajouter à l’écran d’accueil ».");
  if (/Firefox/.test(ua)) return tr("Firefox sur ordinateur ne sait pas installer les sites : ouvrez cette page dans Chrome ou Edge pour le faire.");
  return tr("Sur ordinateur, dans Chrome ou Edge : cliquez sur l’icône d’installation à droite de la barre d’adresse, ou dans le menu ⋮, « Installer {0} ».", APP_NAME);
}

/** Android app download page: the latest release, whatever its version. */
const APP_URL = "https://github.com/vidgame/letec-plus/releases/latest";
/** The author's GitHub profile, linked at the bottom of the settings. */
const GITHUB_URL = "https://github.com/vidgame";
const GITHUB_MARK = "M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.56-.29-5.25-1.28-5.25-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.69 5.39-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z";
const megabytes = (bytes: number) => `${decimal(bytes / 1e6, bytes < 1e7 ? 1 : 0)} ${tr("Mo")}`;

async function optionsView() {
  const left = viewLeft();
  selectedTrip = undefined;
  const [m, v] = await Promise.all([meta(), version()]);
  if (left.aborted) return;
  view.innerHTML = `${head(tr("Réglages"))}
    <div class="pad">
      <div class="app-card">
        <img class="app-icon" src="icon.svg" alt="" width="44" height="44">
        <div class="grow"><b>${tr("Installez l’application Android")}</b>
          <p>${ANDROID_APP_NAME === APP_NAME ? "" : `${tr("Elle porte encore l’ancien nom, {0}.", esc(ANDROID_APP_NAME))} `}${tr("L’application Android est plus stable et plus complète que ce site : alertes avant le départ, suivi de votre trajet même écran éteint, et horaires mis à jour tout seuls et toujours disponibles hors ligne.")}</p>
          <a class="go-here" href="${APP_URL}" target="_blank" rel="noopener noreferrer">${icon("download")} ${tr("Télécharger pour Android")}</a>
        </div>
      </div>
      <h3>${tr("Langue")}</h3>
      <div id="languages" class="chips" role="group" aria-label="${tr("Langue")}">${LANGUAGES.map(([lang, name]) => `<button class="chip${lang === LANG ? " on" : ""}" lang="${lang}" data-lang="${lang}" aria-pressed="${lang === LANG}">${name}</button>`).join("")}</div>
      <p class="note">${tr("Les noms des arrêts et des lignes et les infos trafic restent ceux de chaque réseau.")}</p>
      ${publishedNetworks.length > 1 ? `<h3>${tr("Réseaux")}</h3>
      <div class="card"><a class="row" href="#r"><span class="grow">${m.networks.map(n => esc(n.name)).join(", ") || tr("Aucun réseau activé")}<small>${tr("Afficher ou masquer des réseaux")}</small></span>${icon("chevron")}</a></div>` : ""}
      <h3>${tr("Installer ce site")}</h3>
      <p class="small">${tr("Téléchargez le site sur votre appareil : une icône sur l’écran d’accueil, et il s’ouvre comme une app.")}</p>
      ${installed()
        ? `<p class="note">${icon("star")} ${tr("Déjà installé sur cet appareil.")}</p>`
        : `<button id="install" class="wide">${icon("download")} ${tr("Installer ce site")}</button>
           <p id="install-steps" class="note" hidden>${esc(installSteps())}</p>`}
      <details class="more"><summary>${tr("Plus d’infos")}</summary>
        <p>${tr("C’est ce qu’on appelle une « application web » (PWA) : le même site, sans passer par un magasin d’applications. Il s’ouvre en plein écran, marche hors ligne, se met à jour tout seul et se désinstalle comme une app.")}</p>
        <p><b>${tr("Pourquoi c’est sûr :")}</b> ${tr("rien n’est installé dans le système. Le site reste dans le navigateur, isolé du reste de l’appareil : il n’a pas accès à vos fichiers, contacts ou photos, et doit vous demander la permission pour votre position. Il ne vient que de cette adresse, en connexion chiffrée (https), et ses mises à jour aussi. Vos favoris et horaires téléchargés restent sur votre appareil, rien n’est envoyé ailleurs.")}</p></details>
      <h3>${tr("Hors ligne")}</h3>
      <div id="offline"></div>
      <p class="note">${tr("Les horaires sont enregistrés dans ce navigateur, sur cet appareil uniquement : rien n’est envoyé ailleurs. Effacer les données de ce site les supprime.")}</p>
      <h3>${tr("Carte")}</h3>
      <label class="switch"><span class="grow"><b>${tr("Fond de carte détaillé")}</b><small>${tr("Affiche les routes en couleur et davantage de points d’intérêt.")}</small></span>
        <input type="checkbox" id="opt-detailed"${detailedMap() ? " checked" : ""}></label>
      <h3>${tr("Suivi d’itinéraire")}</h3>
      <label class="switch"><span class="grow"><b>${tr("Alertes de descente")}</b><small>${tr("Une vibration, et une notification si vous l’autorisez, à l’approche de votre arrêt.")}</small></span>
        <input type="checkbox" id="opt-alerts"${followSettings().alerts ? " checked" : ""}></label>
      <label class="switch"><span class="grow"><b>${tr("Validation automatique des étapes")}</b><small>${tr("Passe à l’étape suivante quand votre position le confirme.")}</small></span>
        <input type="checkbox" id="opt-auto"${followSettings().automatic ? " checked" : ""}></label>
      <p class="note">${tr("Le suivi marche tant que cette page reste ouverte : l’écran reste allumé pendant le trajet. L’application Android, elle, suit aussi le trajet écran éteint.")}</p>
      <h3>${tr("À propos")}</h3>
      <p class="small"><b>${esc(APP_NAME)}</b> · ${esc(TAGLINE)}.<br>
      <a class="link" href="#a">${tr("Version {0}", esc(VERSION))}</a>. ${tr("Horaires du {0} (jeu {1}), {2} lignes.", esc(m.published), esc(v.v), m.routes.length)}<br>
      ${tr("Source : {0}. Carte © OpenStreetMap, OpenFreeMap.", esc(credits(m.networks.map(n => n.id))))}<br>
      ${tr("Projet indépendant, non affilié au TEC, à la STIB ni à De Lijn.")} <a class="link" href="${esc(HOME_PAGE)}">${tr("Présentation du site")}</a> · <a class="link" href="${esc(PRIVACY_PAGE)}">${tr("Confidentialité")}</a></p>
      <a class="github" href="${GITHUB_URL}" target="_blank" rel="noopener noreferrer">
        <svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${GITHUB_MARK}"/></svg>
        <span class="grow"><b>${tr("Voir sur GitHub")}</b><small>github.com/vidgame</small></span>
        <svg class="i arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9"/></svg>
      </a>
    </div>`;
  drawOffline();
  $("#languages").addEventListener("click", e => {
    const lang = (e.target as HTMLElement).closest<HTMLElement>("[data-lang]")?.dataset.lang as Lang | undefined;
    if (lang && lang !== LANG) changeLanguage(lang, APP, hash());
  });
  $<HTMLInputElement>("#opt-detailed").addEventListener("change", e => {
    chooseDetailed((e.target as HTMLInputElement).checked);
  });
  for (const [id, key] of [["#opt-alerts", "alerts"], ["#opt-auto", "automatic"]] as const) {
    $<HTMLInputElement>(id).addEventListener("change", e => {
      const settings = { ...followSettings(), [key]: (e.target as HTMLInputElement).checked };
      saveFollowSettings(settings);
      if (follower) { follower.alerts = settings.alerts; follower.automatic = settings.automatic; }
    });
  }
  // The browser's own installer when it offers one; otherwise (iPhone, Firefox…) the steps to follow.
  document.getElementById("install")?.addEventListener("click", async () => {
    if (!installPrompt) { $("#install-steps").hidden = false; return; }
    await installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    if (outcome === "accepted") installPrompt = undefined;
    if (!left.aborted) optionsView();
  });
}

/** A disruption as a card that opens, with the lines it touches. */
function alertCard(a: Alert, byId: Map<string, Route>) {
  const lines = [...new Map(a.routes.map(id => byId.get(id)).filter((r): r is Route => !!r).map(r => [r.short, r])).values()];
  return `<details class="alert"><summary>${netTag(a.network ?? TEC)}${esc(a.header || tr("Information"))}<div>${lines.slice(0, 12).map(r => badge(r, "mini")).join("")}${lines.length > 12 ? ` +${lines.length - 12}` : ""}</div></summary>
    <p>${esc(a.description).replace(/\n/g, "<br>")}</p>${a.stopNames?.length ? `<p class="small">${tr("Arrêts concernés : {0}", esc(a.stopNames.slice(0, 12).join(", ")) + (a.stopNames.length > 12 ? "…" : ""))}</p>` : ""}${webLink(a.url) ? `<p><a href="${esc(webLink(a.url))}" target="_blank" rel="noopener noreferrer">${tr(a.network ? "Plus d’infos" : "Détails sur letec.be")}</a></p>` : ""}</details>`;
}

/** Disruptions of one line, filled in once the feed is there (nothing shown when there are none). */
async function lineAlerts(box: HTMLElement, m: Meta, r: Route, open: boolean | "few" = false) {
  const list = (await alerts()).filter(a => a.routes.includes(r.id));
  // Open on the line page when there are one or two; more would push the directions out of sight.
  if (open === "few") open = list.length <= 2;
  if (!box.isConnected || !list.length) return;
  const byId = new Map(m.routes.map(x => [x.id, x]));
  box.innerHTML = `<details class="more line-alerts"${open ? " open" : ""}><summary>${icon("alert")} ${trn(list.length, "{0} perturbation sur cette ligne", "{0} perturbations sur cette ligne")}</summary>
    <div class="card">${list.slice(0, 20).map(a => alertCard(a, byId)).join("")}</div></details>`;
}

/** Star of a line (lines and timetables), as in the Android app. */
function lineStar(r: Route) {
  const on = favouriteLines().some(f => f.routeId === r.id);
  return `<button id="fav-line" class="square${on ? " on" : ""}" aria-pressed="${on}" aria-label="${on ? tr("Retirer la ligne des favoris") : tr("Ajouter la ligne aux favoris")}" title="${on ? tr("Retirer la ligne des favoris") : tr("Ajouter la ligne aux favoris")}">${icon(on ? "starOn" : "star")}</button>`;
}
function bindLineStar(r: Route) {
  document.getElementById("fav-line")?.addEventListener("click", e => {
    toggleFavouriteLine({ routeId: r.id, short: r.short });
    (e.currentTarget as HTMLElement).outerHTML = lineStar(r);
    bindLineStar(r);
  });
}

const lineShare = (m: Meta, r: Route) => lineAddresses(m).of[r.index]
  ? `<button id="share-line" class="square" aria-label="${tr("Partager cette ligne")}" title="${tr("Partager cette ligne")}">${icon("share")}</button>` : "";

const headsignOf = (s: Stops, p: Pattern) => p.headsign || s.name[p.stops[p.stops.length - 1]];

/** The directions of a line, to choose one, and its disruptions. */
async function lineView(routeIndex: number, date?: string) {
  const left = viewLeft();
  selectedTrip = undefined;
  const [m, s, timetable] = await Promise.all([meta(), stops(), route(routeIndex)]);
  if (left.aborted) return;
  const r = m.routes[routeIndex];
  if (!r) return home();
  selectedRoute = r.id;
  const today = brusselsNow().date, day = date || today;
  const when = day === today ? tr("aujourd’hui") : tr("ce jour-là"), end = day === today ? "" : `/${day}`;
  const list = directions(timetable.patterns);
  view.innerHTML = `<div class="head"><a href="#l/${r.index}" class="square" aria-label="${tr("Retour")}" data-back>${icon("back")}</a><h2>${badge(r, "blue")} ${tr("Sens de circulation")}</h2>${lineStar(r)}</div>
    <div class="pad"><p class="muted">${esc(longName(r))}</p>
      ${(note => note ? `<p class="coverage">${esc(note)}</p>` : "")(coverageEnd(m, today, 1, r.network))}
      <div id="line-alerts"></div>
      <h3>${tr("Directions")}</h3>
      <div class="card">${list.map(({ main: p, patterns }) => {
        const count = patterns.reduce((n, x) => n + x.trips.filter(t => runs(m, t.service, day)).length, 0);
        const also = [...new Set(patterns.map(x => headsignOf(s, x)))].filter(name => name !== headsignOf(s, p));
        return `<a class="row" href="#l/${r.index}/${p.index}${end}"><span class="grow">${tr("Vers {0}", esc(headsignOf(s, p)))}
          ${also.length ? `<small>${tr("Aussi vers {0}", esc(also.slice(0, 3).join(", ")))}${also.length > 3 ? "…" : ""}</small>` : ""}<small>${tr("{0} arrêts", p.stops.length)} · ${count ? trn(count, "{0} départ {1}", "{0} départs {1}", when) : tr("pas de service {0}", when)}</small></span>${icon("chevron")}</a>`;
      }).join("") || `<p class="empty">${tr("Aucune course dans les horaires actuels.")}</p>`}</div>
      ${list.length > 1 ? `<a class="outline" href="#l/${r.index}/a${end}">${icon("timetable")} ${tr("Fiche horaire, tous les sens")}</a>` : ""}
    </div>`;
  bindLineStar(r);
  lineAlerts($("#line-alerts"), m, r, "few");
  const every = list.flatMap(way => way.patterns);
  const all = every.flatMap(p => [...p.stops].map(i => [s.lon[i], s.lat[i]] as [number, number]));
  appMap.route(every.map(p => ({ type: "Feature", geometry: { type: "LineString", coordinates: [...p.stops].map(i => [s.lon[i], s.lat[i]]) }, properties: lineColour(r) }) as Feature));
  appMap.fit(all);
}

/** Timetable of a line ("Fiche horaire"): a day's departures as chips, one direction or all of them ("a"), and the
 * stops of the chosen trip. Cancelled trips are struck through when the live feed says so. */
async function linePatternView(routeIndex: number, chosenPattern: number | "a" | undefined, date?: string, tripId?: string) {
  const left = viewLeft();
  const [m, s, timetable] = await Promise.all([meta(), stops(), route(routeIndex)]);
  if (left.aborted) return;
  const r = m.routes[routeIndex];
  const mains = directions(timetable.patterns);
  // A line opened from a list: its first direction, as in the app; the others are one tap away.
  const patternIndex = chosenPattern ?? mains[0]?.main.index ?? "a";
  const all = patternIndex === "a";
  // The whole direction, whichever variant led here: a short trip opened from the map must not hide the others.
  const way = all ? undefined : mains.find(x => x.patterns.some(p => p.index === patternIndex));
  if (!r || (!all && !way)) return home();
  selectedRoute = r.id;
  // Its vehicles at once: the end of this view waits for the live feed of cancelled trips.
  refreshVehicles().catch(() => {});
  const now = brusselsNow();
  const day = date || now.date;
  const pool = way?.patterns ?? timetable.patterns;
  const trips = pool.flatMap(p => p.trips.filter(t => runs(m, t.service, day)).map(t => ({ t, p })))
    .sort((a, b) => a.t.times[0] - b.t.times[0]);
  // The next one to leave, as in the app; after the last departure, the one still on its way.
  const upcoming = day === now.date ? trips.find(x => x.t.times[0] >= now.minutes) ?? trips.find(x => x.t.times[x.t.times.length - 1] >= now.minutes) : trips[0];
  const chosen = trips.find(x => x.t.id === tripId) ?? upcoming ?? trips[trips.length - 1];
  const shownPattern = chosen?.p ?? way?.main ?? mains[0]?.main;
  const trip = chosen?.t;
  selectedTrip = trip ? fullTripId(m, r, trip) : undefined;
  const key = all ? "a" : String(patternIndex);
  const base = `#l/${r.index}/${key}`;
  const label = new Intl.DateTimeFormat(LOCALE, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
  const headsign = (p: Pattern) => headsignOf(s, p);
  /** What sets a trip apart from the usual ones of its direction: where it ends or, failing that, where it starts. */
  const apart = (p: Pattern) => {
    if (all) return pool.some(x => headsign(x) !== headsign(pool[0])) ? headsign(p) : "";
    if (headsign(p) !== headsign(way!.main)) return `→ ${headsign(p)}`;
    const start = s.name[p.stops[0]];
    return s.place[p.stops[0]] !== s.place[way!.main.stops[0]] ? tr("dès {0}", start) : "";
  };
  // The other direction, for the swap button.
  const other = way && mains.find(x => x !== way)?.main;
  const coverage = coverageEnd(m, now.date, 1, r.network);
  view.innerHTML = `
    <div class="head sheet-head"><h2>${badge(r, "blue")} ${tr("Fiche horaire")}</h2>${lineStar(r)}${sizeButton()}<a class="close" href="#">${tr("Fermer")}</a></div>
    <div class="pad direction-box">
      <div class="towards"><a class="grow" href="#l/${r.index}/d/${day}" title="${tr("Choisir le sens")}">${all ? tr("Tous les sens") : tr("Vers {0}", esc(headsign(way!.main)))}${icon("chevron")}</a>
        ${other ? `<a class="square" href="#l/${r.index}/${other.index}/${day}" aria-label="${tr("Inverser le sens : vers {0}", esc(headsign(other)))}" title="${tr("Inverser le sens")}">${icon("swap")}</a>` : ""}${lineShare(m, r)}</div>
    </div>
    <div class="pad">
      ${coverage ? `<p class="coverage">${esc(coverage)}</p>` : ""}
      <div class="section day-row"><h3>${tr("Départs")}</h3>
        <a class="arrow" href="${base}/${addDays(day, -1)}" aria-label="${tr("Jour précédent")}">${icon("back")}</a>
        <label class="day" title="${tr("Choisir une date")}"><span>${esc(label)}</span><input id="pick-day" type="date" value="${day}" aria-label="${tr("Choisir une date, {0}", esc(label))}"></label>
        <a class="arrow" href="${base}/${addDays(day, 1)}" aria-label="${tr("Jour suivant")}">${icon("next")}</a></div>
      <div id="trip-chips" class="chips">${trips.map(({ t, p }) => `<a href="${base}/${day}/${encodeURIComponent(t.id)}" data-trip="${esc(t.id)}" class="chip${t === trip ? " on" : ""}${day === now.date && t.times[0] < now.minutes ? " past" : ""}">${clock(t.times[0])}${apart(p) ? `<small>${esc(apart(p))}</small>` : ""}</a>`).join("")
        || `<p class="muted">${tr(all ? "Aucune course ce jour-là." : "Aucune course dans ce sens ce jour-là.")}</p>`}</div>
      <details id="cancelled-note" class="banner" hidden></details>
      <div id="line-alerts"></div>
      ${trip ? `<p class="origin">${tr(all || headsign(shownPattern) !== headsign(way!.main) ? "Départ de {0} vers {1}" : "Départ de {0}", esc(s.name[shownPattern.stops[0]]), esc(headsign(shownPattern)))}</p>` : ""}
    </div>
    ${trip ? TIMELINE_HEAD : ""}
    <ol class="timeline">${trip ? [...shownPattern.stops].map((stop, i) => `
      <li class="${i === 0 ? "here" : ""}"><span class="at">${clock(trip.times[i])}</span><a href="#p/${s.place[stop]}" class="name">${esc(s.name[stop])}</a>${icon("chevron")}</li>`).join("") : ""}</ol>`;
  bindLineStar(r);
  document.getElementById("share-line")?.addEventListener("click", () => {
    const zone = zoneOf(m, r);
    share(tr("Ligne {0} : {1}", `${r.short}${zone ? ` (${zone.name})` : ""}`, longName(r)), shareable(lineAddresses(m).of[r.index]!), "line");
  });
  lineAlerts($("#line-alerts"), m, r);
  const picker = $<HTMLInputElement>("#pick-day");
  picker.addEventListener("change", () => { if (picker.value) go(`${base}/${picker.value}`); });
  $("#trip-chips .on")?.scrollIntoView({ block: "nearest", inline: "center" });
  const coords = shownPattern ? [...shownPattern.stops].map(i => [s.lon[i], s.lat[i]] as [number, number]) : [];
  appMap.route(shownPattern ? [
    { type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: lineColour(r) },
    ...[...shownPattern.stops].map((stop, i) => ({ type: "Feature", geometry: { type: "Point", coordinates: coords[i] }, properties: { stop, main: i === 0, ...lineColour(r) } }) as Feature),
  ] : []);
  appMap.fit(coords);
  // Trips cancelled today (the live feed only covers the coming hours): struck through, and listed.
  if (Math.abs(daysApart(now.date, day)) <= 1) {
    const updates = await tripUpdates();
    const chips = document.getElementById("trip-chips");
    if (left.aborted || !updates || !chips) return;
    const gone: { time: string; to: string }[] = [];
    for (const { t, p } of trips) {
      if (!updates.get(updateKey(fullTripId(m, r, t), day))?.trip.canceled) continue;
      chips.querySelector(`[data-trip="${CSS.escape(t.id)}"]`)?.classList.add("cancelled");
      gone.push({ time: clock(t.times[0]), to: headsign(p) });
    }
    if (gone.length) {
      const note = $("#cancelled-note");
      note.hidden = false;
      // The first four, as in the app; the banner opens on the whole list.
      const times = `${gone.slice(0, 4).map(g => g.time).join(", ")}${gone.length > 4 ? "…" : ""}`;
      note.innerHTML = `<summary>${icon("warning")}<span>${tr(gone.length > 1 ? "Courses supprimées : {0}" : "Course supprimée : {0}", times)}</span></summary>
        <p>${tr(gone.length > 1 ? "Barrées dans les départs :" : "Barrée dans les départs :")}</p><ul>${gone.map(g => `<li>${g.time} → ${esc(g.to)}</li>`).join("")}</ul>`;
    }
  }
}
const daysApart = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);

/** Every line, as the Android app's "Lignes": a filter by number or destination, and Bus / Métro / Tram. */
async function linesView(type = "all") {
  const left = viewLeft();
  selectedTrip = undefined;
  appMap.route([]);
  const m = await meta();
  if (left.aborted) return;
  const kinds: [string, string, (r: Route) => boolean][] = [
    ["all", tr("Toutes"), () => true], ["bus", tr("Bus"), r => r.type !== 0 && r.type !== 1],
    ["metro", tr("Métro"), r => r.type === 1], ["tram", tr("Tram"), r => r.type === 0],
  ];
  const present = kinds.filter(([, , test]) => m.routes.some(test));
  view.innerHTML = `${head(tr("Lignes et horaires"))}
    <div class="pad">
      <div class="search-field">${icon("search")}<input id="lq" type="search" placeholder="${tr("Ligne ou destination, p. ex. A1 ou Namur")}" aria-label="${tr("Chercher une ligne")}" autocomplete="off"></div>
      <p class="muted hint">${tr("Choisissez une ligne pour consulter ses courses par jour.")}</p>
      <div id="net-chips"></div>
      <div class="chips types" role="group" aria-label="${tr("Type de ligne")}">${present.map(([key, label]) => `<button class="chip${key === type ? " on" : ""}" data-type="${key}" aria-pressed="${key === type}">${key === "metro" || key === "tram" ? plate(key) : ""}${label}</button>`).join("")}</div>
      <div id="fav-lines"></div>
      <div id="llist" class="card"></div>
      <div id="loffers"></div>
      <button id="lmore" class="wide" hidden>${tr("Afficher plus de lignes")}</button>
      <a class="outline" href="#i">${icon("alert")} ${tr("Infos trafic du réseau")}</a>
    </div>`;
  const q = $<HTMLInputElement>("#lq");
  let shown = 60, only = "";
  netChips($("#net-chips"), m, id => { only = id; shown = 60; draw(); });
  $("#loffers").innerHTML = offers();
  const draw = () => {
    const kind = (present.find(([key]) => key === type) ?? kinds[0])[2], test = (r: Route) => kind(r) && (!only || r.net === only);
    const query = q.value.trim();
    const list = (query ? searchLines(m, query, 2000) : [...m.routes].sort((a, b) => rank(a) - rank(b) || a.short.localeCompare(b.short, "fr", { numeric: true }))).filter(test);
    const favs = favouriteLines().map(f => m.routes.find(r => r.id === f.routeId)).filter((r): r is Route => !!r && test(r));
    $("#fav-lines").innerHTML = !query && favs.length ? `<div class="card"><p class="card-title">${tr("Lignes favorites")}</p>${favs.map(f => lineStarRow(f)).join("")}</div>` : "";
    const title = query ? tr("Lignes trouvées") : type === "all" ? tr("Toutes les lignes") : type === "bus" ? tr("Lignes de bus") : type === "metro" ? tr("Lignes de métro") : tr("Lignes de tram");
    $("#llist").innerHTML = list.length ? `<p class="card-title">${title}</p>${list.slice(0, shown).map(r => lineStarRow(r)).join("")}` : `<p class="empty">${tr("Aucune ligne correspondante.")}</p>`;
    $("#lmore").hidden = list.length <= shown;
  };
  q.addEventListener("input", () => { shown = 60; draw(); });
  view.querySelectorAll<HTMLButtonElement>("[data-type]").forEach(b => b.addEventListener("click", () => {
    type = b.dataset.type!;
    view.querySelectorAll<HTMLButtonElement>("[data-type]").forEach(x => { x.classList.toggle("on", x === b); x.setAttribute("aria-pressed", String(x === b)); });
    shown = 60;
    draw();
  }));
  $("#lmore").addEventListener("click", () => { shown += 60; draw(); });
  draw();
}

/** Disruptions in force on a favourite line or at a favourite stop (the Android app's "Infos trafic", narrowed). */
async function favouriteAlerts(m: Meta, s: Stops): Promise<Alert[]> {
  const lines = new Set(favouriteLines().map(f => f.routeId));
  const stopIds = new Set<string>();
  for (const f of favourites()) {
    const place = placeOfStopId(s, f.stopId);
    if (place >= 0) for (const stop of s.placeStops[place]) stopIds.add(fullStopId(m, s, stop));
  }
  if (!lines.size && !stopIds.size) return [];
  return (await alerts()).filter(a => a.routes.some(r => lines.has(r)) || a.stops.some(x => stopIds.has(x)));
}

async function favouritesView() {
  const left = viewLeft();
  selectedTrip = undefined;
  appMap.route([]);
  const [m, s] = await Promise.all([meta(), stops()]);
  if (left.aborted) return;
  const favs = favourites().map(f => ({ ...f, place: placeOfStopId(s, f.stopId) })).filter(f => f.place >= 0);
  const lines = favouriteLines().map(f => m.routes.find(r => r.id === f.routeId)).filter((r): r is Route => !!r);
  const trips = favouriteJourneys();
  // Kept, not dropped: the TEC often takes a stop or a line out of the timetable during works and puts it back
  // after. Said, so a favourite does not just vanish, with a way to remove it for good.
  const goneStops = favourites().filter(f => placeOfStopId(s, f.stopId) < 0);
  const goneLines = favouriteLines().filter(f => !m.routes.some(r => r.id === f.routeId));
  /** Not gone: its network is off. */
  const offNote = (id: string) => { const net = networkOfId(id); return isOff(net) ? tr("Le réseau {0} est désactivé : activez-le dans « Réseaux » pour le retrouver.", esc(netName(net))) : undefined; };
  const goneRow = (name: string, note: string, attribute: string, id: string) => `<div class="row-wrap gone">
      <div class="row"><span class="pin">${icon("alert")}</span><span class="grow">${esc(name)}<small>${note}</small></span></div>
      <button class="go" ${attribute}="${esc(id)}" aria-label="${tr("Retirer {0} des favoris", esc(name))}" title="${tr("Retirer des favoris")}">${icon("close")}</button></div>`;
  const stopRow = (f: { stopId: string; place: number }) => starred(`<a class="row" href="#p/${f.place}"><span class="grow">${esc(s.placeName[f.place])}<small>${tr("Prochains départs")}</small></span>${icon("chevron")}</a>`,
    true, `data-fav-stop="${esc(f.stopId)}"`, tr("Retirer {0} des favoris", s.placeName[f.place]));
  const favLineRow = (r: Route) => lineStarRow(r, `<a class="row" href="#l/${r.index}"><span class="grow">${tr("Ligne {0}", esc(r.short))}<small>${modeName(r)} · ${esc(longName(r))}</small></span>${icon("chevron")}</a>`);
  const none = (text: string) => `<div class="card"><p class="empty">${text}</p></div>`;
  const gone = (rows: string[]) => rows.length ? `<div class="card gone-favs">${rows.join("")}</div>` : "";
  view.innerHTML = `${head(tr("Favoris"))}
    <div class="pad">
      <div id="fav-alerts"></div>
      <h3>${tr("Arrêts favoris")}</h3>
      ${favs.length ? `<div class="card">${favs.map(stopRow).join("")}</div>` : goneStops.length ? "" : none(tr("Ouvrez un arrêt et touchez son étoile pour retrouver ses départs ici."))}
      ${gone(goneStops.map(f => goneRow(f.name, offNote(f.stopId) ?? tr("Absent des horaires actuels (travaux ou arrêt supprimé) : il reviendra ici s’il reparaît."), "data-forget-stop", f.stopId)))}
      <h3>${tr("Lignes favorites")}</h3>
      ${lines.length ? `<div class="card">${lines.map(favLineRow).join("")}</div>` : goneLines.length ? "" : none(tr("Touchez l’étoile à côté d’une ligne pour retrouver ses horaires ici."))}
      ${gone(goneLines.map(f => goneRow(tr("Ligne {0}", f.short), offNote(f.routeId) ?? tr("Absente des horaires actuels (travaux ou ligne supprimée) : elle reviendra ici si elle reparaît."), "data-forget-line", f.routeId)))}
      <h3>${tr("Trajets favoris")}</h3>
      ${trips.length ? `<div class="card">${trips.map((f, i) => starred(`<button class="row" data-trip="${i}"><span class="grow">${esc(f.from.label)} → ${esc(f.to.label)}<small>${tr("Calculer l’itinéraire maintenant")}</small></span>${icon("chevron")}</button>`,
          true, `data-remove="${i}"`, tr("Retirer le trajet des favoris"))).join("")}</div>`
        : none(tr("Calculez un trajet puis ajoutez-le aux favoris pour le retrouver ici."))}
    </div>`;
  favouriteAlerts(m, s).then(list => {
    const box = document.getElementById("fav-alerts");
    if (!box?.isConnected || !list.length) return;
    const byId = new Map(m.routes.map(r => [r.id, r]));
    // Folded when there are more than two, so the favourites themselves stay in sight.
    box.innerHTML = `<details class="more line-alerts"${list.length <= 2 ? " open" : ""}><summary>${icon("alert")} ${trn(list.length, "{0} perturbation sur vos favoris", "{0} perturbations sur vos favoris")}</summary>
      <div class="card">${list.slice(0, 20).map(a => alertCard(a, byId)).join("")}</div></details>`;
  }).catch(() => {});
  view.querySelectorAll<HTMLButtonElement>("[data-trip]").forEach(b => b.addEventListener("click", async () => {
    const f = trips[Number(b.dataset.trip)];
    const [from, to] = await Promise.all([placeFromRef(f.from.label, f.from.ref), placeFromRef(f.to.label, f.to.ref)]);
    if (!from || !to) { appMap.toast(tr("Un arrêt de ce trajet n’existe plus dans les horaires actuels.")); return; }
    Object.assign(journeyState, { from, to, results: undefined, when: "" });
    go("#j");
  }));
  view.querySelectorAll<HTMLButtonElement>("[data-remove]").forEach(b => b.addEventListener("click", () => {
    removeFavouriteJourney(Number(b.dataset.remove));
    favouritesView();
  }));
  view.querySelectorAll<HTMLButtonElement>("[data-forget-stop]").forEach(b => b.addEventListener("click", () => {
    saveFavourites(favourites().filter(f => f.stopId !== b.dataset.forgetStop));
    favouritesView();
  }));
  view.querySelectorAll<HTMLButtonElement>("[data-forget-line]").forEach(b => b.addEventListener("click", () => {
    const line = favouriteLines().find(f => f.routeId === b.dataset.forgetLine);
    if (line) toggleFavouriteLine(line);
    favouritesView();
  }));
}

// ---------- journey follow-up ("Lancer le suivi") ----------
let follower: Follower | undefined;
let followUpdates: Map<string, TripUpdate> | undefined;
let followBuses: Map<string, Vehicle> | undefined;

async function startFollow(j: Journey) {
  const settings = followSettings();
  // The alert before the stop is a notification when allowed (asked once, at this tap); a vibration otherwise.
  if (settings.alerts && typeof Notification !== "undefined" && Notification.permission === "default") {
    try { await Notification.requestPermission(); } catch { /* refused or not offered */ }
  }
  const [s, { v }] = await Promise.all([stops(), version()]);
  const to = journeyState.to, from = journeyState.from;
  if (!to || !from) return;
  const [lat, lon] = centreOf(s, to);
  follower?.stop();
  follower = Follower.create(s, j, v, journeyState.date ?? brusselsNow().date, from.label, { label: to.label, lat, lon },
    settings.automatic, settings.alerts, followChanged);
  follower.start();
  go("#s");
}

function stopFollow() {
  follower?.stop();
  follower = undefined;
  appMap.me(null);
  drawFollowChip();
}

function followChanged() {
  const f = follower;
  appMap.me(f?.fix ? [f.fix.lat, f.fix.lon] : null);
  drawFollowChip();
  if (hash() === "#s" && f) drawFollow(f);
}

/** While a journey is followed, a chip over the map leads back to it from anywhere. */
function drawFollowChip() {
  const chips = $("#map-tools");
  let chip = document.getElementById("follow-chip");
  if (!follower || hash() === "#s") { chip?.remove(); return; }
  if (!chip) {
    chip = document.createElement("a");
    chip.id = "follow-chip";
    chip.className = "chip-btn active";
    chip.setAttribute("href", "#s");
    chips.prepend(chip);
  }
  chip.innerHTML = `${icon("directions")} ${tr("Suivi · étape {0}/{1}", follower.state.step + 1, follower.steps.length)}`;
}

async function followView() {
  const left = viewLeft();
  selectedTrip = undefined;
  const [s, { v }] = await Promise.all([stops(), version()]);
  if (!follower) {
    const settings = followSettings();
    follower = await Follower.resume(s, v, settings.automatic, settings.alerts, followChanged);
    follower?.start();
  }
  // The follow-up itself goes on when its page is left: its chip leads back to it.
  if (left.aborted) return drawFollowChip();
  if (!follower) {
    view.innerHTML = `${head(tr("Suivi d’itinéraire"))}<div class="pad"><p class="muted">${tr("Aucun suivi en cours. Calculez un itinéraire, ouvrez-le, puis touchez « Lancer le suivi ».")}</p>
      <a class="go-here" href="#j">${icon("directions")} ${tr("Itinéraire")}</a></div>`;
    return;
  }
  const f = follower;
  const to = await placeFromPoint(f.state.to.label, f.state.to.lat, f.state.to.lon);
  if (left.aborted) return;
  drawJourney(s, f.journey, undefined, to);
  drawFollow(f);
  const tick = async () => {
    const [u, list] = await Promise.all([tripUpdates(), vehicles().catch(() => [] as Vehicle[])]);
    followUpdates = u;
    followBuses = busesByTrip(list);
    if (follower !== f) return;
    const step = f.step;
    const m = await meta();
    const live = step.kind === "ride" ? legLive(m, s, f.journey.legs[step.leg], followUpdates, followBuses).arr : undefined;
    f.progress(live && !live.cancelled ? live.minutes : undefined);
    const missing: Missed[] = [];
    followRisk(f, m, s, missing);
    if (missing.length) await findNexts(m, s, missing, f.state.date);
    if (follower !== f) return;
    const danger = followRisk(f, m, s);
    if (danger) {
      const l = f.journey.legs[danger.change + 1];
      f.warn(danger.change, danger.risk.broken, danger.risk.broken ? tr("Correspondance compromise") : tr("Correspondance risquée"),
        `${lineName(l.route)}, ${s.name[l.pattern.stops[l.from]]}. ${missedText(danger.risk)} ${nextText(l, danger.risk)}`.trim());
    }
    await still(left);
    if (hash() === "#s") drawFollow(f);
  };
  tick();
  poll(tick, 15_000);
}

/** The first change ahead worth a warning, seen from the step the traveller is at. */
function followRisk(f: Follower, m: Meta, s: Stops, missing?: Missed[]): { change: number; risk: Risk } | undefined {
  const step = f.step, j = f.journey;
  const leg = step.kind === "arrive" || step.leg < 0 ? j.legs.length : step.leg;
  if (leg >= j.legs.length) return undefined;
  const { risks } = journeyRisks(j, f.state.date, j.legs.map(l => legLive(m, s, l, followUpdates, followBuses)), missing, leg);
  const change = risks.findIndex((r, i) => i >= leg && r.risky);
  return change < 0 ? undefined : { change, risk: risks[change] };
}

/** Another journey for what is left: from the next stop to get off at, or from the stop where the traveller waits. */
async function planAgain(f: Follower, m: Meta, s: Stops) {
  const step = f.step;
  if (step.kind === "arrive" || step.leg < 0) return;
  const l = f.journey.legs[step.leg], riding = step.kind === "ride";
  const [from, to] = await Promise.all([placeFromPlace(s.place[l.pattern.stops[riding ? l.to : l.from]]), placeFromPoint(f.state.to.label, f.state.to.lat, f.state.to.lon)]);
  const at = riding ? f.at(step.leg, "to", legLive(m, s, l, followUpdates, followBuses).arr?.minutes) : 0;
  const when = at > Date.now() ? brusselsNow(at) : undefined;
  Object.assign(journeyState, { from, to, results: undefined, open: undefined, arrive: false, by: undefined, when: when && `${when.date}T${clock(when.minutes)}` });
  go("#j");
}

/** What a step says, as in the Android app ("Montez à…", "Préparez-vous à descendre à…"). */
function stepText(f: Follower, step: Step, m: Meta, s: Stops): { icon: keyof typeof ICONS; title: string; lines: string[]; action: string; color?: string } {
  const j = f.journey;
  const at = (minutes: number) => clock(minutes);
  const until = (epoch: number) => {
    const min = Math.round((epoch - Date.now()) / 60000);
    if (min < 0) return "";
    if (min === 0) return tr(" · maintenant");
    return brusselsNow(epoch).date !== brusselsNow().date ? ` · ${lowerDay(dayLabel(epoch))}` : tr(" · dans {0}", duration(min));
  };
  if (step.kind === "walk") {
    const d = f.distanceTo(step.lat, step.lon);
    const next = step.leg >= 0 ? j.legs[step.leg] : undefined;
    const lines = [d !== undefined ? tr("À {0} m à vol d’oiseau", Math.round(d)) : tr("Environ {0} min à pied", Math.max(1, step.minutes))];
    if (next) lines.push(`${lineName(next.route)} · ${tr("départ à {0}", at(next.depart))}${until(f.at(step.leg, "from"))}`);
    return { icon: "walk", title: tr("Marchez jusqu’à {0}", step.name), lines, action: tr("Étape suivante") };
  }
  if (step.kind === "board") {
    const l = j.legs[step.leg], live = legLive(m, s, l, followUpdates, followBuses).dep;
    const leave = live && !live.cancelled ? live.minutes : l.depart;
    const lines = [`${lineName(l.route)} · ${tr("direction {0}", headsignOf(s, l.pattern))}`,
      `${tr("Départ à {0}", at(leave))}${live ? ` (${live.cancelled ? tr("course supprimée") : `${live.gps ? tr("estim. GPS, ") : live.carried ? tr("estimation, ") : ""}${delayText(Math.round(live.delay / 60))}`})` : tr(" · horaire prévu")}${until(f.at(step.leg, "from", leave))}`];
    return { icon: "bus", title: tr("Montez à {0}", s.name[l.pattern.stops[l.from]]), lines, action: tr("Je suis à bord"), color: legClass(step.leg) };
  }
  if (step.kind === "ride") {
    const l = j.legs[step.leg], live = legLive(m, s, l, followUpdates, followBuses).arr;
    const arrive = live && !live.cancelled ? live.minutes : l.arrive;
    const name = s.name[l.pattern.stops[l.to]];
    // Stops left, from the timetable (shifted by the live delay when known).
    const delay = live ? live.delay / 60 : 0;
    const nowMinutes = (Date.now() - epochOf(f.state.date, 0)) / 60000;
    let left = 0;
    for (let i = l.from + 1; i <= l.to; i++) if (l.trip.times[i] - l.shift + delay >= nowMinutes) left++;
    const title = f.approach === "here" ? tr("Descendez ici · {0}", name) : f.approach === "prepare" ? tr("Préparez-vous à descendre à {0}", name) : tr("Descendez à {0}", name);
    return { icon: "flag", title, color: legClass(step.leg), action: tr("Je suis descendu"),
      lines: [`${name} · ${tr("arrivée prévue à {0}", at(arrive))}${live ? ` (${live.gps ? tr("estim. GPS, ") : live.carried ? tr("estimation, ") : ""}${delayText(Math.round(live.delay / 60))})` : ""}`, left ? trn(left, "{0} arrêt restant", "{0} arrêts restants") : tr("Prochain arrêt")] };
  }
  return { icon: "check", title: tr("Arrivée à destination"), lines: [`${f.state.to.label} · ${tr("itinéraire terminé")}`], action: tr("Terminer") };
}
const lineName = (r: Route) => `${modeName(r)} ${several() ? `${netName(r.net)} ` : ""}${r.short}`;

let lastFollowAnnounce = "";
async function drawFollow(f: Follower) {
  const [m, s] = await Promise.all([meta(), stops()]), missing: Missed[] = [];
  followRisk(f, m, s, missing);
  if (missing.length) await findNexts(m, s, missing, f.state.date);
  if (hash() !== "#s" || follower !== f) return;
  const step = f.step, text = stepText(f, step, m, s);
  const total = f.steps.length, index = f.state.step;
  // A new step, or "Préparez-vous à descendre": read aloud once.
  const said = `${index}|${f.approach ?? ""}`;
  if (said !== lastFollowAnnounce) { lastFollowAnnounce = said; announce(tr("Étape {0} sur {1} : {2}.", index + 1, total, text.title)); }
  const upcoming = f.steps.slice(index + 1).map(x => { const t = stepText(f, x, m, s); return `<li class="${t.color ?? ""}">${icon(t.icon)}<span>${esc(t.title)}</span></li>`; }).join("");
  const danger = followRisk(f, m, s), riskLeg = danger && f.journey.legs[danger.change + 1];
  const warning = danger && riskLeg ? `<div class="risk-card${danger.risk.broken ? " broken" : ""}">${icon("alert")}<div class="grow">
        <p><b>${danger.risk.broken ? tr("Correspondance compromise") : tr("Correspondance risquée")}</b> · ${esc(`${lineName(riskLeg.route)}, ${s.name[riskLeg.pattern.stops[riskLeg.from]]}`)}</p>
        <p>${esc(`${missedText(danger.risk)} ${nextText(riskLeg, danger.risk)}`.trim())}</p>
        <button id="plan-again" class="outline">${icon("directions")} ${tr("Chercher un autre trajet")}</button></div></div>` : "";
  const keepPanel = view.querySelector(".follow") !== null;
  const html = `${keepPanel ? "" : head(tr("Suivi d’itinéraire"))}
    <div class="pad follow">
      <p class="muted small">${tr("Étape {0} sur {1}", index + 1, total)} · ${esc(f.state.from)} → ${esc(f.state.to.label)}</p>
      <div class="step-card${f.approach ? ` ${f.approach}` : ""} ${text.color ?? ""}">
        <span class="step-icon">${icon(text.icon)}</span>
        <div class="grow"><p class="step-title">${esc(text.title)}</p>${text.lines.map(x => `<p class="step-line">${esc(x)}</p>`).join("")}</div>
      </div>
      ${warning}
      <button id="step-next" class="go-here wide-btn">${icon(step.kind === "arrive" ? "check" : "next")} ${esc(text.action)}</button>
      <p class="note">${f.positionError ? esc(f.positionError) : f.fix ? (f.automatic ? `${icon("locate")} ${tr("Position suivie : les étapes avancent toutes seules. Gardez cette page ouverte.")}` : `${icon("locate")} ${tr("Position suivie.")}`) : tr("Recherche de votre position…")}</p>
      ${upcoming ? `<h3>${tr("Ensuite")}</h3><ol class="steps">${upcoming}</ol>` : ""}
      <button id="follow-stop" class="outline wide-btn">${icon("close")} ${tr("Arrêter le suivi")}</button>
    </div>`;
  const focused = document.activeElement?.id;
  if (keepPanel) view.querySelector(".follow")!.outerHTML = html; else view.innerHTML = html;
  // Redrawn every few seconds: the keyboard focus stays on the same button.
  if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
  $("#step-next").addEventListener("click", () => {
    if (f.step.kind === "arrive") { stopFollow(); go("#"); return; }
    f.next();
  });
  document.getElementById("plan-again")?.addEventListener("click", () => planAgain(f, m, s));
  $("#follow-stop").addEventListener("click", () => { stopFollow(); go("#j"); });
}

// ---------- layout: floating search, side panel (computer) or sliding sheet (phone) ----------
const wide = () => window.innerWidth >= 800;
type Sheet = "peek" | "half" | "full";
const sheetHeights = (): Record<Sheet, number> => ({
  peek: Math.round(window.innerHeight * 0.3),
  half: Math.round(window.innerHeight * (document.body.classList.contains("trip") ? 0.44 : 0.54)),
  full: window.innerHeight,
});
let sliding: ReturnType<typeof setTimeout> | undefined;
function setSheet(state: Sheet) {
  const covered = mapCovered();
  // The time of its transition (styles.css).
  $("#panel").classList.add("sliding");
  clearTimeout(sliding);
  sliding = setTimeout(() => $("#panel").classList.remove("sliding"), 300);
  document.body.dataset.sheet = state;
  // The vehicles were not drawn meanwhile.
  if (covered && !mapCovered()) refreshVehicles().catch(() => {});
  $("#panel").style.removeProperty("height");
  document.querySelectorAll("[data-size]").forEach(button => { button.outerHTML = sizeButton(); });
}

/** On phones, views that cover the page, map included, as in the app; the others come up under the map. */
const PAGES = new Set(["f", "ln", "r", "o", "a", "i", "j", "js"]);

/** "Agrandir la carte" (phones): the bare map alone, without the header and the shortcuts. */
function enlargeMap(on: boolean) {
  document.body.classList.toggle("map-full", on);
  const button = $("#map-size");
  button.innerHTML = icon(on ? "reduce" : "expand");
  button.title = button.ariaLabel = on ? tr("Réduire la carte") : tr("Agrandir la carte");
}

/** Home is the bare map, on every screen; any other view opens the panel. */
function layout(kind: string) {
  const isHome = kind === "", isPage = PAGES.has(kind), wasPage = document.body.classList.contains("page");
  document.body.classList.toggle("home", isHome);
  document.body.classList.toggle("page", isPage);
  // A trip leaves the map more room on phones: no search box, a lower sheet.
  document.body.classList.toggle("trip", kind === "t");
  if (!isHome) enlargeMap(false);
  document.body.classList.remove("panel-hidden");
  setSheet(isHome ? "peek" : isPage ? "full" : kind !== "n" && !wasPage && document.body.dataset.sheet === "full" ? "full" : "half");
  document.querySelectorAll<HTMLAnchorElement>("#nav a").forEach(a => {
    const on = a.getAttribute("href") === `#${kind}`;
    a.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  $("#settings").classList.toggle("active", kind === "o");
  $("#settings").title = $("#settings").ariaLabel = kind === "o" ? tr("Fermer les réglages") : tr("Réglages");
  document.body.classList.toggle("panel-right", kind === "o");
  $("#q-clear").hidden = !$<HTMLInputElement>("#q").value && (isHome || !wide());
}

// ---------- recent searches (by stop and route id: indexes change with every timetable) ----------
interface Recent { kind: "p" | "l"; id: string }
function recents(): Recent[] {
  try {
    const list = JSON.parse(localStorage.getItem("letec.recent") ?? "[]");
    return Array.isArray(list) ? list.filter(r => (r?.kind === "p" || r?.kind === "l") && typeof r.id === "string") : [];
  } catch { return []; }
}
function remember(entry: Recent) {
  const list = [entry, ...recents().filter(r => r.kind !== entry.kind || r.id !== entry.id)].slice(0, 6);
  try { localStorage.setItem("letec.recent", JSON.stringify(list)); } catch { /* private mode */ }
}

/** "A vers B", "de A à B", "A > B", "A → B": an itinerary typed in the search box. "vers B" alone: to B. In English and
 *  Dutch, their own words or "vers". */
const [JOURNEY_QUERY, TO_QUERY] = {
  fr: [/^\s*(?:de(?:puis)?\s+)?(.+?)(?:\s+(?:vers|à|a|jusqu'?à)\s+|\s*(?:->|→|>)\s*)(.+?)\s*$/i, /^\s*(?:vers|aller à|aller a|jusqu'?à)\s+(.+?)\s*$/i],
  en: [/^\s*(?:from\s+)?(.+?)(?:\s+(?:to|vers)\s+|\s*(?:->|→|>)\s*)(.+?)\s*$/i, /^\s*(?:go to|to|vers)\s+(.+?)\s*$/i],
  nl: [/^\s*(?:van(?:af|uit)?\s+)?(.+?)(?:\s+(?:naar|tot|vers)\s+|\s*(?:->|→|>)\s*)(.+?)\s*$/i, /^\s*(?:naar|tot|vers)\s+(.+?)\s*$/i],
}[LANG];

/** Place rows of the search box, each with a shortcut to an itinerary towards that stop, as in Google Maps. */
const searchPlaceRow = (s: Stops, place: number, kind = "pin") => `
  <div class="row-wrap">
    <a class="row" href="#p/${place}"><span class="pin">${icon(kind as keyof typeof ICONS)}</span>
      <span class="grow">${esc(s.placeName[place])}<small>${netTag(placeNet(s, place))}${trn(s.placeStops[place].length, "{0} point d’arrêt", "{0} points d’arrêt")}</small></span></a>
    <a class="go" href="#j//${place}" aria-label="${tr("Itinéraire vers {0}", esc(s.placeName[place]))}" title="${tr("Itinéraire vers ici")}">${icon("directions")}</a>
  </div>`;

function setupSearch() {
  const q = $<HTMLInputElement>("#q"), results = $("#results"), clear = $("#q-clear");
  // On narrow phones (under 360 px) the logo and the "Bêta" tag leave little room: a shorter hint that fits.
  q.placeholder = window.innerWidth >= 360 ? tr("Arrêt, ligne ou itinéraire") : tr("Arrêt, ligne, trajet");
  const close = () => { results.hidden = true; results.innerHTML = ""; };
  const label = (text: string) => `<p class="results-label">${esc(text)}</p>`;

  /** Empty box: shortcuts, recent searches and favourites, as Google Maps does when the box is touched. */
  const options = (m: Meta, s: Stops) => {
    const recent = recents().map(r => {
      if (r.kind === "l") { const route = lineById(m, r.id); return route ? lineRow(route) : ""; }
      const place = placeOfStopId(s, r.id);
      return place >= 0 ? searchPlaceRow(s, place, "clock") : "";
    }).filter(Boolean);
    const favs = favourites().map(f => placeOfStopId(s, f.stopId)).filter(p => p >= 0).slice(0, 4);
    const trips = favouriteJourneys().slice(0, 3);
    const tripRows = trips.map((f, i) => `<button class="row journey-row" data-fav-trip="${i}"><span class="pin">${icon("directions")}</span><span class="grow">${esc(f.from.label)} → ${esc(f.to.label)}<small>${tr("Trajet favori")}</small></span>${icon("chevron")}</button>`).join("");
    return `
      <div class="shortcuts">
        <a class="shortcut" href="#j">${icon("directions")}<span>${tr("Itinéraire")}</span></a>
        <a class="shortcut" href="#n">${icon("pin")}<span>${tr("Arrêts proches")}</span></a>
        <a class="shortcut" href="#ln">${icon("timetable")}<span>${tr("Lignes")}</span></a>
        <a class="shortcut" href="#f">${icon("star")}<span>${tr("Favoris")}</span></a>
        <a class="shortcut" href="#i">${icon("alert")}<span>${tr("Infos trafic")}</span></a>
      </div>
      ${recent.length ? label(tr("Récents")) + recent.join("") : ""}
      ${favs.length || trips.length ? label(tr("Favoris")) + tripRows + favs.map(p => searchPlaceRow(s, p, "star")).join("") : ""}
      ${!recent.length && !favs.length && !trips.length ? `<p class="empty small">${tr("Tapez un arrêt, une ligne ou un trajet, par exemple « Gosselies vers Fleurus ».")}</p>` : ""}`;
  };

  /** Itinerary rows for a typed "A vers B" or "vers B". */
  const journeyRows = (s: Stops, query: string) => {
    const both = JOURNEY_QUERY.exec(query), only = TO_QUERY.exec(query);
    if (only) {
      const to = searchPlaces(s, only[1], 1)[0];
      if (to !== undefined) return journeyRow(`#j//${to}`, tr("Vers {0}", s.placeName[to]));
    }
    if (both && both[1].trim().length >= 3 && both[2].trim().length >= 3) {
      const from = searchPlaces(s, both[1], 1)[0], to = searchPlaces(s, both[2], 1)[0];
      if (from !== undefined && to !== undefined && from !== to) return journeyRow(`#j/${from}/${to}`, `${s.placeName[from]} → ${s.placeName[to]}`);
    }
    return "";
  };
  const journeyRow = (href: string, text: string) =>
    `<a class="row journey-row" href="${href}"><span class="pin">${icon("directions")}</span><span class="grow">${tr("Itinéraire")}<small>${esc(text)}</small></span>${icon("chevron")}</a>`;

  /** What was typed when the results on screen were drawn. */
  let drawnFor: string | undefined;
  const update = async () => {
    clear.hidden = !q.value && (document.body.classList.contains("home") || !wide());
    const [m, s] = await Promise.all([meta(), stops()]);
    if (document.activeElement !== q && !q.value.trim()) return close();
    if (!q.value.trim()) {
      results.innerHTML = options(m, s);
      // Disruptions on the favourites, once the feed is there: one row above everything, to the Favoris page.
      favouriteAlerts(m, s).then(list => {
        if (!list.length || q.value.trim() || results.hidden || results.querySelector(".fav-alert")) return;
        results.insertAdjacentHTML("afterbegin", `<a class="row fav-alert" href="#f"><span class="pin warn">${icon("alert")}</span><span class="grow">${trn(list.length, "{0} perturbation sur vos favoris", "{0} perturbations sur vos favoris")}<small>${tr("Lignes ou arrêts favoris touchés")}</small></span>${icon("chevron")}</a>`);
      }).catch(() => {});
    } else {
      const journey = journeyRows(s, q.value);
      if (journey) startPlanner();
      // Stops are still listed after an itinerary: a stop name can contain "à" too.
      const lines = searchLines(m, q.value, 4);
      const places = searchPlaces(s, q.value, lines.length ? 8 : 10);
      // A line number ("21", "M3", "E83") lists its lines first; a stop name lists its stops first, so Enter opens
      // the stop rather than a line whose route description happens to contain the name.
      const byNumber = lines.some(r => fold(r.short).startsWith(fold(q.value)));
      const lineRows = lines.map(lineRow).join(""), placeRows = places.map(p => searchPlaceRow(s, p)).join("");
      const local = journey + (byNumber ? lineRows + placeRows : placeRows + lineRows);
      // Addresses, towns and shops (Photon) under the stops, as in Google Maps.
      const wantsPlaces = q.value.trim().length >= 3 && !journey;
      results.innerHTML = (local || (wantsPlaces ? "" : `<p class="empty">${tr("Aucun arrêt ni ligne ne correspond. Pour un trajet : « départ vers arrivée ».")}</p>`))
        + (wantsPlaces ? `<div id="q-addr"><p class="empty small">${tr("Recherche des lieux…")}</p></div>` : "") + offers();
      if (wantsPlaces) lookup();
    }
    results.hidden = false;
    drawnFor = q.value;
  };
  const lookup = debounced(350, signal => searchAddresses(q.value, signal), list => {
    const box = document.getElementById("q-addr");
    if (!box) return;
    box.innerHTML = list.length
      ? `<p class="results-label">${tr("Lieux")}</p>` + list.slice(0, 5).map(p => `<a class="row" href="#m/${p.lat.toFixed(5)}/${p.lon.toFixed(5)}/${encodeURIComponent(p.name)}"><span class="pin">${icon("place")}</span><span class="grow">${esc(p.name)}<small>${esc(p.address)}</small></span></a>`).join("")
        + `<p class="attrib">${tr("Lieux via Photon · © OpenStreetMap")}</p>`
      : results.querySelector(".row:not(.offer)") ? "" : `<p class="empty">${tr("Aucun arrêt, ligne ni lieu ne correspond. Pour un trajet : « départ vers arrivée ».")}</p>`;
  }, () => { const box = document.getElementById("q-addr"); if (box) box.innerHTML = ""; });
  q.addEventListener("input", () => { update().catch(console.error); });
  q.addEventListener("focus", () => { update().catch(console.error); });
  q.addEventListener("keydown", e => {
    if (e.key === "Escape") { close(); q.blur(); }
    if (e.key === "Enter") {
      const first = () => results.querySelector<HTMLAnchorElement>("a.row, a.shortcut")?.click();
      // Typed faster than the results come (stops still loading): the first one opens as soon as it is there.
      if (!results.hidden && drawnFor === q.value) first();
      else update().then(first, console.error);
    }
  });
  arrowKeys([q], results, () => q);
  // A result opens its view: the search is done. Stops and lines opened from here become "Récents".
  results.addEventListener("click", async e => {
    const favTrip = (e.target as Element).closest<HTMLElement>("[data-fav-trip]");
    if (favTrip) {
      const f = favouriteJourneys()[Number(favTrip.dataset.favTrip)];
      q.value = ""; close(); q.blur();
      const [from, to] = f ? await Promise.all([placeFromRef(f.from.label, f.from.ref), placeFromRef(f.to.label, f.to.ref)]) : [];
      if (!from || !to) return;
      Object.assign(journeyState, { from, to, results: undefined, when: "" });
      if (hash() === "#j") route_(); else go("#j");
      return;
    }
    const link = (e.target as Element).closest<HTMLAnchorElement>("a");
    if (!link) return;
    const [kind, index] = (link.getAttribute("href") ?? "").slice(1).split("/");
    q.value = ""; close(); q.blur();
    if (kind === "p") { const s = await stops(); const own = s.placeStops[Number(index)]; if (own?.length) remember({ kind: "p", id: s.id[own[0]] }); }
    if (kind === "l") { const m = await meta(); const r = m.routes[Number(index)]; if (r) remember({ kind: "l", id: r.id }); }
  });
  document.addEventListener("pointerdown", e => {
    if (!(e.target as Element).closest("#search, #results")) close();
  });
  // Like Google Maps, the cross clears the search, or closes what is open and goes back to the map.
  clear.addEventListener("click", () => {
    if (q.value) { q.value = ""; q.focus(); update().catch(console.error); clear.hidden = document.body.classList.contains("home") || !wide(); }
    else go("#");
  });
  // "/" jumps to the search box from anywhere, as on many map sites.
  document.addEventListener("keydown", e => {
    if (e.key === "/" && !(e.target as Element).closest?.("input, textarea")) { e.preventDefault(); q.focus(); }
  });
  // On a slow connection the box is there well before this script: what was typed meanwhile is searched now.
  if (document.activeElement === q) update().catch(console.error);
}

function setupPanel() {
  enlargeMap(false);
  $("#map-size").addEventListener("click", () => enlargeMap(!document.body.classList.contains("map-full")));
  watchMotion($("#panel"), $("#map"));
  const panel = $("#panel"), handle = $("#handle"), toggle = $("#panel-toggle");
  toggle.addEventListener("click", () => {
    const hidden = document.body.classList.toggle("panel-hidden");
    toggle.title = toggle.ariaLabel = hidden ? tr("Afficher le panneau") : tr("Masquer le panneau");
  });
  panel.addEventListener("click", e => {
    if (!(e.target as Element).closest("[data-size]")) return;
    setSheet(document.body.dataset.sheet === "full" ? "half" : "full");
    // Drawn again with its new label: the keyboard stays on it.
    panel.querySelector<HTMLElement>("[data-size]")?.focus({ preventScroll: true });
  });
  // Phone sheet: drag the handle (it snaps to low, half or full height) or tap it to go one step up.
  let startY = 0, startHeight = 0, dragging = false, moved = false;
  handle.addEventListener("pointerdown", e => {
    if (wide()) return;
    dragging = true; moved = false; startY = e.clientY; startHeight = panel.getBoundingClientRect().height;
    handle.setPointerCapture(e.pointerId);
    panel.classList.add("dragging");
  });
  handle.addEventListener("pointermove", e => {
    if (!dragging) return;
    const dy = e.clientY - startY;
    if (Math.abs(dy) > 6) moved = true;
    const { peek, full } = sheetHeights();
    panel.style.height = `${Math.min(full, Math.max(peek * 0.6, startHeight - dy))}px`;
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    panel.classList.remove("dragging");
    const heights = sheetHeights(), now = panel.getBoundingClientRect().height;
    const current = (document.body.dataset.sheet ?? "half") as Sheet;
    const order: Sheet[] = ["peek", "half", "full"];
    const next = moved
      ? order.reduce((best, s) => Math.abs(heights[s] - now) < Math.abs(heights[best] - now) ? s : best, current)
      : current === "full" ? "half" : order[order.indexOf(current) + 1];
    setSheet(next);
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
  // From the keyboard (Enter or Space: a click without a pointer), one step up, back to half from full.
  handle.addEventListener("click", e => {
    if (e.detail !== 0 || wide()) return;
    const current = (document.body.dataset.sheet ?? "half") as Sheet;
    setSheet(current === "full" ? "half" : current === "half" ? "full" : "half");
  });
}

/** Says something to screen readers without moving the focus (results found, a new follow-up step). */
function announce(text: string) {
  const box = document.getElementById("announce");
  if (!box) return;
  box.textContent = "";
  // A fresh text, a moment later, is read even when it is the same as the last one.
  setTimeout(() => { box.textContent = text; }, 50);
}

/** Arrow keys between search fields and what they found (links and buttons, in one box): down from a field to the
 * first, up and down between them, up from the first or Escape back to the field being filled. */
function arrowKeys(fields: HTMLInputElement[], box: HTMLElement, field: () => HTMLInputElement) {
  const items = () => [...box.querySelectorAll<HTMLElement>("a[href], button")].filter(el => el.getClientRects().length > 0);
  for (const input of fields) input.addEventListener("keydown", e => {
    if (e.key !== "ArrowDown" || box.hidden) return;
    const first = items()[0];
    if (!first) return;
    e.preventDefault();
    first.focus();
  });
  box.addEventListener("keydown", e => {
    const list = items(), at = list.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    if (e.key === "ArrowDown") { e.preventDefault(); list[Math.min(at + 1, list.length - 1)].focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); (at === 0 ? field() : list[at - 1]).focus(); }
    else if (e.key === "Escape") { e.preventDefault(); field().focus(); }
  });
}

// ---------- router ----------
/** Reloads the page, at most once a minute (index.html uses the same mark): never a reload loop. */
function reloadOnce(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem("letec.reloaded") || 0) < 60_000) return false;
    sessionStorage.setItem("letec.reloaded", String(Date.now()));
  } catch { return false; }
  location.reload();
  return true;
}

// ---------- addresses that survive a new timetable ----------
// Stops and lines are numbered in the order of each timetable, and that order changes with every publication: a stop
// kept as a bookmark or on the home screen ("#p/12") could open another stop the next week. The address shown carries
// the stop or line id as well ("#p/12~<stop id>"); opened later, the id finds the right one again.

function keyed(arg: string | undefined): { index: number; key: string | undefined } {
  const [index, key] = (arg ?? "").split("~");
  return { index: Number(index), key: key ? decodeURIComponent(key) : undefined };
}

function showKey(kind: string, index: number, key: string, rest = "") {
  rename(`#${kind}/${index}~${encodeURIComponent(key)}${rest}`);
}

/** Opened on a stop or a line of a network that is off (a link received, say): shows it. Not later, for "Retour" not to
 *  bring back a network just hidden. True when the page is being loaded again. */
function bringNetwork(key: string | undefined): boolean {
  return routeGeneration === 1 && !!key && isOff(networkOfId(key)) && switchNetwork(networkOfId(key), true, true);
}

/** The place of a "#p/…" address, or -1 when its stop is no longer in the timetable. */
async function placeOf(arg: string | undefined): Promise<number> {
  const left = viewLeft();
  const { index, key } = keyed(arg);
  const s = await stops();
  const stop = key === undefined ? s.placeStops[index]?.[0] : s.id.indexOf(key);
  if (stop === undefined || stop < 0) return bringNetwork(key) ? new Promise(() => {}) : -1;
  const place = s.place[stop];
  if (!left.aborted) showKey("p", place, s.id[stop]);
  return place;
}

/** One end of a "#j/…/…" address: undefined when empty, -1 when its stop is no longer in the timetable. */
async function endOf(arg: string | undefined): Promise<number | undefined> {
  if (!arg) return undefined;
  const { index, key } = keyed(arg);
  const s = await stops();
  const stop = key === undefined ? s.placeStops[index]?.[0] : s.id.indexOf(key);
  return stop !== undefined && stop >= 0 ? s.place[stop] : bringNetwork(key) ? new Promise(() => {}) : -1;
}

/** Writes the stop ids beside the ends of an itinerary address, as for "#p/…": a bookmark keeps its stops. */
async function showEnds(from?: number, to?: number) {
  const left = viewLeft();
  const s = await stops();
  if (left.aborted) return;
  const end = (place?: number) => place === undefined ? "" : `${place}~${encodeURIComponent(s.id[s.placeStops[place][0]])}`;
  rename(from === undefined && to === undefined ? "#j" : `#j/${end(from)}/${end(to)}`);
}

/** A line's own page has a short address (src/lines.ts); its other pages keep the line id. */
function showLine(m: Meta, line: number, rest = "") {
  const short = rest ? undefined : lineAddresses(m).of[line];
  if (short) rename(`#${short}`, short); else showKey("l", line, m.routes[line].id, rest);
}

/** The line of a "#l/…" address, or -1 when it is no longer in the timetable. */
async function lineOf(arg: string | undefined, rest = ""): Promise<number> {
  const left = viewLeft();
  const { index, key } = keyed(arg);
  const m = await meta();
  const line = key === undefined ? (m.routes[index] ? index : -1) : lineById(m, key)?.index ?? -1;
  if (line < 0 && bringNetwork(key)) return new Promise(() => {});
  if (line >= 0 && !left.aborted) showLine(m, line, rest);
  return line;
}

function gone(what: string) {
  toast(tr("{0} ne figure plus dans les horaires actuels.", what));
  goHome();
}

/** Puts the keyboard focus on the view's title (or the panel), unless a view already focused one of its fields. */
function focusView() {
  const active = document.activeElement;
  if (active && active !== document.body && active.isConnected) return;
  const target = view.querySelector<HTMLElement>("h2") ?? (kindShown() ? $("#panel") : null);
  if (!target) return;
  target.tabIndex = -1;
  target.focus({ preventScroll: true });
}
const kindShown = () => !document.body.classList.contains("home");

// Listeners a view puts on the document or the map end with it: left by the keyboard or the browser's history, without
// a tap that would have noticed it, the view would otherwise stay in memory with them.
let viewScope = new AbortController();
/** The signal that the view being drawn is left; read at the start of a view, before it waits for anything. After each
 * wait the view checks it (`if (left.aborted) return;`): left meanwhile, it must not draw over the one shown now. */
const viewLeft = () => viewScope.signal;

/** "tec/liege/8": the line; "tec/25": the choice between the lines of that number. */
async function shortAddressView(address: string) {
  const left = viewLeft();
  const m = await meta();
  if (left.aborted) return;
  const network = address.split("/")[0];
  if (bringNetwork(`${network}:`)) return;
  if (!m.networks.some(n => n.id === network)) return home();
  const found = lineAddresses(m).find(address);
  if (!found.length) return gone(tr("Cette ligne"));
  if (found.length > 1) return chooseLineView(m, address, found);
  showLine(m, found[0]);
  await linePatternView(found[0], undefined);
}

function chooseLineView(m: Meta, address: string, found: number[]) {
  rename(`#${address}`, address);
  selectedTrip = undefined;
  const row = (r: Route) => `<a class="row" href="#l/${r.index}">${badge(r)}<span class="grow">${esc(zoneOf(m, r)?.name ?? modeName(r))}<small>${netTag(r.net)}${esc(longName(r))}</small></span>${icon("chevron")}</a>`;
  view.innerHTML = `${head(tr("Quelle ligne {0} ?", esc(m.routes[found[0]].short)))}
    <div class="pad"><p class="muted">${tr("{0} lignes portent ce numéro.", found.length)}</p>
      <div class="card">${found.map(i => row(m.routes[i])).join("")}</div></div>`;
}

let routeGeneration = 0;
const SLOW_MS = 15_000;
async function route_() {
  const generation = ++routeGeneration;
  viewScope.abort();
  viewScope = new AbortController();
  clearInterval(pollTimer);
  selectedRoute = undefined;
  selectedTrips = undefined;
  settle();
  const [kind, ...args] = hash().slice(1).split("/");
  // A link of the panel followed from the keyboard disappears with the old view: the focus then goes to the new view.
  const focusInView = view.contains(document.activeElement);
  layout(kind);
  meta().then(m => { shownMeta = m; }, () => {});
  if (kind !== "m") appMap?.pin(null);
  drawFollowChip();
  // Still loading after a while: said, with a way out. The downloads go on: slow, they may well end.
  let slow: HTMLElement | undefined;
  const slowTimer = setTimeout(() => {
    if (generation !== routeGeneration) return;
    slow = document.createElement("div");
    slow.setAttribute("role", "status");
    slow.innerHTML = `<p class="empty">${tr("La connexion est lente ou ne répond plus.")}</p><button class="wide">${tr("Réessayer")}</button>`;
    slow.querySelector("button")!.addEventListener("click", askAgain);
    view.append(slow);
  }, SLOW_MS);
  // A new view starts at its top, as soon as it is drawn and not once its live data is there too: whoever scrolls
  // meanwhile would be sent back up. A trip goes to the stop it is at.
  let atTop = kind === "t";
  const firstDrawn = new MutationObserver(changes => {
    if (generation !== routeGeneration) return firstDrawn.disconnect();
    if (changes.every(c => [...c.addedNodes, ...c.removedNodes].every(n => n === slow))) return;
    firstDrawn.disconnect();
    atTop = true;
    view.scrollTop = 0;
  });
  if (!atTop) firstDrawn.observe(view, { childList: true });
  try {
    if (kind === "p") {
      const place = await placeOf(args[0]);
      if (generation !== routeGeneration) return;
      if (place < 0) return gone(tr("Cet arrêt"));
      await placeView(place);
    }
    else if (kind === "t") await tripView(Number(args[0]), Number(args[1]), decodeURIComponent(args[2]), args[3], Number(args[4]));
    else if (kind === "j") {
      const [from, to] = await Promise.all([endOf(args[0]), endOf(args[1])]);
      if (generation !== routeGeneration) return;
      // A stop that left the timetable: say so, and keep the planner with the other end.
      if (from === -1 || to === -1) toast(tr("{0} ne figure plus dans les horaires actuels.", tr("Cet arrêt")));
      const kept = (end?: number) => end === -1 ? undefined : end;
      if (args[0] || args[1]) await showEnds(kept(from), kept(to));
      if (generation !== routeGeneration) return;
      await journeyView(kept(from), kept(to));
    }
    else if (kind === "i") await infoView();
    else if (kind === "o") await optionsView();
    else if (kind === "a") stageView();
    else if (kind === "f") await favouritesView();
    else if (kind === "l" && args[1] === "a" && !args[2]) {
      // The timetable of every direction: often kept as a bookmark, so its address is kept stable too.
      const line = await lineOf(args[0], "/a");
      if (generation !== routeGeneration) return;
      if (line < 0) return gone(tr("Cette ligne"));
      await linePatternView(line, "a", undefined, undefined);
    }
    else if (kind === "l" && args[1] === "d") {
      const line = await lineOf(args[0], args[2] ? `/d/${args[2]}` : "/d");
      if (generation !== routeGeneration) return;
      if (line < 0) return gone(tr("Cette ligne"));
      await lineView(line, args[2]);
    }
    else if (kind === "l" && args[1]) await linePatternView(Number(args[0]), args[1] === "a" ? "a" : Number(args[1]), args[2], args[3] ? decodeURIComponent(args[3]) : undefined);
    else if (kind === "ln") await linesView();
    else if (kind === "r") await networksView();
    else if (kind === "js") await openSharedJourney(args.join("/"));
    else if (kind === "m") await pinView(Number(args[0]), Number(args[1]), args[2] ? decodeURIComponent(args[2]) : undefined);
    else if (kind === "s") await followView();
    else if (kind === "l") {
      const line = await lineOf(args[0]);
      if (generation !== routeGeneration) return;
      if (line < 0) return gone(tr("Cette ligne"));
      await linePatternView(line, undefined);
    }
    else if (args[0]) await shortAddressView([kind, ...args].join("/"));
    else await home();
    // Left meanwhile: the vehicles, the focus and the scroll are those of the view shown now.
    if (generation !== routeGeneration) return;
    // Selection may have changed (trip opened or left): restyle the vehicles now rather than at the next poll.
    Promise.resolve(mapComing).then(() => { if (generation === routeGeneration) refreshVehicles().catch(() => {}); });
    if (focusInView) focusView();
  } catch (error) {
    console.error(error);
    // A view left before it finished loading must not replace the one shown now with its error.
    if (generation !== routeGeneration) return;
    // New timetables were published since this page loaded: its files are gone, the reload brings the new ones.
    if (isOutdated(error) && reloadOnce()) {
      view.innerHTML = `<p class="empty">${tr("Nouveaux horaires : rechargement…")}</p>`;
      return;
    }
    view.innerHTML = `<p class="empty">${tr(navigator.onLine ? "Impossible de charger les horaires." : "Impossible de charger les horaires hors ligne : ouvrez cette page une fois connecté.")}</p><button id="again" class="wide">${tr("Réessayer")}</button>`;
    $("#again").addEventListener("click", () => { loading(); route_(); });
  } finally {
    clearTimeout(slowTimer);
    firstDrawn.disconnect();
    slow?.remove();
  }
  if (!atTop) view.scrollTop = 0;
}

/** The map, or a stand-in (nomap.ts) when it cannot be shown: the rest of the site never depends on it. */
async function openMap(): Promise<AppMap> {
  let problem: MapProblem = "download";
  try {
    const { createMap } = await import("./map.ts");
    problem = "webgl";
    return createMap($("#map"), {
      stop: async stop => { const s = await stops(); go(`#p/${s.place[stop]}`); },
      vehicle: id => { if (id.startsWith("#t/")) go(id); else vehicleView(id); },
      pin: (lat, lon) => { go(`#m/${lat.toFixed(5)}/${lon.toFixed(5)}`); },
    }, $<HTMLButtonElement>("#vehicles-chip"));
  } catch (error) {
    console.warn(tr("Carte indisponible"), error);
    return noMap($("#map"), problem);
  }
}

async function start() {
  const kept = takeKeptSearch();
  // Timetables first: they download while the much larger map library is still on its way.
  meta().then(m => { shownMeta = m; }, () => {});
  stops().catch(() => {});
  // The browser reopens the page where it was left: "Arrêts proches" would cover half the map at every start. A page
  // opened on it starts on the bare map instead (links to a stop, a line or a trip still open them).
  if (hash() === "#n") history.replaceState(null, "", location.pathname + location.search);
  layout(hash().slice(1).split("/")[0]);
  setupSearch();
  setupPanel();
  setupMapMenu();
  // Before any view shows them.
  meta().then(m => renewFavouriteLines(id => lineById(m, id)?.id)).catch(() => {});
  // The gear opens the settings, and closes them when they are open (back to where the user was).
  $("#settings").addEventListener("click", e => {
    if (hash() !== "#o") return;
    e.preventDefault();
    if (history.length > 1) history.back(); else go("#");
  });
  const everything = published().then(v => {
    publishedNetworks = v.networks;
    $("#networks-chip").hidden = v.networks.length < 2;
  }, () => {});
  // Its library is much the largest file: the views do not wait for it.
  const late = lateMap();
  appMap = late.map;
  mapComing = openMap().then(map => { appMap = map; mapComing = undefined; late.handOver(map); });
  await everything;
  onAddress(route_);
  loading();
  if (hash() !== "#s" && readFollow()) {
    const [s, { v }] = await Promise.all([stops(), version()]);
    const settings = followSettings();
    follower = await Follower.resume(s, v, settings.automatic, settings.alerts, followChanged);
    follower?.start();
  }
  watchForUpdates();
  // Nothing to show yet: the first thing is to choose.
  if (!hash().slice(1) && publishedNetworks.length > 1 && !chosenNetworks().length) history.replaceState(null, "", "#r");
  await resumeSearch(kept).catch(() => {});
  await route_();
  const [m, s] = await Promise.all([meta(), stops(), mapComing]);
  appMap.showStops(s, new Map(m.routes.filter(r => kindOf(r) !== "bus").map(r => [r.index, kindOf(r)])), m.networks.map(n => n.id));
  refreshVehicles();
  // Showing the vehicles again places those without GPS at once.
  $("#vehicles-chip").addEventListener("click", () => { refreshVehicles().catch(() => {}); });
  // Every 10 s: estimated vehicles move smoothly; live positions are only fetched again once they are 20 s old.
  setInterval(() => { if (!document.hidden) { checkLive(); refreshVehicles().catch(() => {}); } }, 10_000);
  // Map buttons on phones ride just above the sheet, whatever its height (none on the bare map).
  const panel = $("#panel");
  new ResizeObserver(() => document.documentElement.style.setProperty("--sheet-height", `${panel.getBoundingClientRect().height}px`)).observe(panel);
  if ("serviceWorker" in navigator && import.meta.env.PROD) {
    offlineReady = navigator.serviceWorker.register(`${APP}sw.js`).then(registration => { keepLoadedFiles(); meta().then(m => keepShortAddresses(m.networks.map(n => n.id))).catch(() => {}); return !!registration && workerInCharge(); }).catch(() => false);
    // Installed before the app moved to /app/: have the old worker of the root replaced now (site/public/sw.js), it
    // hands over the timetables kept offline.
    if (new URL(APP).pathname === "/app/") navigator.serviceWorker.getRegistrations().then(all => {
      for (const old of all) if (new URL(old.scope).pathname === "/") old.update().catch(() => {});
    }, () => {});
  }
  // From close by, the vehicles that come on screen get their minutes late.
  // Once it is still: on a fast series of flicks, each one would otherwise start on the work left by the one before.
  let waits = false;
  appMap.map.on("moveend", async () => {
    if (waits) return;
    waits = true;
    await allStill();
    waits = false;
    drawLiveCaption();
    if (nearEnough()) refreshVehicles().catch(() => {});
  });
  setupLegend();
  // The rest of the timetable, once the map no longer needs the connection.
  await Promise.race([new Promise(resolve => appMap.map.once("idle", resolve)), new Promise(resolve => setTimeout(resolve, 4000))]);
  // Nor a search, which brings what it needs of it first.
  await noSearch();
  syncOffline();
}

start().catch(error => {
  console.error(error);
  view.innerHTML = `<p class="empty">${tr("{0} n’a pas pu démarrer. Vérifiez la connexion puis rechargez la page.", esc(APP_NAME))}</p>`;
});
