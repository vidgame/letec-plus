import "./styles.css";
import {
  departures, downloadAll, meta, nearby, route, searchPlaces, stops, version,
  type Departure, type Meta, type Pattern, type Route, type Stops, type Trip,
} from "./data.ts";
import { createMap, type AppMap, type Feature } from "./map.ts";
import { placeFromPlace, placeFromPoint, plan, type Journey, type Place } from "./planner.ts";
import { alerts, liveTimes, status, tripUpdates, updateKey, vehicles, type Live } from "./realtime.ts";
import { brusselsNow, clock, epochOf } from "./time.ts";

// ---------- helpers ----------
const $ = <T extends HTMLElement>(selector: string, root: ParentNode = document) => root.querySelector<T>(selector)!;
const esc = (value: unknown) => String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const view = $("#view");
// TEC gives almost every line the same yellow: like the Android app, badges are navy (blue for the line being looked at).
const badge = (r: Route, kind = "") => `<span class="badge ${kind}">${esc(r.short || "?")}</span>`;
const ICONS: Record<string, string> = {
  back: '<path d="M19 12H5M11 18l-6-6 6-6"/>',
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
const favourites = (): Favourite[] => JSON.parse(localStorage.getItem("letec.favs") ?? "[]");
const saveFavourites = (list: Favourite[]) => localStorage.setItem("letec.favs", JSON.stringify(list));
function placeOfStopId(s: Stops, stopId: string) {
  const i = s.id.indexOf(stopId);
  return i < 0 ? -1 : s.place[i];
}

// ---------- map ----------
let appMap: AppMap;
let selectedTrip: string | undefined;
let pollTimer: number | undefined;
const poll = (fn: () => void, every = 30_000) => {
  clearInterval(pollTimer);
  pollTimer = window.setInterval(() => { if (!document.hidden) fn(); }, every);
};

async function refreshVehicles() {
  const [m, list] = await Promise.all([meta(), vehicles()]);
  const byId = new Map(m.routes.map(r => [r.id, r]));
  appMap.vehicles(list.map(v => {
    const r = byId.get(v.trip.routeId);
    return {
      type: "Feature", geometry: { type: "Point", coordinates: [v.lon, v.lat] },
      properties: { id: v.id, line: r?.short ?? "", color: r?.color ?? "#555", text: r?.text ?? "#fff", selected: !!selectedTrip && v.trip.tripId === selectedTrip,
        faded: !!selectedTrip && v.trip.tripId !== selectedTrip },
    } satisfies Feature;
  }));
  $("#live").textContent = status("vehicle-position") ?? (list.length ? `${list.length} véhicules en direct` : "");
}

// ---------- views ----------
async function home() {
  selectedTrip = undefined;
  appMap.route([]);
  const s = await stops();
  view.innerHTML = `
    <div class="pad">
      <h3>Arrêts</h3>
      <input id="q" type="search" placeholder="Rechercher un arrêt" autocomplete="off" aria-label="Rechercher un arrêt">
      <div id="results" class="card"></div>
      <button id="near" class="wide">${icon("locate")} Arrêts autour de moi</button>
      <p id="near-note" class="muted small" hidden>Dans un rayon de 800 m autour de votre position.</p>
      <div id="nearby" class="card"></div>
      <p class="muted small">Touchez un arrêt sur la carte (zoom rapproché) ou cherchez-le par son nom.</p>
    </div>`;
  const q = $<HTMLInputElement>("#q");
  q.addEventListener("input", () => {
    $("#results").innerHTML = searchPlaces(s, q.value, 10).map(p => placeRow(s, p, "")).join("");
  });
  if (window.innerWidth >= 800) q.focus();
  $("#near").addEventListener("click", () => locate(async (lat, lon) => {
    const seen = new Set<number>();
    const places = nearby(s, lat, lon, 800).map(n => ({ ...n, place: s.place[n.stop] }))
      .filter(n => !seen.has(n.place) && seen.add(n.place)).slice(0, 8);
    $("#near-note").hidden = false;
    $("#nearby").innerHTML = places.length
      ? places.map(n => placeRow(s, n.place, `${Math.round(n.meters)} m`)).join("")
      : `<p class="empty">Aucun arrêt TEC à moins de 800 m.</p>`;
    appMap.map.flyTo({ center: [lon, lat], zoom: 16 });
  }));
}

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
        <a class="outline" href="#j/${place}/">${icon("up")} <span class="long">Itinéraire depuis ici</span><span class="short">Depuis ici</span></a>
        <a class="outline" href="#j//${place}">${icon("down")} <span class="long">Itinéraire vers ici</span><span class="short">Vers ici</span></a>
      </div>
      <hr>
      <div class="section"><h3>Prochains départs</h3><button id="reload" class="square" aria-label="Actualiser">${icon("refresh")}</button></div>
      <p class="muted small">Horaires prévus pour les 3 prochaines heures, en heure belge.</p>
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
  const render = async () => {
    const updates = await tripUpdates();
    const rows = list.map(d => {
      const live = updates ? liveTimes(updates.get(updateKey(fullTripId(m, d.trip), d.date)), [...d.pattern.stops].map(i => fullStopId(m, s, i)), d.trip.times, d.date)[d.position] : undefined;
      return { d, live };
    }).filter(({ d, live }) => minutesUntil(d.date, live ? live.minutes : d.minutes) >= -1);
    $("#deps").innerHTML = rows.length ? rows.slice(0, 40).map(({ d, live }) => `
      <a class="row dep" href="#t/${d.route.index}/${d.pattern.index}/${encodeURIComponent(d.trip.id)}/${d.date}/${d.position}">
        ${badge(d.route)}
        <span class="grow">${esc(d.pattern.headsign || s.name[d.pattern.stops[d.pattern.stops.length - 1]])}<small>${esc(stopLabel(s, d.stop))}</small></span>
        ${timeCell(d.date, d.minutes, live)}${icon("chevron")}
      </a>`).join("") + (updates ? "" : `<p class="empty small">${esc(status("trip-update") ?? "Temps réel indisponible")} : horaires théoriques.</p>`)
      : `<p class="empty">Aucun départ dans les 3 prochaines heures.</p>`;
  };
  const load = async () => {
    const now = brusselsNow();
    list = await departures(own, now.date, now.minutes - 2, now.minutes + 180, 80);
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
  selectedTrip = fullTripId(m, trip);
  const ids = [...pattern.stops].map(i => fullStopId(m, s, i));
  view.innerHTML = `
    <div class="head"><a href="#" class="square" aria-label="Retour" onclick="history.back();return false">${icon("back")}</a>
      ${badge(r, "blue")}<h2>Fiche horaire</h2></div>
    <div class="pad">
      <div class="towards"><span class="grow">Vers ${esc(pattern.headsign)}</span></div>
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
  const render = async () => {
    const updates = await tripUpdates();
    const live = liveTimes(updates?.get(updateKey(selectedTrip!, date)), ids, trip.times, date);
    $("#stops").innerHTML = [...pattern.stops].map((stop, i) => {
      const past = minutesUntil(date, live[i]?.minutes ?? trip.times[i]) < 0;
      return `<li class="${past ? "past" : ""} ${i === position ? "here" : ""}">
        ${atCell(trip.times[i], live[i])}<a href="#p/${s.place[stop]}" class="name">${esc(s.name[stop])}</a>${icon("chevron")}</li>`;
    }).join("");
    refreshVehicles();
  };
  await render();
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

// Journey planner state survives navigation to trip details and back.
const journeyState: { from?: Place; to?: Place; results?: Journey[]; when?: string } = {};

async function journeyView(fromPlace?: number, toPlace?: number) {
  selectedTrip = undefined;
  const s = await stops();
  if (fromPlace !== undefined && !Number.isNaN(fromPlace)) journeyState.from = await placeFromPlace(fromPlace);
  if (toPlace !== undefined && !Number.isNaN(toPlace)) journeyState.to = await placeFromPlace(toPlace);
  const now = brusselsNow();
  journeyState.when ??= `${now.date}T${clock(now.minutes)}`;
  view.innerHTML = `
    ${head("Itinéraire")}
    <div class="pad form">
      <label>Départ<div class="field"><input id="from" placeholder="Arrêt de départ" autocomplete="off" value="${esc(journeyState.from?.label ?? "")}"><button id="here" class="square" title="Ma position" aria-label="Ma position">${icon("locate")}</button></div></label>
      <div id="from-list" class="card"></div>
      <label>Arrivée<div class="field"><input id="to" placeholder="Arrêt d’arrivée" autocomplete="off" value="${esc(journeyState.to?.label ?? "")}"><button id="swap" class="square" title="Inverser" aria-label="Inverser départ et arrivée">${icon("swap")}</button></div></label>
      <div id="to-list" class="card"></div>
      <label>Partir après<input id="when" type="datetime-local" value="${esc(journeyState.when)}"></label>
      <button id="go" class="wide primary">Rechercher</button>
      <p class="muted small">Alpha : trajets directs ou avec une correspondance, horaires théoriques.</p>
    </div>
    <div class="pad"><div id="journeys" class="card"></div></div>`;
  const picker = (input: HTMLInputElement, list: HTMLElement, key: "from" | "to") => {
    input.addEventListener("input", () => {
      journeyState[key] = undefined;
      list.innerHTML = searchPlaces(s, input.value, 6).map(p => `<button class="row" data-p="${p}"><span class="pin">${icon("pin")}</span><span class="grow">${esc(s.placeName[p])}</span></button>`).join("");
    });
    list.addEventListener("click", async e => {
      const p = (e.target as HTMLElement).closest<HTMLElement>("[data-p]");
      if (!p) return;
      journeyState[key] = await placeFromPlace(Number(p.dataset.p));
      input.value = journeyState[key]!.label;
      list.innerHTML = "";
    });
  };
  picker($("#from"), $("#from-list"), "from");
  picker($("#to"), $("#to-list"), "to");
  $("#here").addEventListener("click", () => locate(async (lat, lon) => {
    journeyState.from = await placeFromPoint("Ma position", lat, lon);
    $<HTMLInputElement>("#from").value = "Ma position";
  }));
  $("#swap").addEventListener("click", () => {
    [journeyState.from, journeyState.to] = [journeyState.to, journeyState.from];
    $<HTMLInputElement>("#from").value = journeyState.from?.label ?? "";
    $<HTMLInputElement>("#to").value = journeyState.to?.label ?? "";
  });
  $("#go").addEventListener("click", async () => {
    journeyState.when = $<HTMLInputElement>("#when").value;
    if (!journeyState.from?.stops.length || !journeyState.to?.stops.length) {
      $("#journeys").innerHTML = `<p class="empty">Choisissez un départ et une arrivée dans les listes.</p>`;
      return;
    }
    $("#journeys").innerHTML = `<p class="empty">Calcul…</p>`;
    const [date, time] = journeyState.when.split("T");
    const [h, mi] = time.split(":").map(Number);
    journeyState.results = await plan(journeyState.from, journeyState.to, date, h * 60 + mi);
    renderJourneys(s);
  });
  if (journeyState.results) renderJourneys(s);
}

function renderJourneys(s: Stops) {
  const list = journeyState.results ?? [];
  const date = journeyState.when!.split("T")[0];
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
        <p>${esc(a.description).replace(/\n/g, "<br>")}</p>${a.url ? `<p><a href="${esc(a.url)}" target="_blank" rel="noopener">Détails sur letec.be</a></p>` : ""}</details>`;
    }).join("") : `<p class="empty">${esc(status("alert") ?? "Aucune perturbation en cours.")}</p>`;
  };
  $("#filter").addEventListener("input", render);
  render();
}

