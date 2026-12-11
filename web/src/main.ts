import "./styles.css";
import {
  departures, downloadAll, fold, meta, nearby, route, runs, scheduledPositions, searchPlaces, stops, version,
  type Departure, type Meta, type Pattern, type Route, type Stops, type Trip,
} from "./data.ts";
import type { AppMap, Feature, VehicleKind } from "./map.ts";
import { METRO, NAVY } from "./palette.ts";
import { placeFromPlace, placeFromPoint, plan, type Journey, type Place } from "./planner.ts";
import { alerts, liveTimes, status, tripUpdates, updateKey, vehicles, type Live } from "./realtime.ts";
import { addDays, brusselsNow, clock, epochOf } from "./time.ts";

// ---------- helpers ----------
const $ = <T extends HTMLElement>(selector: string, root: ParentNode = document) => root.querySelector<T>(selector)!;
const esc = (value: unknown) => String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const view = $("#view");
// TEC gives almost every line the same yellow: like the Android app, badges are navy (blue for the line being looked at).
const badge = (r: Route, kind = "") => `<span class="badge ${kind}${r.type === 1 ? " metro" : ""}"${r.type === 1 ? ' title="Métro"' : ""}>${esc(r.short || "?")}</span>`;
const ICONS: Record<string, string> = {
  back: '<path d="M19 12H5M11 18l-6-6 6-6"/>',
  next: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  pin: '<path d="M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z"/><circle cx="12" cy="9" r="2.5"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>',
  starOn: '<path fill="currentColor" d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>',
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
};
const icon = (name: keyof typeof ICONS) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
const back = () => `<a href="#" class="square" aria-label="Retour">${icon("back")}</a>`;
const head = (title: string, extra = "") => `<div class="head">${back()}<h2>${title}</h2>${extra}</div>`;
const placeRow = (s: Stops, place: number, end: string) => `
  <a class="row" href="#p/${place}"><span class="pin">${icon("pin")}</span>
    <span class="grow">${esc(s.placeName[place])}<small>${s.placeStops[place].length} point${s.placeStops[place].length > 1 ? "s" : ""} d’arrêt</small></span>
    <span class="end">${end}${icon("chevron")}</span></a>`;
const stopLabel = (s: Stops, stop: number) => {
  const place = s.placeName[s.place[stop]], name = s.name[stop];
  const rest = name.startsWith(place) ? name.slice(place.length).replace(/^[\s,-]+/, "") : "";
  return rest || (name !== place ? name : "");
};
const fullStopId = (m: Meta, s: Stops, stop: number) => m.stopPrefix + s.id[stop];
const fullTripId = (m: Meta, trip: Trip) => m.tripPrefix + trip.id;
const minutesUntil = (date: string, minutes: number) => Math.round((epochOf(date, minutes) - Date.now()) / 60000);
const loading = (text = "Chargement…") => { view.innerHTML = `<p class="empty">${esc(text)}</p>`; };

/** The address if it is an ordinary web page; anything else (javascript:, data:…) from a feed is dropped. */
const webLink = (url: string | undefined) => {
  try { return url && /^https?:$/.test(new URL(url).protocol) ? url : ""; } catch { return ""; }
};

// "Retour" links that go back in history (the page that opened a trip) rather than home; no inline handlers (CSP).
view.addEventListener("click", event => {
  if (!(event.target as Element).closest?.("[data-back]")) return;
  event.preventDefault();
  if (history.length > 1) history.back(); else location.hash = "#";
});

const delayClass = (delay: number) => delay > 5 ? "very-late" : delay > 1 ? "late" : delay < -1 ? "early" : "ontime";

function timeCell(date: string, scheduled: number, live: Live | undefined, showCountdown = true) {
  if (live?.cancelled) return `<span class="time"><s>${clock(scheduled)}</s><small class="late">Supprimé</small></span>`;
  if (live?.skipped) return `<span class="time"><s>${clock(scheduled)}</s><small class="late">Arrêt non desservi</small></span>`;
  const actual = live ? live.minutes : scheduled;
  const until = minutesUntil(date, actual);
  const delay = live ? Math.round(live.delay / 60) : 0;
  const liveTag = live ? `<small class="${delayClass(delay)}">${delay > 0 ? `+${delay} min` : delay < 0 ? `${delay} min` : "à l’heure"}</small>` : "";
  const countdown = showCountdown && until >= 0 && until < 60 ? `<b class="${live ? "live" : ""}">${until <= 0 ? "maint." : `${until} min`}</b>` : "";
  const shown = live && Math.abs(delay) >= 1 ? `<s class="old">${clock(scheduled)}</s> ${clock(actual)}` : clock(actual);
  return `<span class="time">${countdown || shown}${countdown ? `<small>${shown}</small>` : ""}${liveTag}</span>`;
}

/** Time on the left of a timeline row: scheduled time, or the live one with its delay. */
function atCell(scheduled: number, live?: Live) {
  if (live?.cancelled || live?.skipped) return `<span class="at"><s>${clock(scheduled)}</s><small class="late">${live.cancelled ? "Supprimé" : "Non desservi"}</small></span>`;
  if (!live) return `<span class="at">${clock(scheduled)}</span>`;
  const delay = Math.round(live.delay / 60);
  return `<span class="at ${delayClass(delay)}">${clock(live.minutes)}<small>${delay > 0 ? `+${delay} min` : delay < 0 ? `${delay} min` : "à l’heure"}</small></span>`;
}

// ---------- favourites (kept by stop id: indexes change with every timetable) ----------
interface Favourite { stopId: string; name: string }
function favourites(): Favourite[] {
  try {
    const list = JSON.parse(localStorage.getItem("letec.favs") ?? "[]");
    return Array.isArray(list) ? list.filter(f => typeof f?.stopId === "string") : [];
  } catch { return []; }
}
const saveFavourites = (list: Favourite[]) => { try { localStorage.setItem("letec.favs", JSON.stringify(list)); } catch { /* private mode */ } };
function placeOfStopId(s: Stops, stopId: string) {
  const i = s.id.indexOf(stopId);
  return i < 0 ? -1 : s.place[i];
}

// ---------- map ----------
let appMap: AppMap;
let selectedTrip: string | undefined;
/** GTFS route_id of the line being looked at (line, timetable or trip page): only its vehicles are drawn. */
let selectedRoute: string | undefined;
let pollTimer: number | undefined;
const poll = (fn: () => void, every = 30_000) => {
  clearInterval(pollTimer);
  pollTimer = window.setInterval(() => { if (!document.hidden) fn(); }, every);
};

/** GTFS route_type: 1 is the Charleroi metro, 0 the Liège tram, everything else a bus. */
const kindOf = (r: Route | undefined): VehicleKind => r?.type === 1 ? "metro" : r?.type === 0 ? "tram" : "bus";

