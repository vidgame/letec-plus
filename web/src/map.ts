// MapLibre map: OpenFreeMap tiles (free, no key), served stops, live vehicles and the selected trip or journey.
import { AttributionControl, GeolocateControl, Map as MapLibreMap, Marker, NavigationControl, setWorkerUrl, type GeoJSONSource, type LngLatBoundsLike, type MapLayerMouseEvent, type StyleSpecification, type SymbolLayerSpecification, type ExpressionSpecification, type FilterSpecification } from "maplibre-gl";
import { mapCovered, mapMoved, moving } from "./calm.ts";
import { Glide, type Point } from "./glide.ts";
import { ALL_ZOOM, drawnFrom, keptChoice, NEAR_ZOOM, tierOf, ZOOMS, type Choose } from "./crowd.ts";
import type { CrowdAnswer, CrowdRequest } from "./crowd.worker.ts";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre looks for its worker next to its own file; once bundled it has to be told where Vite put it.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

setWorkerUrl(workerUrl);
import type { Stops } from "./data.ts";
import { detailedMap } from "./favourites.ts";
import { tr } from "./i18n.ts";
import { credits, mapNetworks, saveData } from "./networks.ts";
import { LIJN_INK, lineLook, M_GLYPH, METRO_SIGN, NAVY, ROUTE_LINE, routeColour, STIB_METRO, TRAM_GLYPH, TRAM_LINE, vehicleColour, type VehicleKind } from "./palette.ts";
import { toast } from "./toast.ts";

// Android app colours (res/values/colors.xml): transit_primary and explorer_forest.
const DARK = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
const PRIMARY = DARK ? "#8fa6ff" : "#3154c9";
/** Light grey base by default, as on the phone, so the blue route and navy vehicles stand out; "detailed" adds
 * colours and points of interest. */
const styleUrl = (detailed: boolean) => `https://tiles.openfreemap.org/styles/${detailed ? (DARK ? "fiord" : "liberty") : (DARK ? "dark" : "positron")}`;
/** Sources and layers of this site, kept when the base map changes. */
const OWN_SOURCES = ["stops", "route", "vehicles", "me"];

/** A remembered value, or null when storage is blocked, empty or holds something unreadable. */
function stored<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") as T | null; } catch { return null; }
}

export type Feature = GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>;
const empty = (): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features: [] });

const VEHICLE_LAYERS = ["vehicles-dot", "vehicles-icon", "vehicles-rail", ...ZOOMS.map(zoom => `vehicles-from-${zoom}`), "vehicles-selected"];
/** The whole network's vehicles show from this zoom, as in the Android app; those of a selected line at any zoom. */
const VEHICLES_MIN_ZOOM = 8;
// The bus and the tram: Material Design pictograms, as in the Android app (24-unit paths). The metro: the M of its stations.
const GLYPHS: Record<VehicleKind, string> = {
  bus: "M4,16c0,0.88 0.39,1.67 1,2.22V20c0,0.55 0.45,1 1,1h1c0.55,0 1,-0.45 1,-1v-1h8v1c0,0.55 0.45,1 1,1h1c0.55,0 1,-0.45 1,-1v-1.78c0.61,-0.55 1,-1.34 1,-2.22V6c0,-3.5 -3.58,-4 -8,-4s-8,0.5 -8,4v10zM7.5,17c-0.83,0 -1.5,-0.67 -1.5,-1.5S6.67,14 7.5,14s1.5,0.67 1.5,1.5S8.33,17 7.5,17zM16.5,17c-0.83,0 -1.5,-0.67 -1.5,-1.5s0.67,-1.5 1.5,-1.5 1.5,0.67 1.5,1.5 -0.67,1.5 -1.5,1.5zM18,11H6V6h12v5z",
  metro: M_GLYPH,
  tram: TRAM_GLYPH,
};
export type { VehicleKind };
const LIVE = "#12804a";

/** The outline of each network's icon, on 32 units: a disc for the TEC, a rounded square for the STIB, a hexagon for De Lijn. */
function outline(g: CanvasRenderingContext2D, net: string, radius: number, y = 16) {
  g.beginPath();
  if (net === "stib") g.roundRect(16 - radius * 0.93, y - radius * 0.93, radius * 1.86, radius * 1.86, 6);
  else if (net === "delijn") {
    for (let i = 0; i < 6; i++) g.lineTo(16 + radius * 1.06 * Math.cos(i * Math.PI / 3), y + radius * 1.06 * Math.sin(i * Math.PI / 3));
    g.closePath();
  } else g.arc(16, y, radius, 0, Math.PI * 2);
}

/** The metro stations but those of these places; `one`: a single platform for each. */
const signsBut = (places: number[], one = false): FilterSpecification =>
  ["all", ["get", "metro"], ["!", ["in", ["get", "place"], ["literal", places]]], ...(one ? [["to-boolean", ["get", "sign"]] as ExpressionSpecification] : [])];