let installPrompt: (Event & { prompt(): Promise<void> }) | undefined;
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installPrompt = e as typeof installPrompt; });

async function optionsView() {
  selectedTrip = undefined;
  const [m, v] = await Promise.all([meta(), version()]);
  view.innerHTML = `${head("Réglages")}
    <div class="pad">
      <h3>Hors ligne</h3>
      <p class="small">Les arrêts et lignes consultés restent disponibles sans réseau. Téléchargez tout le réseau (environ 3 Mo) pour planifier n’importe quel trajet hors ligne.</p>
      <button id="dl" class="wide">${icon("download")} Télécharger tous les horaires</button>
      <progress id="pg" max="1" value="0" hidden></progress>
      ${installPrompt ? `<button id="install" class="wide primary">Installer l’application</button>` : ""}
      <h3>À propos</h3>
      <p class="small">LETEC+ web, version alpha. Horaires du ${esc(m.published)} (jeu ${esc(v.v)}), ${m.routes.length} lignes.<br>
      Source : LETEC – Open Data, CC BY 4.0. Carte © OpenStreetMap, OpenFreeMap.<br>
      Projet indépendant, non affilié au TEC.</p>
    </div>`;
  $("#dl").addEventListener("click", async () => {
    const pg = $<HTMLProgressElement>("#pg");
    pg.hidden = false;
    $<HTMLButtonElement>("#dl").disabled = true;
    try {
      await downloadAll((done, total) => { pg.value = done / total; });
      $("#dl").textContent = "Horaires disponibles hors ligne ✓";
    } catch {
      $("#dl").textContent = "Échec, réessayer";
      $<HTMLButtonElement>("#dl").disabled = false;
    }
  });
  document.getElementById("install")?.addEventListener("click", () => installPrompt?.prompt());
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

// ---------- router ----------
let routeGeneration = 0;
async function route_() {
  const generation = ++routeGeneration;
  clearInterval(pollTimer);
  const [kind, ...args] = location.hash.slice(1).split("/");
  document.querySelectorAll<HTMLAnchorElement>("nav a").forEach(a => a.classList.toggle("active", a.getAttribute("href") === `#${kind}` || (!kind && a.getAttribute("href") === "#")));
  try {
    if (kind === "p") await placeView(Number(args[0]));
    else if (kind === "t") await tripView(Number(args[0]), Number(args[1]), decodeURIComponent(args[2]), args[3], Number(args[4]));
    else if (kind === "j") await journeyView(args[0] ? Number(args[0]) : undefined, args[1] ? Number(args[1]) : undefined);
    else if (kind === "i") await infoView();
    else if (kind === "o") await optionsView();
    else if (kind === "f") await favouritesView();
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
  appMap = createMap($("#map"), {
    stop: async stop => { const s = await stops(); location.hash = `#p/${s.place[stop]}`; },
    vehicle: id => vehicleView(id),
  });
  window.addEventListener("hashchange", route_);
  loading();
  await route_();
  const s = await stops();
  appMap.showStops(s);
  refreshVehicles();
  setInterval(() => { if (!document.hidden) refreshVehicles(); }, 30_000);
  $("#sheet-toggle").addEventListener("click", () => document.body.classList.toggle("collapsed"));
  // On phones the top bar floats over the map: keep the map controls just below it.
  const top = $("#top");
  const topSize = new ResizeObserver(() => document.documentElement.style.setProperty("--top-height", `${top.offsetHeight + 10}px`));
  topSize.observe(top);
  if ("serviceWorker" in navigator && import.meta.env.PROD) navigator.serviceWorker.register("sw.js");
}

start();