async function refreshVehicles() {
  const [m, list] = await Promise.all([meta(), vehicles()]);
  const byId = new Map(m.routes.map(r => [r.id, r]));
  const feature = (id: string, tripId: string, r: Route | undefined, lon: number, lat: number, estimated: boolean): Feature => {
    const kind = kindOf(r), selected = !!selectedTrip && tripId === selectedTrip;
    return {
      type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] },
      properties: { id, line: r?.short ?? "", kind, estimated, color: kind === "metro" ? METRO : NAVY,
        icon: kind + (selected ? "-sel" : estimated ? "-est" : ""), selected, faded: !!selectedTrip && !selected },
    };
  };
  const shown = selectedRoute ? list.filter(v => v.trip.routeId === selectedRoute) : list;
  const features = shown.map(v => feature(v.id, v.trip.tripId, byId.get(v.trip.routeId), v.lon, v.lat, false));
  // The metro sends no GPS: its trains are placed from the timetable, unless one of them does report a position.
  const live = new Set(list.map(v => v.trip.tripId));
  const now = brusselsNow();
  const metros = m.routes.filter(r => r.type === 1 && (!selectedRoute || r.id === selectedRoute)).map(r => r.index);
  for (const e of await scheduledPositions(metros, now.date, now.seconds)) {
    const tripId = fullTripId(m, e.trip);
    if (live.has(tripId)) continue;
    // Its id is the trip page: a tap opens it, as for a live vehicle.
    features.push(feature(`#t/${e.route}/${e.pattern.index}/${encodeURIComponent(e.trip.id)}/${e.date}/${e.position}`, tripId, m.routes[e.route], e.lon, e.lat, true));
  }
  appMap.vehicles(features, !!selectedRoute);
  // The count rides on the "Véhicules" chip; a relay problem shows there as a warning sign, explained on hover.
  const problem = status("vehicle-position");
  $("#live").textContent = list.length ? String(shown.length) : problem ? "!" : "";
  $("#vehicles-chip").classList.toggle("warn", !!problem && !list.length);
  $("#vehicles-chip").title = problem ?? `${shown.length} véhicules en direct${selectedRoute ? " sur cette ligne" : ""}`;
}

// ---------- views ----------
async function home() {
  selectedTrip = undefined;
  appMap.route([]);
  // The bare map: its panel is hidden, nothing to list (nearby stops are one tap away on "À proximité").
  if (document.body.classList.contains("home")) { view.innerHTML = ""; return; }
  const [m, s] = await Promise.all([meta(), stops()]);
  const favs = favourites().map(f => placeOfStopId(s, f.stopId)).filter(place => place >= 0);
  view.innerHTML = `
    <div class="pad">
      <div class="section"><h3>Arrêts à proximité</h3><button id="near" class="square" aria-label="Ma position" title="Ma position">${icon("locate")}</button></div>
      <p id="near-note" class="muted small">Dans un rayon de 2 km autour du centre de la carte.</p>
      <div id="nearby" class="card"></div>
      ${favs.length ? `<h3>Favoris</h3><div class="card">${favs.slice(0, 5).map(place => placeRow(s, place, "")).join("")}</div>` : ""}
    </div>`;

  // Nearby stops follow the map, like the phone's "Arrêts proches" (no location permission needed).
  const box = $("#nearby");
  const showNearby = () => {
    if (!box.isConnected) { appMap.map.off("moveend", showNearby); return; }
    if (appMap.map.getZoom() < 11) {
      box.innerHTML = `<p class="empty">Zoomez sur la carte pour voir les arrêts proches.</p>`;
      return;
    }
    const c = appMap.map.getCenter();
    const seen = new Set<number>();
    const places = nearby(s, c.lat, c.lng, 2000).map(n => ({ ...n, place: s.place[n.stop] }))
      .filter(n => !seen.has(n.place) && seen.add(n.place)).slice(0, 12);
    box.innerHTML = places.length
      ? places.map(n => placeRow(s, n.place, distance(n.meters))).join("")
      : `<p class="empty">Aucun arrêt TEC dans un rayon de 2 km.</p>`;
  };
  appMap.map.on("moveend", showNearby);
  showNearby();
  $("#near").addEventListener("click", () => locate((lat, lon) => {
    $("#near-note").textContent = "Autour de votre position.";
    appMap.map.flyTo({ center: [lon, lat], zoom: 15 });
  }));
}

const distance = (meters: number) => meters < 1000 ? `${Math.round(meters / 10) * 10} m` : `${(meters / 1000).toFixed(1).replace(".", ",")} km`;

/** Lines whose number starts with the query (or whose name contains it), shortest numbers first. */
function searchLines(m: Meta, query: string, limit: number): Route[] {
  const q = fold(query);
  if (!q) return [];
  const exact = (r: Route) => fold(r.short) === q;
  return m.routes.filter(r => fold(r.short).startsWith(q) || (q.length > 3 && fold(r.long).includes(q)))
    .sort((a, b) => Number(exact(b)) - Number(exact(a)) || a.short.length - b.short.length || a.short.localeCompare(b.short, "fr", { numeric: true }))
    .slice(0, limit);
}
const lineRow = (r: Route) => `<a class="row" href="#l/${r.index}">${badge(r)}<span class="grow">Ligne ${esc(r.short)}<small>${esc(r.long)}</small></span>${icon("chevron")}</a>`;