/** Map images "letec-<network>-<kind>" ("letec-stib-metro-<line>" for the metro of Brussels), then where its position comes from: "-gps" (sent by the
 * vehicle: a green dot), "-delay" (worked out from its live delay: a green ring) or "-est" (the timetable alone: a clock, as the
 * app's ic_tec_bus_estimated); "-sel" before that when it is selected. Drawn at 2x for sharp screens. The
 * prefix matters: the base map style has images of its own called "bus" and "tram". */
function vehicleIcons(): [string, ImageData][] {
  const out: [string, ImageData][] = [];
  for (const net of mapNetworks()) for (const kind of Object.keys(GLYPHS) as VehicleKind[]) for (const line of net === "stib" && kind === "metro" ? ["", ...Object.keys(STIB_METRO)] : [""]) {
    const own = vehicleColour(net, kind, line), metro = line ? STIB_METRO[line] : undefined;
    // Yellow does not show on white: De Lijn's buses are black on yellow, pale when it is only the timetable's.
    const yellow = net === "delijn" && kind !== "tram", colour = yellow ? LIJN_INK : metro?.line ?? own, ink = yellow ? LIJN_INK : metro?.ink ?? "#ffffff";
    for (const [suffix, fill, ring, glyph] of [["-gps", own, yellow ? LIJN_INK : "#ffffff", ink], ["-est", yellow ? "#fdf6cf" : "#ffffff", colour, colour],
      ["-delay", own, yellow ? LIJN_INK : "#ffffff", ink], ["-sel-gps", PRIMARY, "#ffffff", "#ffffff"], ["-sel-est", PRIMARY, "#ffffff", "#ffffff"], ["-sel-delay", PRIMARY, "#ffffff", "#ffffff"]]) {
      const outlined = suffix === "-est", clock = suffix.endsWith("-est");
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      const g = canvas.getContext("2d")!;
      g.scale(2, 2);
      g.lineJoin = "round";
      outline(g, net, 13.6, 16.4); g.fillStyle = "rgb(0 0 0 / .16)"; g.fill();
      outline(g, net, outlined ? 12.9 : 13); g.fillStyle = fill; g.fill();
      g.lineWidth = yellow && !suffix.startsWith("-sel") ? 1.6 : outlined ? 2.2 : 2; g.strokeStyle = ring; g.stroke();
      // Smaller and slightly up and left next to the clock, as in the app.
      const size = clock ? 0.6 : 0.68, middle = clock ? 15.4 : 16;
      g.save(); g.translate(middle - 12 * size, middle - 12 * size); g.scale(size, size);
      g.fillStyle = glyph; g.fill(new Path2D(GLYPHS[kind])); g.restore();
      if (clock) {
        g.beginPath(); g.arc(25.5, 25.5, 5.3, 0, Math.PI * 2); g.fillStyle = outlined ? colour : PRIMARY; g.fill();
        g.lineWidth = 1.6; g.strokeStyle = "#ffffff"; g.stroke();
        g.lineWidth = 1.3; g.lineCap = g.lineJoin = "round"; g.stroke(new Path2D("M25.5,22.8 V25.5 L27.3,26.6"));
      }
      if (suffix.endsWith("-gps")) {
        g.beginPath(); g.arc(25.5, 25.5, 4.6, 0, Math.PI * 2); g.fillStyle = LIVE; g.fill();
        g.lineWidth = 1.8; g.strokeStyle = "#ffffff"; g.stroke();
      }
      if (suffix.endsWith("-delay")) {
        g.beginPath(); g.arc(25.5, 25.5, 5.5, 0, Math.PI * 2); g.fillStyle = "#ffffff"; g.fill();
        g.beginPath(); g.arc(25.5, 25.5, 3.5, 0, Math.PI * 2); g.lineWidth = 2.4; g.strokeStyle = LIVE; g.stroke();
      }
      out.push([`letec-${lineLook(net, kind, line)}${suffix}`, g.getImageData(0, 0, 64, 64)]);
    }
  }
  // The sign of a metro station.
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 40;
  const g = canvas.getContext("2d")!;
  g.scale(2, 2);
  g.beginPath(); g.roundRect(1, 1, 18, 18, 4.5); g.fillStyle = METRO_SIGN; g.fill(); g.lineWidth = 1.6; g.strokeStyle = "#ffffff"; g.stroke();
  g.translate(3.4, 3.4); g.scale(0.55, 0.55); g.fillStyle = "#ffffff"; g.fill(new Path2D(M_GLYPH));
  out.push(["letec-station", g.getImageData(0, 0, 40, 40)]);
  return out;
}

export interface MapHandlers {
  stop(stop: number): void;
  vehicle(id: string): void;
  /** a long press (or right click) on the map: a marker there */
  pin(lat: number, lon: number): void;
}

