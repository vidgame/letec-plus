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
const badge = (r: Route) => `<span class="badge" style="background:${esc(r.color)};color:${esc(r.text)}">${esc(r.short || "?")}</span>`;
const stopLabel = (s: Stops, stop: number) => {
  const place = s.placeName[s.place[stop]], name = s.name[stop];
  const rest = name.startsWith(place) ? name.slice(place.length).replace(/^[\s,-]+/, "") : "";
  return rest || (name !== place ? name : "");
};
const fullStopId = (m: Meta, s: Stops, stop: number) => m.stopPrefix + s.id[stop];
const fullTripId = (m: Meta, trip: Trip) => m.tripPrefix + trip.id;
const minutesUntil = (date: string, minutes: number) => Math.round((epochOf(date, minutes) - Date.now()) / 60000);
const loading = (text = "Chargement…") => { view.innerHTML = `<p class="muted pad">${esc(text)}</p>`; };

function timeCell(date: string, scheduled: number, live: Live | undefined, showCountdown = true) {
  if (live?.cancelled) return `<span class="time"><s>${clock(scheduled)}</s><small class="late">Supprimé</small></span>`;
  if (live?.skipped) return `<span class="time"><s>${clock(scheduled)}</s><small class="late">Arrêt non desservi</small></span>`;
  const actual = live ? live.minutes : scheduled;
  const until = minutesUntil(date, actual);
  const delay = live ? Math.round(live.delay / 60) : 0;
  const liveTag = live ? `<small class="${delay > 1 ? "late" : delay < -1 ? "early" : "ontime"}">${delay > 0 ? `+${delay} min` : delay < 0 ? `${delay} min` : "à l’heure"}</small>` : "";
  const countdown = showCountdown && until >= 0 && until < 60 ? `<b class="${live ? "live" : ""}">${until <= 0 ? "maint." : `${until} min`}</b>` : "";
  const shown = live && Math.abs(delay) >= 1 ? `<s class="old">${clock(scheduled)}</s> ${clock(actual)}` : clock(actual);
  return `<span class="time">${countdown || shown}${countdown ? `<small>${shown}</small>` : ""}${liveTag}</span>`;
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
  const favs = favourites().map(f => ({ ...f, place: placeOfStopId(s, f.stopId) })).filter(f => f.place >= 0);
  view.innerHTML = `
    <div class="pad">
      <input id="q" type="search" placeholder="Rechercher un arrêt…" autocomplete="off" aria-label="Rechercher un arrêt">
      <div id="results" class="list"></div>
      <button id="near" class="wide">📍 Arrêts autour de moi</button>
      <div id="nearby" class="list"></div>
      ${favs.length ? `<h3>Favoris</h3><div class="list">${favs.map(f => `<a class="row" href="#p/${f.place}">★ ${esc(s.placeName[f.place])}</a>`).join("")}</div>` : ""}
      <p class="muted small">Touchez un arrêt sur la carte (zoom rapproché) ou cherchez-le par son nom.</p>
    </div>`;
  const q = $<HTMLInputElement>("#q");
  q.addEventListener("input", () => {
    $("#results").innerHTML = searchPlaces(s, q.value, 10)
      .map(p => `<a class="row" href="#p/${p}">${esc(s.placeName[p])}<small>${s.placeStops[p].length} arrêt${s.placeStops[p].length > 1 ? "s" : ""}</small></a>`).join("");
  });
  if (window.innerWidth >= 800) q.focus();
  $("#near").addEventListener("click", () => locate(async (lat, lon) => {
    const seen = new Set<number>();
    const places = nearby(s, lat, lon, 800).map(n => ({ ...n, place: s.place[n.stop] }))
      .filter(n => !seen.has(n.place) && seen.add(n.place)).slice(0, 8);
    $("#nearby").innerHTML = places.length
      ? places.map(n => `<a class="row" href="#p/${n.place}">${esc(s.placeName[n.place])}<small>${Math.round(n.meters)} m</small></a>`).join("")
      : `<p class="muted">Aucun arrêt TEC à moins de 800 m.</p>`;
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
    <div class="head pad">
      <a href="#" class="back" aria-label="Retour">‹</a>
      <h2>${esc(s.placeName[place])}</h2>
      <button id="fav" class="icon" aria-label="Favori">${fav ? "★" : "☆"}</button>
    </div>
    <div class="pad actions"><a class="chip" href="#j/${place}/">Partir d’ici</a><a class="chip" href="#j//${place}">Aller ici</a></div>
    <div id="deps" class="list"><p class="muted pad">Chargement des horaires…</p></div>`;
  $("#fav").addEventListener("click", () => {
    const list = favourites().filter(f => !own.includes(s.id.indexOf(f.stopId)));
    if (!fav) list.unshift({ stopId: s.id[own[0]], name: s.placeName[place] });
    saveFavourites(list);
    placeView(place);
  });
  const points = own.map(i => [s.lon[i], s.lat[i]] as [number, number]);
  appMap.route(own.map(i => ({ type: "Feature", geometry: { type: "Point", coordinates: [s.lon[i], s.lat[i]] }, properties: { stop: i, color: "#1f2a44", main: true } })));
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
        ${timeCell(d.date, d.minutes, live)}
      </a>`).join("") + (updates ? "" : `<p class="muted pad small">${esc(status("trip-update") ?? "Temps réel indisponible")} : horaires théoriques.</p>`)
      : `<p class="muted pad">Aucun départ dans les 3 prochaines heures.</p>`;
  };
  const load = async () => {
    const now = brusselsNow();
    list = await departures(own, now.date, now.minutes - 2, now.minutes + 180, 80);
    await render();
  };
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
    <div class="head pad">
      <a href="#" class="back" aria-label="Retour" onclick="history.back();return false">‹</a>
      ${badge(r)}<h2>${esc(pattern.headsign)}</h2>
    </div>
    <p class="pad muted small">${esc(r.long)}</p>
    <ol id="stops" class="timeline"></ol>`;
  const coords = [...pattern.stops].map(i => [s.lon[i], s.lat[i]] as [number, number]);
  appMap.route([
    { type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: { color: r.color } },
    ...[...pattern.stops].map((stop, i) => ({ type: "Feature", geometry: { type: "Point", coordinates: coords[i] }, properties: { stop, color: r.color, main: i === position } }) as Feature),
  ]);
  appMap.fit(coords);
  const render = async () => {
    const updates = await tripUpdates();
    const live = liveTimes(updates?.get(updateKey(selectedTrip!, date)), ids, trip.times, date);
    $("#stops").innerHTML = [...pattern.stops].map((stop, i) => {
      const past = minutesUntil(date, live[i]?.minutes ?? trip.times[i]) < 0;
      return `<li class="${past ? "past" : ""} ${i === position ? "here" : ""}">
        <a href="#p/${s.place[stop]}" class="grow">${esc(s.name[stop])}</a>${timeCell(date, trip.times[i], live[i], false)}</li>`;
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
    <div class="head pad"><a href="#" class="back" aria-label="Retour">‹</a><h2>Itinéraire</h2></div>
    <div class="pad form">
      <label>Départ<div class="field"><input id="from" placeholder="Arrêt de départ" autocomplete="off" value="${esc(journeyState.from?.label ?? "")}"><button id="here" class="icon" title="Ma position">📍</button></div></label>
      <div id="from-list" class="list"></div>
      <label>Arrivée<div class="field"><input id="to" placeholder="Arrêt d’arrivée" autocomplete="off" value="${esc(journeyState.to?.label ?? "")}"><button id="swap" class="icon" title="Inverser">⇅</button></div></label>
      <div id="to-list" class="list"></div>
      <label>Partir après<input id="when" type="datetime-local" value="${esc(journeyState.when)}"></label>
      <button id="go" class="wide primary">Rechercher</button>
      <p class="muted small">Alpha : trajets directs ou avec une correspondance, horaires théoriques.</p>
    </div>
    <div id="journeys" class="list"></div>`;
  const picker = (input: HTMLInputElement, list: HTMLElement, key: "from" | "to") => {
    input.addEventListener("input", () => {
      journeyState[key] = undefined;
      list.innerHTML = searchPlaces(s, input.value, 6).map(p => `<button class="row" data-p="${p}">${esc(s.placeName[p])}</button>`).join("");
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
      $("#journeys").innerHTML = `<p class="muted pad">Choisissez un départ et une arrivée dans les listes.</p>`;
      return;
    }
    $("#journeys").innerHTML = `<p class="muted pad">Calcul…</p>`;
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
        <span>${j.legs.map(l => badge(l.route)).join(" ")}</span>
      </summary>
      <ol class="timeline">
        ${j.walkStart ? `<li class="walk">🚶 ${j.walkStart} min à pied</li>` : ""}
        ${j.legs.map((l, i) => `
          <li><a class="grow" href="#t/${l.route.index}/${l.pattern.index}/${encodeURIComponent(l.trip.id)}/${l.date}/${l.from}">${badge(l.route)} ${esc(l.pattern.headsign)}</a></li>
          <li><span class="grow">${esc(s.name[l.pattern.stops[l.from]])}</span><span class="time">${clock(l.depart)}</span></li>
          <li><span class="grow">${esc(s.name[l.pattern.stops[l.to]])}</span><span class="time">${clock(l.arrive)}</span></li>
          ${i === 0 && j.legs.length > 1 ? `<li class="walk">↔ correspondance, ${j.legs[1].depart - l.arrive} min${j.transferWalk > 2 ? ` dont ${j.transferWalk} min à pied` : ""}</li>` : ""}`).join("")}
        ${j.walkEnd ? `<li class="walk">🚶 ${j.walkEnd} min à pied</li>` : ""}
      </ol>
    </details>`).join("") : `<p class="muted pad">Aucun trajet direct ou avec une correspondance trouvé ${esc(date)}.</p>`;
  $("#journeys").querySelectorAll<HTMLDetailsElement>("details").forEach(d => d.addEventListener("toggle", () => {
    if (!d.open) return;
    const j = list[Number(d.dataset.n)];
    const features: Feature[] = [];
    const coords: [number, number][] = [];
    for (const l of j.legs) {
      const line = [...l.pattern.stops.slice(l.from, l.to + 1)].map(i => [s.lon[i], s.lat[i]] as [number, number]);
      coords.push(...line);
      features.push({ type: "Feature", geometry: { type: "LineString", coordinates: line }, properties: { color: l.route.color } });
      for (const end of [l.from, l.to]) {
        const stop = l.pattern.stops[end];
        features.push({ type: "Feature", geometry: { type: "Point", coordinates: [s.lon[stop], s.lat[stop]] }, properties: { stop, color: l.route.color, main: true } });
      }
    }
    appMap.route(features);
    appMap.fit(coords);
  }));
}

async function infoView() {
  selectedTrip = undefined;
  appMap.route([]);
  view.innerHTML = `<div class="head pad"><a href="#" class="back" aria-label="Retour">‹</a><h2>Infos trafic</h2></div>
    <div class="pad"><input id="filter" type="search" placeholder="Filtrer (ligne, commune…)"></div><div id="alerts" class="list"><p class="muted pad">Chargement…</p></div>`;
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
      return `<details class="alert"><summary>${esc(a.header || "Information")}<div>${lines.slice(0, 12).map(badge).join(" ")}${lines.length > 12 ? ` +${lines.length - 12}` : ""}</div></summary>
        <p>${esc(a.description).replace(/\n/g, "<br>")}</p>${a.url ? `<p><a href="${esc(a.url)}" target="_blank" rel="noopener">Détails sur letec.be</a></p>` : ""}</details>`;
    }).join("") : `<p class="muted pad">${esc(status("alert") ?? "Aucune perturbation en cours.")}</p>`;
  };
  $("#filter").addEventListener("input", render);
  render();
}

let installPrompt: (Event & { prompt(): Promise<void> }) | undefined;
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installPrompt = e as typeof installPrompt; });

async function optionsView() {
  selectedTrip = undefined;
  const [m, v] = await Promise.all([meta(), version()]);
  view.innerHTML = `<div class="head pad"><a href="#" class="back" aria-label="Retour">‹</a><h2>Réglages</h2></div>
    <div class="pad">
      <h3>Hors ligne</h3>
      <p class="small">Les arrêts et lignes consultés restent disponibles sans réseau. Téléchargez tout le réseau (environ 3 Mo) pour planifier n’importe quel trajet hors ligne.</p>
      <button id="dl" class="wide">Télécharger tous les horaires</button>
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
    else await home();
    // Selection may have changed (trip opened or left): restyle the vehicles now rather than at the next poll.
    if (appMap) refreshVehicles().catch(() => {});
  } catch (error) {
    console.error(error);
    // A view left before it finished loading must not replace the one shown now with its error.
    if (generation !== routeGeneration) return;
    view.innerHTML = `<p class="pad">Impossible de charger les horaires${navigator.onLine ? "" : " hors ligne : ouvrez cette page une fois connecté"}.</p>`;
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
  if ("serviceWorker" in navigator && import.meta.env.PROD) navigator.serviceWorker.register("sw.js");
}

start();