function locate(done: (lat: number, lon: number) => void) {
  if (!navigator.geolocation) return alert("Géolocalisation indisponible sur cet appareil.");
  navigator.geolocation.getCurrentPosition(p => done(p.coords.latitude, p.coords.longitude),
    () => alert("Position refusée ou indisponible."), { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
}

async function placeView(place: number) {
  selectedTrip = undefined;
  const [m, s] = await Promise.all([meta(), stops()]);
  if (!s.placeName[place]) return home();
  const own = s.placeStops[place];
  const fav = favourites().some(f => own.includes(s.id.indexOf(f.stopId)));
  view.innerHTML = `
    ${head("Arrêt")}
    <div class="pad">
      <div class="section">
        <div class="grow"><p class="title">${esc(s.placeName[place])}</p>
          <span class="muted">${own.length} point${own.length > 1 ? "s" : ""} d’arrêt</span></div>
        <button id="fav" class="square${fav ? " on" : ""}" aria-label="${fav ? "Retirer des favoris" : "Ajouter aux favoris"}" aria-pressed="${fav}">${icon(fav ? "starOn" : "star")}</button>
      </div>
      <div class="actions">
        <a class="go-here" href="#j//${place}">${icon("directions")} Aller ici</a>
        <a class="outline" href="#j/${place}/">${icon("up")} Partir d’ici</a>
      </div>
      <hr>
      <div class="section"><h3>Prochains départs</h3><button id="reload" class="square" aria-label="Actualiser">${icon("refresh")}</button></div>
      <p class="muted small">Horaires prévus pour les 3 prochaines heures, en heure belge.</p>
      <div id="lines" class="chips" role="group" aria-label="Filtrer par ligne"></div>
      <div id="deps" class="card"><p class="empty">Chargement des horaires…</p></div>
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
  let only: number | undefined; // route index chosen in the line filter
  const box = $("#deps");
  const lines = $("#lines");
  const drawLines = () => {
    const routes = [...new Map(list.map(d => [d.route.index, d.route])).values()]
      .sort((a, b) => a.short.localeCompare(b.short, "fr", { numeric: true }));
    lines.hidden = routes.length < 2;
    lines.innerHTML = `<button class="chip${only === undefined ? " on" : ""}" data-r="">Toutes</button>` +
      routes.map(r => `<button class="chip${only === r.index ? " on" : ""}" data-r="${r.index}" aria-pressed="${only === r.index}">${esc(r.short)}</button>`).join("");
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
      const live = updates ? liveTimes(updates.get(updateKey(fullTripId(m, d.trip), d.date)), [...d.pattern.stops].map(i => fullStopId(m, s, i)), d.trip.times, d.date)[d.position] : undefined;
      return { d, live };
    }).filter(({ d, live }) => (only === undefined || d.route.index === only) && minutesUntil(d.date, live ? live.minutes : d.minutes) >= -1);
    box.innerHTML = rows.length ? rows.slice(0, 40).map(({ d, live }) => `
      <a class="row dep" href="#t/${d.route.index}/${d.pattern.index}/${encodeURIComponent(d.trip.id)}/${d.date}/${d.position}">
        ${badge(d.route)}
        <span class="grow">${esc(d.pattern.headsign || s.name[d.pattern.stops[d.pattern.stops.length - 1]])}<small>${esc(stopLabel(s, d.stop))}</small></span>
        ${timeCell(d.date, d.minutes, live)}${icon("chevron")}
      </a>`).join("") + (updates ? "" : `<p class="empty small">${updates === null ? "Chargement des retards en direct…" : `${esc(status("trip-update") ?? "Temps réel indisponible")} : horaires théoriques.`}</p>`)
      : `<p class="empty">Aucun départ dans les 3 prochaines heures.</p>`;
  };
  let shown = false;
  const render = async () => {
    if (!shown) { shown = true; draw(null); }
    lastUpdates = await tripUpdates();
    draw(lastUpdates);
  };
  const load = async () => {
    const now = brusselsNow();
    list = await departures(own, now.date, now.minutes - 2, now.minutes + 180, 80);
    drawLines();
    await render();
  };
  $("#reload").addEventListener("click", () => load());
  await load();
  poll(load);
}

async function tripView(routeIndex: number, patternIndex: number, tripId: string, date: string, position: number) {
  const [m, s, timetable] = await Promise.all([meta(), stops(), route(routeIndex)]);
  const pattern: Pattern | undefined = timetable.patterns[patternIndex];
  const trip = pattern?.trips.find(t => t.id === tripId);
  if (!pattern || !trip) return home();
  const r = m.routes[routeIndex];
  selectedRoute = r?.id;
  selectedTrip = fullTripId(m, trip);
  const ids = [...pattern.stops].map(i => fullStopId(m, s, i));
  view.innerHTML = `
    <div class="head"><a href="#" class="square" aria-label="Retour" data-back>${icon("back")}</a>
      ${badge(r, "blue")}<h2>Course</h2></div>
    <div class="pad">
      <div class="towards"><span class="grow">Vers ${esc(pattern.headsign)}</span>
        <a class="square" href="#l/${r.index}/${pattern.index}/${date}/${encodeURIComponent(trip.id)}" aria-label="Fiche horaire de la ligne" title="Fiche horaire de la ligne">${icon("timetable")}</a></div>
      <p class="muted small">${esc(r.long)}</p>
      <p class="muted small">Départ de ${esc(s.name[pattern.stops[position]])}</p>
    </div>
    <ol id="stops" class="timeline"></ol>`;
  const coords = [...pattern.stops].map(i => [s.lon[i], s.lat[i]] as [number, number]);
  appMap.route([
    { type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: {} },
    ...[...pattern.stops].map((stop, i) => ({ type: "Feature", geometry: { type: "Point", coordinates: coords[i] }, properties: { stop, main: i === position } }) as Feature),
  ]);
  appMap.fit(coords);
  const list = $("#stops");
  const draw = (updates: Awaited<ReturnType<typeof tripUpdates>>) => {
    if (!list.isConnected) return;
    const live = liveTimes(updates?.get(updateKey(selectedTrip!, date)), ids, trip.times, date);
    list.innerHTML = [...pattern.stops].map((stop, i) => {
      const past = minutesUntil(date, live[i]?.minutes ?? trip.times[i]) < 0;
      return `<li class="${past ? "past" : ""} ${i === position ? "here" : ""}">
        ${atCell(trip.times[i], live[i])}<a href="#p/${s.place[stop]}" class="name">${esc(s.name[stop])}</a>${icon("chevron")}</li>`;
    }).join("");
  };
  const render = async () => { draw(await tripUpdates()); refreshVehicles().catch(() => {}); };
  // Timetable first, so the stops show at once; live delays follow when the feed arrives.
  draw(undefined);
  // Bring the boarding stop into view, as the phone does, instead of always starting at the first stop.
  list.children[position]?.scrollIntoView({ block: "center" });
  render();
  poll(render);
}

async function vehicleView(id: string) {
  const [m, list] = await Promise.all([meta(), vehicles()]);
  const v = list.find(x => x.id === id);
  const r = v && m.routes.find(x => x.id === v.trip.routeId);
  if (!v || !r) return;
  const t = await route(r.index);
  const tripId = v.trip.tripId.startsWith(m.tripPrefix) ? v.trip.tripId.slice(m.tripPrefix.length) : v.trip.tripId;
  for (const p of t.patterns) {
    if (p.trips.some(x => x.id === tripId)) {
      const date = `${v.trip.startDate.slice(0, 4)}-${v.trip.startDate.slice(4, 6)}-${v.trip.startDate.slice(6, 8)}`;
      location.hash = `#t/${r.index}/${p.index}/${encodeURIComponent(tripId)}/${date}/${Math.max(0, (v.stopSequence ?? 1) - 1)}`;
      return;
    }
  }
}

// Journey planner state survives navigation to trip details and back. "when" is empty for "leave now".
const journeyState: { from?: Place; to?: Place; results?: Journey[]; when?: string; note?: string } = {};
const nowValue = () => { const n = brusselsNow(); return `${n.date}T${clock(n.minutes)}`; };

/** The position without asking: only when the browser already allows it (no prompt, no error message). */
async function quietPosition(): Promise<{ lat: number; lon: number } | undefined> {
  try {
    if ((await navigator.permissions?.query({ name: "geolocation" }))?.state !== "granted") return undefined;
    return await new Promise(resolve => navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }), () => resolve(undefined),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }));
  } catch { return undefined; }
}

/** Itinerary, as in Google Maps: start and destination stacked with a swap button, suggestions under the field
 * being typed in ("Votre position" first), "Partir maintenant" or a chosen time, and results as soon as both ends
 * are known: no "Rechercher" button. */