/** The TEC network: Wallonia and the lines that reach Brussels, Lille and Luxembourg. */
const WALLONIA: LngLatBoundsLike = [[2.85, 49.5], [6.4, 50.8]];
/** What the first visit shows of the other networks. */
const BRUSSELS: LngLatBoundsLike = [[4.24, 50.76], [4.48, 50.92]], BELGIUM: LngLatBoundsLike = [[2.55, 49.5], [6.4, 51.5]], FLANDERS: LngLatBoundsLike = [[2.55, 50.7], [5.9, 51.5]];
function firstBounds(): LngLatBoundsLike {
  const on = mapNetworks(), tec = on.includes("tec"), lijn = on.includes("delijn");
  // The whole country on a phone is too far to see any vehicle: where the three of them run.
  if (!isWide() && on.length > 2) return BRUSSELS;
  return lijn ? (tec ? BELGIUM : FLANDERS) : tec ? WALLONIA : BRUSSELS;
}

/** As far as the map can be moved: the network with its surroundings, for a lost gesture never to end in the ocean. */
const LIMITS: LngLatBoundsLike = [[-1, 46], [10.5, 54]];
/** A finger rather than a mouse. */
const TOUCH = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

export const isWide = () => window.innerWidth >= 800;

/** Room the header, the vehicle button and the panel take over the map, so fitted things land in the free part. */
function visiblePadding() {
  const margin = 30;
  const box = document.getElementById("map")!.getBoundingClientRect();
  const home = document.body.classList.contains("home");
  if (isWide()) {
    const panel = document.getElementById("panel")!.getBoundingClientRect();
    // The header is a pill at the top of the bare map: it takes room above, not beside.
    const covered = home ? 0 : document.body.classList.contains("panel-right") ? document.getElementById("top")!.getBoundingClientRect().right : panel.right;
    return { top: margin + 50, bottom: margin, right: margin + 50, left: Math.max(0, covered) + margin };
  }
  // The sheet slides: its height once in place, not the one it has while moving. A page over the whole map (search)
  // leaves it at half height when the map is asked for.
  const share = home ? 0 : document.body.dataset.sheet === "peek" ? 0.3 : document.body.classList.contains("trip") ? 0.44 : 0.54;
  const sheetTop = window.innerHeight * (1 - share);
  const bottom = Math.max(0, box.bottom - sheetTop);
  return { top: margin + 50, bottom: bottom + 20, left: margin, right: margin + 50 };
}

/** MapLibre's words in the language of the app. */
const CONTROLS: Record<string, string> = {
  "AttributionControl.ToggleAttribution": tr("Afficher ou masquer les crédits"),
  "AttributionControl.MapFeedback": tr("Signaler une erreur sur la carte"),
  "GeolocateControl.FindMyLocation": tr("Ma position"),
  "GeolocateControl.LocationNotAvailable": tr("Position indisponible"),
  "LogoControl.Title": tr("Logo MapLibre"),
  "Map.Title": tr("Carte du réseau"),
  "Marker.Title": tr("Repère sur la carte"),
  "NavigationControl.ResetBearing": tr("Faire glisser pour tourner la carte, cliquer pour remettre le nord en haut"),
  "NavigationControl.ZoomIn": tr("Zoom avant"),
  "NavigationControl.ZoomOut": tr("Zoom arrière"),
  "Popup.Close": tr("Fermer"),
  "CooperativeGesturesHandler.WindowsHelpText": tr("Ctrl + molette pour zoomer sur la carte"),
  "CooperativeGesturesHandler.MacHelpText": tr("⌘ + molette pour zoomer sur la carte"),
  "CooperativeGesturesHandler.MobileHelpText": tr("Deux doigts pour déplacer la carte"),
};