async function journeyView(fromPlace?: number, toPlace?: number) {
  selectedTrip = undefined;
  appMap.route([]);
  const s = await stops();
  const given = (n?: number) => n !== undefined && !Number.isNaN(n);
  // Ends given in the address (search box, "Itinéraire vers ici"): results of an earlier search no longer apply.
  if (given(fromPlace) || given(toPlace)) journeyState.results = undefined;
  if (given(fromPlace)) journeyState.from = await placeFromPlace(fromPlace!);
  if (given(toPlace)) journeyState.to = await placeFromPlace(toPlace!);
  view.innerHTML = `
    ${head("Itinéraire")}
    <div class="pad">
      <div class="route-form">
        <div class="rf-icons" aria-hidden="true"><span class="rf-start"></span><span class="rf-dots"></span><span class="rf-end">${icon("pin")}</span></div>
        <div class="rf-fields">
          <input id="from" type="search" placeholder="Choisir le point de départ" aria-label="Départ" autocomplete="off" enterkeyhint="next" value="${esc(journeyState.from?.label ?? "")}">
          <input id="to" type="search" placeholder="Choisir la destination" aria-label="Arrivée" autocomplete="off" enterkeyhint="search" value="${esc(journeyState.to?.label ?? "")}">
        </div>
        <button id="swap" class="icon-btn" title="Inverser départ et arrivée" aria-label="Inverser départ et arrivée">${icon("swap")}</button>
      </div>
      <div class="rf-when">
        <select id="when-mode" aria-label="Heure de départ">
          <option value="now">Partir maintenant</option>
          <option value="at"${journeyState.when ? " selected" : ""}>Partir à…</option>
        </select>
        <input id="when" type="datetime-local" aria-label="Date et heure de départ" value="${esc(journeyState.when || nowValue())}"${journeyState.when ? "" : " hidden"}>
      </div>
      <div id="suggest" class="card" role="listbox" aria-label="Suggestions" hidden></div>
    </div>
    <div class="pad" id="journeys-box"><p id="journeys-note" class="muted small" hidden></p><div id="journeys" class="card"></div>
      <p class="muted small">Alpha : trajets directs ou avec une correspondance, horaires théoriques.</p></div>`;
  const from = $<HTMLInputElement>("#from"), to = $<HTMLInputElement>("#to");
  const suggest = $("#suggest"), mode = $<HTMLSelectElement>("#when-mode"), when = $<HTMLInputElement>("#when");
  const inputs = { from, to };
  let active: "from" | "to" = "from";

  const showSuggestions = () => {
    const query = inputs[active].value.trim();
    const favs = favourites().map(f => placeOfStopId(s, f.stopId)).filter(p => p >= 0);
    const places = query ? searchPlaces(s, query, 7) : favs.slice(0, 5);
    const here = !query && navigator.geolocation
      ? `<button class="row" data-here><span class="pin">${icon("locate")}</span><span class="grow">Votre position</span></button>` : "";
    suggest.innerHTML = here + places.map(p => `<button class="row" data-p="${p}"><span class="pin">${icon(favs.includes(p) && !query ? "star" : "pin")}</span><span class="grow">${esc(s.placeName[p])}</span></button>`).join("")
      + (query && !places.length ? `<p class="empty">Aucun arrêt ne correspond.</p>` : "");
    suggest.hidden = !suggest.innerHTML;
  };
  const choose = (key: "from" | "to", place: Place) => {
    journeyState[key] = place;
    inputs[key].value = place.label;
    suggest.hidden = true;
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
    input.addEventListener("input", () => { journeyState[key] = undefined; showSuggestions(); });
    input.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); suggest.querySelector<HTMLButtonElement>(".row")?.click(); }
      if (e.key === "Escape") { suggest.hidden = true; input.blur(); }
    });
  }
  // The suggestion row is tapped before the field loses focus: no blur handler needed to keep it alive.
  suggest.addEventListener("click", async e => {
    const row = (e.target as HTMLElement).closest<HTMLElement>("[data-p], [data-here]");
    if (!row) return;
    const key = active;
    if (row.dataset.p) return choose(key, await placeFromPlace(Number(row.dataset.p)));
    locate(async (lat, lon) => choose(key, await placeFromPoint("Votre position", lat, lon)));
  });
  // A tap anywhere else closes the suggestions.
  const outside = (e: PointerEvent) => {
    if (!suggest.isConnected) return document.removeEventListener("pointerdown", outside);
    if (!(e.target as Element).closest?.(".route-form, #suggest")) suggest.hidden = true;
  };
  document.addEventListener("pointerdown", outside);
  $("#swap").addEventListener("click", () => {
    [journeyState.from, journeyState.to] = [journeyState.to, journeyState.from];
    [from.value, to.value] = [to.value, from.value];
    suggest.hidden = true;
    search();
  });
  mode.addEventListener("change", () => {
    when.hidden = mode.value === "now";
    journeyState.when = mode.value === "now" ? "" : when.value || nowValue();
    if (mode.value === "at") when.focus();
    search();
  });
  when.addEventListener("change", () => { if (when.value) { journeyState.when = when.value; search(); } });

  let generation = 0;
  async function search() {
    const box = $("#journeys");
    if (!journeyState.from?.stops.length || !journeyState.to?.stops.length) { box.innerHTML = ""; return; }
    const mine = ++generation;
    box.innerHTML = `<p class="empty">Calcul de l’itinéraire…</p>`;
    const start = journeyState.when || nowValue();
    const [date, time] = start.split("T");
    const [h, mi] = time.split(":").map(Number);
    let results = await plan(journeyState.from, journeyState.to, date, h * 60 + mi);
    let note: string | undefined, shownDate = date;
    // Late in the evening there is often nothing left: show the first buses of the next morning instead of nothing.
    if (!results.length) {
      const next = addDays(date, 1);
      const morning = await plan(journeyState.from, journeyState.to, next, 4 * 60);
      if (morning.length) { results = morning; shownDate = next; note = "Plus de bus ce jour-là : voici les premiers départs du lendemain."; }
    }
    if (mine !== generation || !box.isConnected) return;
    journeyState.results = results;
    journeyState.note = note;
    renderJourneys(s, shownDate);
  }

  if (journeyState.results && journeyState.from && journeyState.to) renderJourneys(s, (journeyState.when || nowValue()).split("T")[0]);
  else if (journeyState.from && journeyState.to) search();
  // Start where something is missing: the departure, or the destination when the start is already chosen.
  const missing = !journeyState.from ? from : !journeyState.to ? to : undefined;
  if (missing && wide()) missing.focus();
  // As Google Maps does, start from the current position when the browser already shares it.
  if (!journeyState.from && !from.value) {
    const here = await quietPosition();
    if (here && !journeyState.from && !from.value && from.isConnected) {
      journeyState.from = await placeFromPoint("Votre position", here.lat, here.lon);
      from.value = journeyState.from.label;
      if (document.activeElement === from) to.focus();
      search();
    }
  }
}

function renderJourneys(s: Stops, date: string) {
  const list = journeyState.results ?? [];
  const note = $("#journeys-note");
  note.hidden = !journeyState.note;
  note.textContent = journeyState.note ?? "";
  $("#journeys").innerHTML = list.length ? list.map((j, n) => `
    <details class="journey" data-n="${n}">
      <summary>
        <span class="grow"><b>${clock(j.depart)} → ${clock(j.arrive)}</b><small>${j.arrive - j.depart} min · ${j.legs.length === 1 ? "direct" : "1 correspondance"}</small></span>
        <span class="legs">${j.legs.map(l => badge(l.route, "mini")).join("")}</span>
      </summary>
      <ol class="timeline">
        ${j.walkStart ? `<li class="walk"><span class="at"></span><span class="name">${j.walkStart} min à pied</span></li>` : ""}
        ${j.legs.map((l, i) => `
          <li class="leg"><span class="at"></span><a class="name" href="#t/${l.route.index}/${l.pattern.index}/${encodeURIComponent(l.trip.id)}/${l.date}/${l.from}">${badge(l.route, "mini")} ${esc(l.pattern.headsign)}</a>${icon("chevron")}</li>
          <li class="here"><span class="at">${clock(l.depart)}</span><span class="name">${esc(s.name[l.pattern.stops[l.from]])}</span></li>
          <li class="here"><span class="at">${clock(l.arrive)}</span><span class="name">${esc(s.name[l.pattern.stops[l.to]])}</span></li>
          ${i === 0 && j.legs.length > 1 ? `<li class="walk"><span class="at"></span><span class="name">Correspondance, ${j.legs[1].depart - l.arrive} min${j.transferWalk > 2 ? ` dont ${j.transferWalk} min à pied` : ""}</span></li>` : ""}`).join("")}
        ${j.walkEnd ? `<li class="walk"><span class="at"></span><span class="name">${j.walkEnd} min à pied</span></li>` : ""}
      </ol>
    </details>`).join("") : `<p class="empty">Aucun trajet direct ou avec une correspondance trouvé ${esc(date)}.</p>`;
  $("#journeys").querySelectorAll<HTMLDetailsElement>("details").forEach(d => d.addEventListener("toggle", () => {
    if (!d.open) return;
    const j = list[Number(d.dataset.n)];
    const features: Feature[] = [];
    const coords: [number, number][] = [];
    for (const l of j.legs) {
      const line = [...l.pattern.stops.slice(l.from, l.to + 1)].map(i => [s.lon[i], s.lat[i]] as [number, number]);
      coords.push(...line);
      features.push({ type: "Feature", geometry: { type: "LineString", coordinates: line }, properties: {} });
      for (const end of [l.from, l.to]) {
        const stop = l.pattern.stops[end];
        features.push({ type: "Feature", geometry: { type: "Point", coordinates: [s.lon[stop], s.lat[stop]] }, properties: { stop, main: true } });
      }
    }
    appMap.route(features);
    appMap.fit(coords);
  }));
}

async function infoView() {
  selectedTrip = undefined;
  appMap.route([]);
  view.innerHTML = `${head("Infos trafic")}
    <div class="pad"><input id="filter" type="search" placeholder="Filtrer (ligne, commune…)" aria-label="Filtrer les infos trafic">
      <div id="alerts" class="card"><p class="empty">Chargement…</p></div></div>`;
  const alertsBox = $("#alerts");
  const [m, list] = await Promise.all([meta(), alerts()]);
  // The feed takes a while: if another tab was opened meanwhile, this view is gone and must not be drawn.
  if (!alertsBox.isConnected) return;
  const byId = new Map(m.routes.map(r => [r.id, r]));
  const render = () => {
    const q = $<HTMLInputElement>("#filter").value.toLowerCase();
    const shown = list.filter(a => !q || (a.header + " " + a.description).toLowerCase().includes(q) ||
      a.routes.some(id => byId.get(id)?.short.toLowerCase() === q));
    $("#alerts").innerHTML = shown.length ? shown.slice(0, 100).map(a => {
      const lines = [...new Map(a.routes.map(id => byId.get(id)).filter((r): r is Route => !!r).map(r => [r.short, r])).values()];
      return `<details class="alert"><summary>${esc(a.header || "Information")}<div>${lines.slice(0, 12).map(r => badge(r, "mini")).join("")}${lines.length > 12 ? ` +${lines.length - 12}` : ""}</div></summary>
        <p>${esc(a.description).replace(/\n/g, "<br>")}</p>${webLink(a.url) ? `<p><a href="${esc(webLink(a.url))}" target="_blank" rel="noopener noreferrer">Détails sur letec.be</a></p>` : ""}</details>`;
    }).join("") : `<p class="empty">${esc(status("alert") ?? "Aucune perturbation en cours.")}</p>`;
  };
  $("#filter").addEventListener("input", render);
  render();
}

/** What "alpha" means here, opened from the tag next to the logo. */
function alphaView() {
  selectedTrip = undefined;
  appMap.route([]);
  view.innerHTML = `${head("Version alpha")}
    <div class="pad">
      <p>Ce site est une première version de LETEC+ pour le web, encore en test. Des erreurs ou des manques sont possibles.</p>
      <h3>Ce qui marche</h3>
      <p class="small">Recherche d’arrêts et de lignes, prochains départs avec retards en direct, véhicules sur la carte, fiches horaires, infos trafic, favoris et horaires hors ligne.</p>
      <h3>Limites connues</h3>
      <p class="small">Itinéraires directs ou avec une seule correspondance, calculés sur les horaires théoriques. Le métro de Charleroi n’envoie pas sa position : ses rames sont placées d’après l’horaire.</p>
      <p class="small muted">Projet indépendant, non affilié au TEC.</p>
    </div>`;
}

// Installing the site (PWA) is offered in the settings only, after the Android app: the browser's own banner is
// kept away and its prompt saved for the "Installer ce site" button.
let installPrompt: (Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }) | undefined;
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installPrompt = e as typeof installPrompt; });
window.addEventListener("appinstalled", () => {
  installPrompt = undefined;
  // Installing the site is when the whole timetable is downloaded, without waiting for the first launch.
  syncOffline();
  if (location.hash === "#o") optionsView();
});
const installed = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

// ---------- whole timetable offline: only for the installed site (PWA), downloaded by itself ----------
// On the website, only the stops and lines looked at are kept. Once the site is installed, every line is downloaded
// in the background (at install, then at each new TEC timetable), and the service worker stores it gzipped: about
// 2.2 MB for the whole network.
/** A remembered value, or null when storage is blocked, empty or unreadable. */
function stored<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") as T | null; } catch { return null; }
}
const OFFLINE_KEY = "letec.offline";
const DATA_CACHE = "letec-data-v2"; // same name as in sw.js
const offline = { running: false, done: 0, total: 0, failed: false, reason: "" };

async function syncOffline(manual = false) {
  if (offline.running) return;
  offline.running = true; offline.failed = false; offline.reason = ""; offline.done = 0; offline.total = 0;
  drawOffline();
  try {
    if (!("serviceWorker" in navigator) || !import.meta.env.PROD) throw new Error("ce navigateur ne peut pas garder le site hors ligne");
    if (!manual && (navigator as { connection?: { saveData?: boolean } }).connection?.saveData) { offline.running = false; return; }
    const { v } = await version();
    // Already there (perhaps downloaded by another window of the site): nothing to fetch.
    if (stored<string>(OFFLINE_KEY) === v) return;
    // The files must go through the service worker to be stored: wait until it controls this page.
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve, reject) => {
        navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true });
        setTimeout(() => reject(new Error("le service worker ne répond pas, rechargez la page")), 15000);
      });
    }
    await downloadAll((done, total) => { offline.done = done; offline.total = total; drawOffline(); });
    try { localStorage.setItem(OFFLINE_KEY, JSON.stringify(v)); } catch { /* private mode */ }
  } catch (error) {
    offline.failed = true;
    offline.reason = error instanceof Error ? error.message : String(error);
    console.error("Téléchargement des horaires", error);
  } finally {
    offline.running = false;
    drawOffline();
  }
}
// Another window of the site (the browser tab that installed it, say) may finish the download: show it here too.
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
  const box = document.getElementById("offline");
  if (!box) return;
  if (!installed()) {
    box.innerHTML = `<p class="small">Les arrêts et lignes consultés restent disponibles sans réseau. Installez le site pour avoir tous les horaires hors ligne : ils se téléchargent alors tout seuls (environ 2 Mo).</p>`;
    return;
  }
  const v = await version().then(x => x.v, () => "");
  if (!box.isConnected) return;
  if (offline.running) {
    const share = offline.total ? offline.done / offline.total : 0;
    box.innerHTML = `<p class="small">Téléchargement de tous les horaires… ${Math.round(share * 100)} %</p><progress max="1" value="${share}"></progress>`;
  } else if (v && stored<string>(OFFLINE_KEY) === v) {
    const bytes = await timetableBytes();
    if (!box.isConnected) return;
    box.innerHTML = `<p class="small">${icon("star")} Tous les horaires sont disponibles hors ligne${bytes ? ` (${megabytes(bytes)} sur cet appareil)` : ""}. Ils se mettent à jour tout seuls.</p>`;
  } else if (offline.failed) {
    box.innerHTML = `<p class="small">Le téléchargement des horaires n’a pas abouti${offline.reason ? ` (${esc(offline.reason)})` : ""}.</p><button id="dl" class="wide">${icon("download")} Réessayer</button>`;
    $("#dl").addEventListener("click", () => syncOffline(true));
  } else {
    box.innerHTML = `<p class="small">Tous les horaires seront téléchargés automatiquement (environ 2 Mo).</p><button id="dl" class="wide">${icon("download")} Télécharger maintenant</button>`;
    $("#dl").addEventListener("click", () => syncOffline(true));
  }
}