export function createMap(container: HTMLElement, handlers: MapHandlers, toggle: HTMLButtonElement) {
  // A view left far out (all of Europe) or away from the network is not worth restoring.
  const last = stored<{ c: [number, number]; z: number }>("letec.view");
  const saved = last && last.z >= 7 && last.c[0] > 2 && last.c[0] < 7 && last.c[1] > 49 && last.c[1] < 51.6 ? last : null;
  const map = new MapLibreMap({
    container,
    style: styleUrl(detailedMap()),
    // First visit: the whole network in the part of the window the panel leaves free; later, where the user left it.
    ...(saved ? { center: saved.c, zoom: saved.z } : { bounds: firstBounds(), fitBoundsOptions: { padding: visiblePadding() } }),
    attributionControl: false,
    maxBounds: LIMITS,
    // Under a finger the map stops soon after it: at most some 170 px further, against 1300 by default.
    dragPan: TOUCH ? { linearity: 0.3, deceleration: 3500, maxSpeed: 600 } : true,
    // Two fingers only zoom: a map turned or tilted by accident had no button to put it straight again.
    touchPitch: false,
    locale: CONTROLS,
  });
  map.touchZoomRotate.disableRotation();
  // Too far out to draw any vehicle, the first map of a computer looked empty: closer, even if it cuts the edges.
  if (!saved && isWide() && map.getZoom() < VEHICLES_MIN_ZOOM) map.setZoom(VEHICLES_MIN_ZOOM);
  // After a pinch MapLibre goes on zooming at the speed of the fingers, a speed measured over a few milliseconds that
  // could send the map anywhere. The map now stays where the fingers leave it, and the finger lifted last does not pull
  // it either. Before MapLibre's own listener (capture), and not for a two-finger tap, which zooms out.
  let pinched = false;
  container.addEventListener("touchstart", e => { if (e.touches.length > 1) pinched = true; }, { capture: true, passive: true });
  for (const type of ["touchend", "touchcancel"] as const) container.addEventListener(type, e => {
    // What the fingers did since the last frame is not on the map yet, and stop() would drop it: on a busy phone, most of the pinch.
    if (pinched) map.redraw();
    // stop() alone does not announce the end of the movement ("moveend"), which stops nearby, caption and saved view wait for.
    if (pinched && map.isMoving()) map.stop().jumpTo({ center: map.getCenter() });
    if (!e.touches.length) pinched = false;
  }, { capture: true, passive: true });
  // As in the Android app: zoom above "my position" bottom right (on phones they ride above the sheet), the credits
  // bottom left.
  const corner = "bottom-right";
  const attribution = new AttributionControl({ compact: true, customAttribution: tr("Horaires : {0}", credits(mapNetworks())) });
  // No accuracy circle: a computer without GPS is only located to a few kilometres, and MapLibre would draw a
  // circle as large as a town and zoom out to show all of it. A rough position is shown at street level instead,
  // with a word on how rough it is.
  const geolocate = new GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true,
    showAccuracyCircle: false, fitBoundsOptions: { maxZoom: 16 } });
  geolocate.on("geolocate", e => {
    const accuracy = e.coords.accuracy;
    if (accuracy <= 300) return;
    map.easeTo({ center: [e.coords.longitude, e.coords.latitude], zoom: accuracy > 3000 ? 13 : 14.5, duration: 600 });
    toast(tr("Position approximative, à {0} près : cet appareil n’a pas de GPS.", accuracy >= 1000 ? `${Math.round(accuracy / 1000)} km` : `${Math.round(accuracy / 100) * 100} m`));
  });
  map.addControl(attribution, "bottom-left");
  map.addControl(geolocate, corner);
  map.addControl(new NavigationControl({ showCompass: false }), corner);

  // "Véhicules" chip: live vehicles can be hidden to read the map. Remembered per browser.
  const roomOf = keptChoice(chooseInBackground());
  /** Counts the drawings of the vehicles: one that waited gives way to a newer one. */
  let drawing = 0;
  // Shown until asked otherwise, but where data is to be saved.
  let showVehicles = stored<boolean>("letec.vehicles") ?? !saveData();
  // At once: main.ts reads it before the map is ready.
  toggle.setAttribute("aria-pressed", String(showVehicles));
  const applyVehicles = () => {
    toggle.setAttribute("aria-pressed", String(showVehicles));
    for (const id of VEHICLE_LAYERS) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", showVehicles ? "visible" : "none");
    }
  };
  // Then main.ts says there how many are shown: not to be written over when the map finishes loading after them.
  const nameToggle = () => { toggle.title = showVehicles ? tr("Masquer les véhicules") : tr("Afficher les véhicules"); };
  nameToggle();
  toggle.addEventListener("click", () => {
    showVehicles = !showVehicles;
    nameToggle();
    try { localStorage.setItem("letec.vehicles", JSON.stringify(showVehicles)); } catch { /* private mode */ }
    applyVehicles();
  });
  map.on("move", mapMoved);
  map.on("moveend", () => {
    const c = map.getCenter();
    try { localStorage.setItem("letec.view", JSON.stringify({ c: [c.lng, c.lat], z: map.getZoom() })); } catch { /* private mode */ }
  });

  // MapLibre opens the compact credits at start; keep them folded to their "i" button, as Google Maps does.
  map.once("load", () => container.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show"));

  const ready = new Promise<void>(resolve => map.on("load", () => {
    map.addSource("stops", { type: "geojson", data: empty() });
    map.addSource("route", { type: "geojson", data: empty() });
    map.addSource("vehicles", { type: "geojson", data: empty(), promoteId: "id" });
    map.addSource("me", { type: "geojson", data: empty() });
    const byNetwork = (tec: string): ExpressionSpecification => ["match", ["get", "net"], "stib", routeColour("stib", "bus")!, "delijn", routeColour("delijn", "bus")!, tec];
    // The selected route is drawn navy (metro: purple, tram: green) over a white casing, as on the phone; a journey has one colour per
    // leg ("color") and dotted walks ("walk").
    const isLine: ExpressionSpecification = ["==", ["geometry-type"], "LineString"];
    map.addLayer({
      id: "route-casing", type: "line", source: "route", filter: ["all", isLine, ["!", ["to-boolean", ["get", "walk"]]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": DARK ? "#121620" : "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 6, 16, 10] },
    });
    map.addLayer({
      id: "route-walk", type: "line", source: "route", filter: ["all", isLine, ["to-boolean", ["get", "walk"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": DARK ? "#c3c9d6" : "#5c6577", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 2.5, 16, 4.5], "line-dasharray": [0.2, 1.8] },
    });
    map.addLayer({
      id: "route-line", type: "line", source: "route", filter: ["all", isLine, ["!", ["to-boolean", ["get", "walk"]]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["coalesce", ["get", "color"], ROUTE_LINE], "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3.5, 16, 6] },
    });
    map.addLayer({
      id: "stops", type: "circle", source: "stops", minzoom: 14.5, filter: ["!", ["get", "metro"]],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 14.5, 3, 17, 7],
        "circle-color": "#ffffff", "circle-stroke-color": ["case", ["get", "tram"], TRAM_LINE, byNetwork("#3154c9")], "circle-stroke-width": 1.8,
      },
    });
    // Metro stations show up a little earlier (there are few of them): one M each from afar, one for every platform from close
    // by. Nothing hides them but the vehicles, drawn above. Those of the line looked at have theirs in "route-signs".
    addIcons();
    const sign = { "icon-image": "letec-station", "icon-allow-overlap": true, "icon-ignore-placement": true } as const;
    map.addLayer({
      id: "metro-signs", type: "symbol", source: "stops", minzoom: 12, maxzoom: 15, filter: signsBut([], true),
      layout: { ...sign, "icon-size": ["interpolate", ["linear"], ["zoom"], 12, 0.6, 15, 0.9] },
    });
    map.addLayer({
      id: "metro-platforms", type: "symbol", source: "stops", minzoom: 15, filter: signsBut([]),
      layout: { ...sign, "icon-size": ["interpolate", ["linear"], ["zoom"], 15, 0.9, 17, 1.1] },
    });
    map.addLayer({
      id: "stops-label", type: "symbol", source: "stops", minzoom: 15,
      // Metro station names from street level, other stop names only when zoomed right in.
      layout: { "text-field": ["step", ["zoom"], ["case", ["get", "metro"], ["get", "name"], ""], 16, ["get", "name"]], "text-size": 11, "text-offset": [0, 1.1], "text-anchor": "top", "text-font": ["Noto Sans Regular"] },
      paint: { "text-color": NAVY, "text-halo-color": "#ffffff", "text-halo-width": 1.5 },
    });
    map.addLayer({
      // A metro station is its M ("route-signs"); the one looked at stands on a disc of the line's colour.
      id: "route-stops", type: "circle", source: "route", filter: ["all", ["==", ["geometry-type"], "Point"], ["any", ["!", ["to-boolean", ["get", "metro"]]], ["to-boolean", ["get", "main"]]]],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, ["case", ["to-boolean", ["get", "metro"]], 11, ["to-boolean", ["get", "main"]], 7, 2.5], 16, ["case", ["to-boolean", ["get", "metro"]], 13, ["to-boolean", ["get", "main"]], 7, 4.5]],
        "circle-color": ["case", ["any", ["==", ["get", "end"], "to"], ["to-boolean", ["get", "metro"]]], ["coalesce", ["get", "color"], PRIMARY], "#ffffff"],
        "circle-stroke-color": ["coalesce", ["get", "color"], PRIMARY], "circle-stroke-width": ["case", ["to-boolean", ["get", "main"]], 4, 2],
      },
    });
    map.addLayer({
      id: "route-signs", type: "symbol", source: "route", filter: ["all", ["==", ["geometry-type"], "Point"], ["to-boolean", ["get", "metro"]]],
      layout: { ...sign, "icon-size": ["interpolate", ["linear"], ["zoom"], 10, 0.45, 12, 0.7, 16, 1] },
    });
    // The position during a journey follow-up: a blue dot ringed in white.
    map.addLayer({
      id: "me", type: "circle", source: "me",
      paint: { "circle-radius": 8, "circle-color": "#1a73e8", "circle-stroke-color": "#ffffff", "circle-stroke-width": 3 },
    });
    // Vehicles, as in the Android app: a disc with a bus, tram or metro pictogram (navy, the metro purple, the tram green); a white
    // disc ringed in colour when the position is estimated from the timetable; the line number under the pictogram
    // where there is room. From afar, those without room for
    // that are a dot (stops do not show yet there). The selected vehicle is drawn blue,
    // large and on top.
    // The icon covers the dot when it comes out.
    map.addLayer({
      id: "vehicles-dot", type: "circle", source: "vehicles", minzoom: VEHICLES_MIN_ZOOM,
      filter: ["all", ["!", ["get", "selected"]], ["<", ["zoom"], ["get", "from"]]],
      layout: { "circle-sort-key": ["case", ["!=", ["get", "kind"], "bus"], 2, ["get", "estimated"], 0, 1] },
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 2.2, 12, 4],
        // Estimated: white, ringed in colour, as its icon.
        "circle-color": ["case", ["get", "estimated"], "#ffffff", ["get", "color"]],
        "circle-stroke-color": ["case", ["get", "estimated"], ["get", "color"], "#ffffff"], "circle-stroke-width": 1,
      },
    });
    // The delay under the line, smaller: "31" then "+1 min".
    const withDelay: ExpressionSpecification = ["case", ["==", ["get", "late"], ""], ["get", "line"], ["format", ["get", "line"], {}, "\n", {}, ["get", "late"], { "font-scale": 0.82 }]];
    const isRail: ExpressionSpecification = ["!=", ["get", "kind"], "bus"];
    const look = {
      layout: {
        "icon-image": ["concat", "letec-", ["get", "icon"]], "icon-size": ["interpolate", ["linear"], ["zoom"], 8, 0.7, 11, 0.95, 14, 1.15, 17, 1.3],
        "icon-allow-overlap": true, "icon-ignore-placement": true,
        // Live positions above estimated ones.
        "symbol-sort-key": ["case", ["get", "faded"], 0, ["get", "estimated"], 1, 2],
        // The number as soon as the vehicle shows; where they crowd, the map leaves out those that would overlap.
        // From close by only, the delay too.
        "text-field": ["step", ["zoom"], ["get", "line"], NEAR_ZOOM, withDelay], "text-font": ["Noto Sans Bold"], "text-size": ["interpolate", ["linear"], ["zoom"], 9, 11, 13.5, 12.5],
        "text-anchor": "top", "text-offset": ["interpolate", ["linear"], ["zoom"], 8, ["literal", [0, 0.95]], 11, ["literal", [0, 1.2]], 14, ["literal", [0, 1.4]], 17, ["literal", [0, 1.55]]], "text-optional": true, "text-padding": 1,
      },
      paint: {
        "text-color": DARK ? "#eef0f5" : NAVY, "text-halo-color": DARK ? "#121620" : "#ffffff", "text-halo-width": 1.6,
        "icon-opacity": ["case", ["get", "faded"], 0.4, 1], "text-opacity": ["case", ["get", "faded"], 0.4, 1],
      },
    } satisfies Pick<SymbolLayerSpecification, "layout" | "paint">;
    // All of them: from a town's zoom, or at any zoom for those of a selected line.
    map.addLayer({ id: "vehicles-icon", type: "symbol", source: "vehicles", minzoom: ALL_ZOOM, filter: ["all", ["!", ["get", "selected"]], ["!", isRail]], ...look });
    // The metro and the tram above every bus, live or not; in a layer of their own, so that their numbers are placed first too.
    map.addLayer({ id: "vehicles-rail", type: "symbol", source: "vehicles", minzoom: ALL_ZOOM, filter: ["all", ["!", ["get", "selected"]], isRail], ...look });
    // From farther, those that fit side by side (crowd.ts), a layer for each zoom where more come out: a filter on the
    // zoom only follows whole ones. The first to come out are on top, so that their numbers are placed first.
    for (const zoom of [...ZOOMS].reverse()) {
      map.addLayer({
        id: `vehicles-from-${zoom}`, type: "symbol", source: "vehicles", minzoom: zoom, maxzoom: ALL_ZOOM,
        filter: ["all", ["!", ["get", "selected"]], ["==", ["get", "from"], zoom]], ...look,
      });
    }
    map.addLayer({
      id: "vehicles-selected", type: "symbol", source: "vehicles", filter: ["get", "selected"],
      layout: {
        "icon-image": ["concat", "letec-", ["get", "icon"]], "icon-size": 1.4, "icon-allow-overlap": true, "icon-ignore-placement": true,
        "text-field": withDelay, "text-font": ["Noto Sans Bold"], "text-size": 14, "text-anchor": "top", "text-offset": [0, 1.5],
        "text-allow-overlap": true, "text-ignore-placement": true,
      },
      paint: { "text-color": PRIMARY, "text-halo-color": DARK ? "#121620" : "#ffffff", "text-halo-width": 2 },
    });
    for (const layer of ["stops", "metro-signs", "metro-platforms", "route-stops", "route-signs"]) {
      map.on("click", layer, (e: MapLayerMouseEvent) => { const f = e.features?.[0]; if (f) handlers.stop(Number(f.properties.stop)); });
      map.on("mouseenter", layer, () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", layer, () => { map.getCanvas().style.cursor = ""; });
    }
    applyVehicles();
    // Together: an icon and the dot under it are one tap.
    map.on("click", VEHICLE_LAYERS, (e: MapLayerMouseEvent) => { const f = e.features?.[0]; if (f) handlers.vehicle(String(f.properties.id)); });
    map.on("mouseenter", VEHICLE_LAYERS, () => { map.getCanvas().style.cursor = "pointer"; });
    map.on("mouseleave", VEHICLE_LAYERS, () => { map.getCanvas().style.cursor = ""; });
    resolve();
  }));

  function addIcons() {
    for (const [name, image] of vehicleIcons()) if (!map.hasImage(name)) map.addImage(name, image, { pixelRatio: 2 });
  }

  // A long press on the map (or a right click) drops a marker there, as in Google Maps. A finger that moves is
  // panning, not pressing.
  let pressTimer: number | undefined, pressAt: [number, number] | undefined, lastPin = 0;
  const pinAt = (x: number, y: number) => {
    if (Date.now() - lastPin < 800) return;
    lastPin = Date.now();
    const p = map.unproject([x, y]);
    handlers.pin(p.lat, p.lng);
  };
  container.addEventListener("touchstart", e => {
    clearTimeout(pressTimer);
    if (e.touches.length !== 1) { pressAt = undefined; return; }
    const box = container.getBoundingClientRect(), t = e.touches[0];
    pressAt = [t.clientX - box.left, t.clientY - box.top];
    pressTimer = window.setTimeout(() => { if (pressAt) { try { navigator.vibrate?.(30); } catch { /* none */ } pinAt(...pressAt); } }, 550);
  }, { passive: true });
  container.addEventListener("touchmove", e => {
    if (!pressAt) return;
    const box = container.getBoundingClientRect(), t = e.touches[0];
    if (e.touches.length !== 1 || Math.hypot(t.clientX - box.left - pressAt[0], t.clientY - box.top - pressAt[1]) > 10) { clearTimeout(pressTimer); pressAt = undefined; }
  }, { passive: true });
  for (const type of ["touchend", "touchcancel"]) container.addEventListener(type, () => { clearTimeout(pressTimer); pressAt = undefined; });
  map.on("contextmenu", e => { e.preventDefault(); pinAt(e.point.x, e.point.y); });

  // The marker itself: a red pin, as for a destination.
  const pinElement = document.createElement("div");
  pinElement.className = "map-pin";
  pinElement.innerHTML = `<svg viewBox="0 0 24 24" width="38" height="38" aria-hidden="true"><path fill="#d93025" stroke="#ffffff" stroke-width="1.5" d="M12 22s-7.5-6.6-7.5-12.6a7.5 7.5 0 0 1 15 0C19.5 15.4 12 22 12 22z"/><circle cx="12" cy="9.5" r="2.8" fill="#ffffff"/></svg>`;
  const marker = new Marker({ element: pinElement, anchor: "bottom" });
  let markerShown = false;

  const set = async (source: string, features: Feature[]) => {
    await ready;
    (map.getSource(source) as GeoJSONSource).setData({ type: "FeatureCollection", features });
  };

  /** The metro platforms, each with its place; what is drawn of a line or a journey. */
  let stations = new Map<number, number>(), onRoute: Feature[] = [], signedOnRoute = new Set<number>();
  /** A station on the route is drawn there as its M: the one of the whole map gives way, for the two not to pile up. */
  const drawRoute = async () => {
    const places = new Set<number>();
    const features = onRoute.map(f => {
      const place = stations.get(Number(f.properties.stop ?? -1));
      if (place === undefined) return f;
      places.add(place);
      return { ...f, properties: { ...f.properties, metro: true } };
    });
    await set("route", features);
    // Most often there is none before nor after: nothing to sort again.
    if (places.size === signedOnRoute.size && [...places].every(p => signedOnRoute.has(p))) return;
    signedOnRoute = places;
    map.setFilter("metro-signs", signsBut([...places], true));
    map.setFilter("metro-platforms", signsBut([...places]));
  };

  /** Vehicles slide from close by only, where a jump shows. Each step draws the map again for a moment, which a phone with
   *  little memory or few cores, or one that saves its data, does without: there they jump. */
  const { deviceMemory = 8 } = navigator as { deviceMemory?: number };
  const weak = deviceMemory <= 2 || (navigator.hardwareConcurrency || 8) < 4 || saveData();
  const glide = new Glide(), still = matchMedia("(prefers-reduced-motion: reduce)");
  /** When they were last moved; Infinity when they already stand where they are. */
  let slid = Infinity, slideable = true, tooSlow = 0;
  const APART = 700;
  const glides = () => !weak && slideable && tooSlow < 3 && showVehicles && !document.hidden && !still.matches && map.getZoom() >= ALL_ZOOM;
  const slide = () => {
    if (moving() || mapCovered()) return;
    const now = performance.now();
    // Every 2 s from farther out, where a step is a pixel or two.
    if (slid === Infinity || map.isMoving() || now - slid < (map.getZoom() < 14.5 ? 1900 : 900)) return;
    const source = map.getSource("vehicles") as GeoJSONSource | undefined;
    if (!source || !map.isSourceLoaded("vehicles")) { tooSlow++; return; } // a device that does not keep up goes back to jumps
    tooSlow = 0;
    // From farther out, or hidden: all where they are, at once.
    const on = glides(), box = map.getBounds(), moved = on ? glide.moving(slid, now).filter(([, at]) => box.contains(at)) : glide.moving(slid, Infinity);
    if (moved.length) source.updateData({ update: moved.map(([id, coordinates]) => ({ id, newGeometry: { type: "Point", coordinates } })) });
    slid = on ? now : Infinity;
  };
  setInterval(slide, 1000);

  return {
    map,
    ready,
    geolocate,
    async showStops(s: Stops, rail: Map<number, VehicleKind> = new Map(), nets: string[] = []) {
      const features: Feature[] = [], signed = new Set<number>();
      const serves = (stop: number, kind: VehicleKind) => rail.size > 0 && s.routes[stop].some(r => rail.get(r) === kind);
      stations = new Map();
      for (let i = 0; i < s.id.length; i++) {
        const metro = serves(i, "metro"), place = s.place[i];
        if (metro) stations.set(i, place);
        features.push({ type: "Feature", geometry: { type: "Point", coordinates: [s.lon[i], s.lat[i]] },
          properties: { stop: i, name: s.name[i], net: nets[s.network[i]] ?? "tec", metro, tram: serves(i, "tram"), ...(metro ? { place, sign: !signed.has(place) } : {}) } });
        if (metro) signed.add(place);
      }
      await Promise.all([set("stops", features), onRoute.length ? drawRoute() : undefined]);
    },
    route: (features: Feature[]) => { onRoute = features; return drawRoute(); },
    toast,
    /** The marker of a long press or of a place found by address; null removes it. */
    pin(at: [number, number] | null) {
      if (!at) { if (markerShown) marker.remove(); markerShown = false; return; }
      marker.setLngLat([at[1], at[0]]);
      if (!markerShown) marker.addTo(map);
      markerShown = true;
    },
    /** The position during a journey follow-up; null removes it. */
    me: (at: [number, number] | null) => set("me", at ? [{ type: "Feature", geometry: { type: "Point", coordinates: [at[1], at[0]] }, properties: {} }] : []),
    /** Switches between the light base map and the detailed one, keeping stops, routes and vehicles. */
    detailed(on: boolean) {
      map.setStyle(styleUrl(on), {
        transformStyle: (previous: StyleSpecification | undefined, next: StyleSpecification) => {
          if (!previous) return next;
          const sources = { ...next.sources };
          for (const id of OWN_SOURCES) if (previous.sources[id]) sources[id] = previous.sources[id];
          const own = previous.layers.filter(l => "source" in l && OWN_SOURCES.includes(String(l.source)));
          return { ...next, sources, layers: [...next.layers, ...own] };
        },
      });
      map.once("style.load", () => { addIcons(); applyVehicles(); });
    },
    /** Vehicles to draw; lineOnly when they are those of one selected line, shown then at every zoom. */
    async vehicles(features: Feature[], lineOnly = false) {
      const run = ++drawing;
      let from: ReadonlyMap<string, number> | undefined;
      if (!lineOnly) {
        from = await roomOf(features.map(f => {
          const [lon, lat] = (f.geometry as GeoJSON.Point).coordinates;
          return { id: String(f.properties.trip || f.properties.id), lat, lon, line: String(f.properties.line), trips: Number(f.properties.trips),
            tier: tierOf(f.properties.kind as VehicleKind, !!f.properties.estimated) };
        }));
        if (run !== drawing) return;
      }
      for (const f of features) f.properties.from = from?.get(String(f.properties.trip || f.properties.id)) ?? 0;
      // Drawn too soon after a step of the slide, vehicles would vanish for a moment: MapLibre shows nothing new within
      // 0.3 s of the last change, twice over while it fades.
      const wait = slid + APART - performance.now();
      if (slid !== Infinity && wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      if (run !== drawing) return;
      const now = performance.now();
      // A live position comes every 20 to 30 s, one worked out is new at each drawing.
      glide.to(features.map(f => [String(f.properties.id), (f.geometry as GeoJSON.Point).coordinates as Point, f.properties.estimated || f.properties.tracked ? 10_000 : 20_000]), now);
      const slides = glides(), ids = new Set(features.map(f => f.properties.id));
      // Moved one by one, they need names of their own.
      slideable = ids.size === features.length;
      await set("vehicles", !slides ? features : features.map(f => ({ ...f, geometry: { type: "Point", coordinates: glide.at(String(f.properties.id), now)! } })));
      slid = slides ? now : Infinity;
      for (const layer of ["vehicles-icon", "vehicles-rail"]) map.setLayerZoomRange(layer, lineOnly ? 0 : ALL_ZOOM, 24);
    },
    fit(points: [number, number][], maxZoom = 15) {
      if (!points.length) return;
      const lons = points.map(p => p[0]), lats = points.map(p => p[1]);
      const bounds: LngLatBoundsLike = [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
      map.fitBounds(bounds, { maxZoom, duration: 600, padding: visiblePadding() });
    },
  };
}

/** The choice of crowd.ts made by a worker, for the map to stay fluid meanwhile; on the page where none can start. */
function chooseInBackground(): Choose {
  const waiting = new Map<number, { request: CrowdRequest; resolve: (from: Map<string, number>) => void }>();
  let worker: Worker | null | undefined, asked = 0;
  const start = () => {
    try {
      worker = new Worker(new URL("./crowd.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (e: MessageEvent<CrowdAnswer>) => { waiting.get(e.data.id)?.resolve(e.data.from); waiting.delete(e.data.id); };
      worker.onerror = () => {
        worker = null;
        for (const { request, resolve } of waiting.values()) resolve(drawnFrom(request.list, request.before));
        waiting.clear();
      };
    } catch { worker = null; }
  };
  return (list, before) => {
    if (worker === undefined) start();
    if (!worker) return drawnFrom(list, before);
    const request: CrowdRequest = { id: ++asked, list, before };
    return new Promise(resolve => { waiting.set(request.id, { request, resolve }); worker!.postMessage(request); });
  };
}

export type AppMap = ReturnType<typeof createMap>;