/** How to install the site when the browser gives no button for it (iPhone, Firefox…), in plain words. */
function installSteps() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) {
    return "Sur iPhone ou iPad, dans Safari : touchez le bouton Partager (le carré avec une flèche vers le haut), puis « Sur l’écran d’accueil ».";
  }
  if (/Android/.test(ua)) return "Sur Android : ouvrez le menu du navigateur (les trois points ⋮), puis « Installer l’application » ou « Ajouter à l’écran d’accueil ».";
  if (/Firefox/.test(ua)) return "Firefox sur ordinateur ne sait pas installer les sites : ouvrez cette page dans Chrome ou Edge pour le faire.";
  return "Sur ordinateur, dans Chrome ou Edge : cliquez sur l’icône d’installation à droite de la barre d’adresse, ou dans le menu ⋮, « Installer LETEC+ ».";
}

/** Android app download page: the latest release, whatever its version. */
const APP_URL = "https://github.com/vidgame/letec-plus/releases/latest";
/** The author's GitHub profile, linked at the bottom of the settings. */
const GITHUB_URL = "https://github.com/vidgame";
const GITHUB_MARK = "M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.56-.29-5.25-1.28-5.25-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.69 5.39-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z";
const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0).replace(".", ",")} Mo`;

async function optionsView() {
  selectedTrip = undefined;
  const [m, v] = await Promise.all([meta(), version()]);
  view.innerHTML = `${head("Réglages")}
    <div class="pad">
      <div class="app-card">
        <span class="app-icon" aria-hidden="true">L+</span>
        <div class="grow"><b>Installez l’application LETEC+</b>
          <p>L’application Android est plus stable et plus complète que ce site : alertes avant le départ, suivi de votre trajet même écran éteint, et horaires mis à jour tout seuls et toujours disponibles hors ligne.</p>
          <a class="go-here" href="${APP_URL}" target="_blank" rel="noopener noreferrer">${icon("download")} Télécharger pour Android</a>
        </div>
      </div>
      <h3>Installer ce site</h3>
      <p class="small">Téléchargez le site sur votre appareil : une icône sur l’écran d’accueil, et il s’ouvre comme une app.</p>
      ${installed()
        ? `<p class="note">${icon("star")} Déjà installé sur cet appareil.</p>`
        : `<button id="install" class="wide">${icon("download")} Installer ce site</button>
           <p id="install-steps" class="note" hidden>${esc(installSteps())}</p>`}
      <details class="more"><summary>Plus d’infos</summary>
        <p>C’est ce qu’on appelle une « application web » (PWA) : le même site, sans passer par un magasin d’applications. Il s’ouvre en plein écran, marche hors ligne, se met à jour tout seul et se désinstalle comme une app.</p>
        <p><b>Pourquoi c’est sûr :</b> rien n’est installé dans le système. Le site reste dans le navigateur, isolé du reste de l’appareil : il n’a pas accès à vos fichiers, contacts ou photos, et doit vous demander la permission pour votre position. Il ne vient que de cette adresse, en connexion chiffrée (https), et ses mises à jour aussi. Vos favoris et horaires téléchargés restent sur votre appareil, rien n’est envoyé ailleurs.</p></details>
      <h3>Hors ligne</h3>
      <div id="offline"></div>
      <p class="note">Les horaires sont enregistrés dans ce navigateur, sur cet appareil uniquement : rien n’est envoyé ailleurs. Effacer les données de ce site les supprime.</p>
      <h3>À propos</h3>
      <p class="small">LETEC+ web, version alpha. Horaires du ${esc(m.published)} (jeu ${esc(v.v)}), ${m.routes.length} lignes.<br>
      Source : LETEC – Open Data, CC BY 4.0. Carte © OpenStreetMap, OpenFreeMap.<br>
      Projet indépendant, non affilié au TEC.</p>
      <a class="github" href="${GITHUB_URL}" target="_blank" rel="noopener noreferrer">
        <svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${GITHUB_MARK}"/></svg>
        <span class="grow"><b>Voir sur GitHub</b><small>github.com/vidgame</small></span>
        <svg class="i arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9"/></svg>
      </a>
    </div>`;
  drawOffline();
  // The browser's own installer when it offers one; otherwise (iPhone, Firefox…) the steps to follow.
  document.getElementById("install")?.addEventListener("click", async () => {
    if (!installPrompt) { $("#install-steps").hidden = false; return; }
    await installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    if (outcome === "accepted") installPrompt = undefined;
    optionsView();
  });
}

/** Main pattern of each direction of a line: the one with the most trips for each (direction, headsign). */
function directions(patterns: Pattern[]): Pattern[] {
  const best = new Map<string, Pattern>();
  for (const p of patterns) {
    const key = `${p.direction}|${p.headsign}`;
    const other = best.get(key);
    if (!other || p.trips.length > other.trips.length || (p.trips.length === other.trips.length && p.stops.length > other.stops.length)) best.set(key, p);
  }
  return [...best.values()].sort((a, b) => a.direction - b.direction || b.trips.length - a.trips.length);
}

async function lineView(routeIndex: number) {
  selectedTrip = undefined;
  const [m, s, timetable] = await Promise.all([meta(), stops(), route(routeIndex)]);
  const r = m.routes[routeIndex];
  if (!r) return home();
  selectedRoute = r.id;
  const today = brusselsNow().date;
  const list = directions(timetable.patterns);
  view.innerHTML = `${head(`${badge(r, "blue")} Ligne ${esc(r.short)}`)}
    <div class="pad"><p class="muted">${esc(r.long)}</p>
      <h3>Directions</h3>
      <div class="card">${list.map(p => {
        const count = p.trips.filter(t => runs(m, t.service, today)).length;
        return `<a class="row" href="#l/${r.index}/${p.index}"><span class="grow">Vers ${esc(p.headsign || s.name[p.stops[p.stops.length - 1]])}
          <small>${p.stops.length} arrêts · ${count ? `${count} départ${count > 1 ? "s" : ""} aujourd’hui` : "pas de service aujourd’hui"}</small></span>${icon("chevron")}</a>`;
      }).join("") || `<p class="empty">Aucune course dans les horaires actuels.</p>`}</div>
    </div>`;
  const all = list.flatMap(p => [...p.stops].map(i => [s.lon[i], s.lat[i]] as [number, number]));
  appMap.route(list.map(p => ({ type: "Feature", geometry: { type: "LineString", coordinates: [...p.stops].map(i => [s.lon[i], s.lat[i]]) }, properties: {} }) as Feature));
  appMap.fit(all);
}

/** Timetable of one direction for one day: departures from the first stop, then the stops of the chosen trip. */
async function linePatternView(routeIndex: number, patternIndex: number, date?: string, tripId?: string) {
  const [m, s, timetable] = await Promise.all([meta(), stops(), route(routeIndex)]);
  const r = m.routes[routeIndex];
  const pattern = timetable.patterns[patternIndex];
  if (!r || !pattern) return home();
  selectedRoute = r.id;
  const now = brusselsNow();
  const day = date || now.date;
  const trips = pattern.trips.filter(t => runs(m, t.service, day)).sort((a, b) => a.times[0] - b.times[0]);
  const upcoming = day === now.date ? trips.find(t => t.times[t.times.length - 1] >= now.minutes) : trips[0];
  const trip = trips.find(t => t.id === tripId) ?? upcoming ?? trips[trips.length - 1];
  selectedTrip = trip ? fullTripId(m, trip) : undefined;
  const opposite = directions(timetable.patterns).find(p => p.direction !== pattern.direction);
  const base = `#l/${r.index}/${pattern.index}`;
  const label = new Intl.DateTimeFormat("fr-BE", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
  view.innerHTML = `
    <div class="head"><a href="#l/${r.index}" class="square" aria-label="Retour">${icon("back")}</a>${badge(r, "blue")}<h2>Fiche horaire</h2></div>
    <div class="pad">
      <div class="towards"><span class="grow">Vers ${esc(pattern.headsign || s.name[pattern.stops[pattern.stops.length - 1]])}</span>
        ${opposite ? `<a class="square" href="#l/${r.index}/${opposite.index}/${day}" aria-label="Autre sens" title="Autre sens">${icon("swap")}</a>` : ""}</div>
      <div class="section"><h3>Départs</h3>
        <a class="square" href="${base}/${addDays(day, -1)}" aria-label="Jour précédent">${icon("back")}</a>
        <b class="day">${esc(label)}</b>
        <a class="square" href="${base}/${addDays(day, 1)}" aria-label="Jour suivant">${icon("next")}</a></div>
      <div id="chips" class="chips">${trips.map(t => `<a href="${base}/${day}/${encodeURIComponent(t.id)}" class="chip${t === trip ? " on" : ""}${day === now.date && t.times[0] < now.minutes ? " past" : ""}">${clock(t.times[0])}</a>`).join("")
        || `<p class="muted">Pas de service ce jour-là.</p>`}</div>
      ${trip ? `<p class="muted small">Départ de ${esc(s.name[pattern.stops[0]])} à ${clock(trip.times[0])}</p>` : ""}
    </div>
    <ol class="timeline">${trip ? [...pattern.stops].map((stop, i) => `
      <li class="${i === 0 ? "here" : ""}"><span class="at">${clock(trip.times[i])}</span><a href="#p/${s.place[stop]}" class="name">${esc(s.name[stop])}</a>${icon("chevron")}</li>`).join("") : ""}</ol>`;
  $("#chips .on")?.scrollIntoView({ block: "nearest", inline: "center" });
  const coords = [...pattern.stops].map(i => [s.lon[i], s.lat[i]] as [number, number]);
  appMap.route([
    { type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: {} },
    ...[...pattern.stops].map((stop, i) => ({ type: "Feature", geometry: { type: "Point", coordinates: coords[i] }, properties: { stop, main: i === 0 } }) as Feature),
  ]);
  appMap.fit(coords);
}

async function favouritesView() {
  selectedTrip = undefined;
  appMap.route([]);
  const s = await stops();
  const favs = favourites().map(f => placeOfStopId(s, f.stopId)).filter(place => place >= 0);
  view.innerHTML = `${head("Favoris")}
    <div class="pad">${favs.length
      ? `<div class="card">${favs.map(place => placeRow(s, place, "")).join("")}</div>`
      : `<p class="muted">Aucun favori pour l’instant. Ouvrez un arrêt et touchez l’étoile pour le retrouver ici.</p>`}</div>`;
}

// ---------- layout: floating search, side panel (computer) or sliding sheet (phone) ----------
const wide = () => window.innerWidth >= 800;
type Sheet = "peek" | "half" | "full";
const sheetHeights = (): Record<Sheet, number> => ({
  peek: Math.round(window.innerHeight * 0.3),
  half: Math.round(window.innerHeight * 0.55),
  full: window.innerHeight - Math.round($("#search").getBoundingClientRect().bottom) - 8,
});
function setSheet(state: Sheet) {
  document.body.dataset.sheet = state;
  $("#panel").style.removeProperty("height");
}

/** Home is the bare map, on every screen; any other view opens the panel. */
function layout(kind: string) {
  const isHome = kind === "";
  document.body.classList.toggle("home", isHome);
  document.body.classList.remove("panel-hidden");
  setSheet(isHome ? "peek" : kind === "n" ? "half" : document.body.dataset.sheet === "full" ? "full" : "half");
  document.querySelectorAll<HTMLAnchorElement>("#chips a").forEach(a => a.classList.toggle("active", a.getAttribute("href") === `#${kind}`));
  $("#settings").classList.toggle("active", kind === "o");
  $("#settings").title = $("#settings").ariaLabel = kind === "o" ? "Fermer les réglages" : "Réglages";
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

/** "A vers B", "de A à B", "A > B", "A → B": an itinerary typed in the search box. "vers B" alone: to B. */
const JOURNEY_QUERY = /^\s*(?:de(?:puis)?\s+)?(.+?)(?:\s+(?:vers|à|a|jusqu'?à)\s+|\s*(?:->|→|>)\s*)(.+?)\s*$/i;
const TO_QUERY = /^\s*(?:vers|aller à|aller a|jusqu'?à)\s+(.+?)\s*$/i;

/** Place rows of the search box, each with a shortcut to an itinerary towards that stop, as in Google Maps. */
const searchPlaceRow = (s: Stops, place: number, kind = "pin") => `
  <div class="row-wrap">
    <a class="row" href="#p/${place}"><span class="pin">${icon(kind as keyof typeof ICONS)}</span>
      <span class="grow">${esc(s.placeName[place])}<small>${s.placeStops[place].length} point${s.placeStops[place].length > 1 ? "s" : ""} d’arrêt</small></span></a>
    <a class="go" href="#j//${place}" aria-label="Itinéraire vers ${esc(s.placeName[place])}" title="Itinéraire vers ici">${icon("directions")}</a>
  </div>`;

function setupSearch() {
  const q = $<HTMLInputElement>("#q"), results = $("#results"), clear = $("#q-clear");
  // On narrow phones (under 360 px) the logo and the "Alpha" tag leave little room: a shorter hint that fits.
  q.placeholder = window.innerWidth >= 360 ? "Arrêt, ligne ou itinéraire" : "Arrêt, ligne, trajet";
  const close = () => { results.hidden = true; results.innerHTML = ""; };
  const label = (text: string) => `<p class="results-label">${esc(text)}</p>`;

  /** Empty box: shortcuts, recent searches and favourites, as Google Maps does when the box is touched. */
  const options = (m: Meta, s: Stops) => {
    const recent = recents().map(r => {
      if (r.kind === "l") { const route = m.routes.find(x => x.id === r.id); return route ? lineRow(route) : ""; }
      const place = placeOfStopId(s, r.id);
      return place >= 0 ? searchPlaceRow(s, place, "clock") : "";
    }).filter(Boolean);
    const favs = favourites().map(f => placeOfStopId(s, f.stopId)).filter(p => p >= 0).slice(0, 4);
    return `
      <div class="shortcuts">
        <a class="shortcut" href="#j">${icon("directions")}<span>Itinéraire</span></a>
        <a class="shortcut" href="#n">${icon("pin")}<span>À proximité</span></a>
        <a class="shortcut" href="#f">${icon("star")}<span>Favoris</span></a>
        <a class="shortcut" href="#i">${icon("alert")}<span>Infos trafic</span></a>
      </div>
      ${recent.length ? label("Récents") + recent.join("") : ""}
      ${favs.length ? label("Favoris") + favs.map(p => searchPlaceRow(s, p, "star")).join("") : ""}
      ${!recent.length && !favs.length ? `<p class="empty small">Tapez un arrêt, une ligne ou un trajet, par exemple « Gosselies vers Fleurus ».</p>` : ""}`;
  };

  /** Itinerary rows for a typed "A vers B" or "vers B". */
  const journeyRows = (s: Stops, query: string) => {
    const both = JOURNEY_QUERY.exec(query), only = TO_QUERY.exec(query);
    if (only) {
      const to = searchPlaces(s, only[1], 1)[0];
      if (to !== undefined) return journeyRow(`#j//${to}`, `Vers ${s.placeName[to]}`);
    }
    if (both && both[1].trim().length >= 3 && both[2].trim().length >= 3) {
      const from = searchPlaces(s, both[1], 1)[0], to = searchPlaces(s, both[2], 1)[0];
      if (from !== undefined && to !== undefined && from !== to) return journeyRow(`#j/${from}/${to}`, `${s.placeName[from]} → ${s.placeName[to]}`);
    }
    return "";
  };
  const journeyRow = (href: string, text: string) =>
    `<a class="row journey-row" href="${href}"><span class="pin">${icon("directions")}</span><span class="grow">Itinéraire<small>${esc(text)}</small></span>${icon("chevron")}</a>`;

  const update = async () => {
    clear.hidden = !q.value && (document.body.classList.contains("home") || !wide());
    const [m, s] = await Promise.all([meta(), stops()]);
    if (document.activeElement !== q && !q.value.trim()) return close();
    if (!q.value.trim()) {
      results.innerHTML = options(m, s);
    } else {
      const journey = journeyRows(s, q.value);
      // Stops are still listed after an itinerary: a stop name can contain "à" too.
      const lines = searchLines(m, q.value, 4);
      const places = searchPlaces(s, q.value, lines.length ? 8 : 10);
      results.innerHTML = journey + lines.map(lineRow).join("") + places.map(p => searchPlaceRow(s, p)).join("")
        || `<p class="empty">Aucun arrêt ni ligne ne correspond. Pour un trajet : « départ vers arrivée ».</p>`;
    }
    results.hidden = false;
  };
  q.addEventListener("input", () => { update().catch(console.error); });
  q.addEventListener("focus", () => { update().catch(console.error); });
  q.addEventListener("keydown", e => {
    if (e.key === "Escape") { close(); q.blur(); }
    if (e.key === "Enter") results.querySelector<HTMLAnchorElement>("a.row, a.shortcut")?.click();
  });
  // A result opens its view: the search is done. Stops and lines opened from here become "Récents".
  results.addEventListener("click", async e => {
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
    else location.hash = "#";
  });
  // "/" jumps to the search box from anywhere, as on many map sites.
  document.addEventListener("keydown", e => {
    if (e.key === "/" && !(e.target as Element).closest?.("input, textarea")) { e.preventDefault(); q.focus(); }
  });
}

function setupPanel() {
  const panel = $("#panel"), handle = $("#handle"), toggle = $("#panel-toggle");
  toggle.addEventListener("click", () => {
    const hidden = document.body.classList.toggle("panel-hidden");
    toggle.title = toggle.ariaLabel = hidden ? "Afficher le panneau" : "Masquer le panneau";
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
}

// ---------- router ----------
let routeGeneration = 0;
async function route_() {
  const generation = ++routeGeneration;
  clearInterval(pollTimer);
  selectedRoute = undefined;
  const [kind, ...args] = location.hash.slice(1).split("/");
  layout(kind);
  try {
    if (kind === "p") await placeView(Number(args[0]));
    else if (kind === "t") await tripView(Number(args[0]), Number(args[1]), decodeURIComponent(args[2]), args[3], Number(args[4]));
    else if (kind === "j") await journeyView(args[0] ? Number(args[0]) : undefined, args[1] ? Number(args[1]) : undefined);
    else if (kind === "i") await infoView();
    else if (kind === "o") await optionsView();
    else if (kind === "a") alphaView();
    else if (kind === "f") await favouritesView();
    else if (kind === "l" && args[1]) await linePatternView(Number(args[0]), Number(args[1]), args[2], args[3] ? decodeURIComponent(args[3]) : undefined);
    else if (kind === "l") await lineView(Number(args[0]));
    else if (kind === "n") await home();
    else await home();
    // Selection may have changed (trip opened or left): restyle the vehicles now rather than at the next poll.
    if (appMap) refreshVehicles().catch(() => {});
  } catch (error) {
    console.error(error);
    // A view left before it finished loading must not replace the one shown now with its error.
    if (generation !== routeGeneration) return;
    view.innerHTML = `<p class="empty">Impossible de charger les horaires${navigator.onLine ? "" : " hors ligne : ouvrez cette page une fois connecté"}.</p>`;
  }
  view.scrollTop = 0;
}

async function start() {
  // Timetables first: they download while the much larger map library is still on its way.
  meta().catch(() => {});
  stops().catch(() => {});
  // The browser reopens the page where it was left: "À proximité" would cover half the map at every start. A page
  // opened on it starts on the bare map instead (links to a stop, a line or a trip still open them).
  if (location.hash === "#n") history.replaceState(null, "", location.pathname + location.search);
  layout(location.hash.slice(1).split("/")[0]);
  setupSearch();
  setupPanel();
  // The gear opens the settings, and closes them when they are open (back to where the user was).
  $("#settings").addEventListener("click", e => {
    if (location.hash !== "#o") return;
    e.preventDefault();
    if (history.length > 1) history.back(); else location.hash = "#";
  });
  const { createMap } = await import("./map.ts");
  appMap = createMap($("#map"), {
    stop: async stop => { const s = await stops(); location.hash = `#p/${s.place[stop]}`; },
    vehicle: id => { if (id.startsWith("#t/")) location.hash = id; else vehicleView(id); },
  }, $<HTMLButtonElement>("#vehicles-chip"));
  window.addEventListener("hashchange", route_);
  loading();
  await route_();
  const s = await stops();
  appMap.showStops(s, new Set((await meta()).routes.filter(r => r.type === 1).map(r => r.index)));
  refreshVehicles();
  // Every 10 s: estimated metros move smoothly; live positions are only fetched again once they are 20 s old.
  setInterval(() => { if (!document.hidden) refreshVehicles().catch(() => {}); }, 10_000);
  // Map buttons on phones ride just above the sheet, whatever its height (none on the bare map).
  const panel = $("#panel");
  new ResizeObserver(() => document.documentElement.style.setProperty("--sheet-height", `${panel.getBoundingClientRect().height}px`)).observe(panel);
  if ("serviceWorker" in navigator && import.meta.env.PROD) navigator.serviceWorker.register("sw.js");
  // The installed site keeps the whole timetable offline, downloaded by itself in the background.
  if (installed()) syncOffline();
}

start().catch(error => {
  console.error(error);
  // The map library did not arrive (offline before the first visit, or a just-replaced build): say so plainly.
  view.innerHTML = `<p class="empty">Impossible de charger la carte. Vérifiez la connexion puis rechargez la page.</p>`;
});
