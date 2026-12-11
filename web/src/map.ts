// MapLibre map: OpenFreeMap tiles (free, no key), served stops, live vehicles and the selected trip or journey.
import { AttributionControl, GeolocateControl, Map as MapLibreMap, NavigationControl, setWorkerUrl, type IControl, type GeoJSONSource, type LngLatBoundsLike, type MapLayerMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre looks for its worker next to its own file; once bundled it has to be told where Vite put it.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

setWorkerUrl(workerUrl);
import type { Stops } from "./data.ts";
import { METRO, NAVY } from "./palette.ts";

// Android app colours (res/values/colors.xml): transit_primary and explorer_forest.
const DARK = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
const PRIMARY = DARK ? "#8fa6ff" : "#3154c9";

/** A remembered value, or null when storage is blocked, empty or holds something unreadable. */
function stored<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") as T | null; } catch { return null; }
}

/** The round "Itinéraire" button of the map, as in Google Maps: it opens the itinerary planner. */
const directionsButton: IControl = {
  onAdd() {
    const box = document.createElement("div");
    box.className = "maplibregl-ctrl fab-ctrl";
    box.innerHTML = `<a href="#j" class="fab" aria-label="Itinéraire" title="Itinéraire">
      <svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5 21.5 12 12 21.5 2.5 12z"/><path d="M9 14v-2.5a1.5 1.5 0 0 1 1.5-1.5H15m-2-2 2 2-2 2"/></svg></a>`;
    return box;
  },
  onRemove() {},
};

export type Feature = GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>;
const empty = (): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features: [] });

const VEHICLE_LAYERS = ["vehicles-icon", "vehicles-selected"];
/** Below this zoom the whole network's vehicles (a thousand of them) would cover the map with dots: they only show
 * from town level, unless a line is selected, whose few vehicles show at any zoom. */
const VEHICLES_MIN_ZOOM = 11;
// Material Design pictograms, as in the Android app's ic_tec_bus / ic_tec_metro (24-unit paths).
const GLYPHS = {
  bus: "M4,16c0,0.88 0.39,1.67 1,2.22V20c0,0.55 0.45,1 1,1h1c0.55,0 1,-0.45 1,-1v-1h8v1c0,0.55 0.45,1 1,1h1c0.55,0 1,-0.45 1,-1v-1.78c0.61,-0.55 1,-1.34 1,-2.22V6c0,-3.5 -3.58,-4 -8,-4s-8,0.5 -8,4v10zM7.5,17c-0.83,0 -1.5,-0.67 -1.5,-1.5S6.67,14 7.5,14s1.5,0.67 1.5,1.5S8.33,17 7.5,17zM16.5,17c-0.83,0 -1.5,-0.67 -1.5,-1.5s0.67,-1.5 1.5,-1.5 1.5,0.67 1.5,1.5 -0.67,1.5 -1.5,1.5zM18,11H6V6h12v5z",
  metro: "M12,2c-4.42,0 -8,0.5 -8,4v9.5C4,17.43 5.57,19 7.5,19L6,20.5v0.5h12v-0.5L16.5,19c1.93,0 3.5,-1.57 3.5,-3.5V6c0,-3.5 -3.58,-4 -8,-4zM7.5,17c-0.83,0 -1.5,-0.67 -1.5,-1.5S6.67,14 7.5,14s1.5,0.67 1.5,1.5S8.33,17 7.5,17zM11,10H6V6h5v4zM18,10h-5V6h5v4zM16.5,17c-0.83,0 -1.5,-0.67 -1.5,-1.5s0.67,-1.5 1.5,-1.5 1.5,0.67 1.5,1.5 -0.67,1.5 -1.5,1.5z",
  tram: "M19,16.94V8.5c0,-2.79 -2.61,-3.4 -6.01,-3.49l0.76,-1.51H17V2H7v1.5h4.75l-0.76,1.52C7.86,5.11 5,5.73 5,8.5v8.44c0,1.45 1.19,2.66 2.59,2.97L6,21.5v0.5h2.23l2,-2H14l2,2h2v-0.5L16.5,20h-0.08c1.69,0 2.58,-1.37 2.58,-3.06zM12,18.5c-0.83,0 -1.5,-0.67 -1.5,-1.5s0.67,-1.5 1.5,-1.5 1.5,0.67 1.5,1.5 -0.67,1.5 -1.5,1.5zM17,14H7V9h10v5z",
};
export type VehicleKind = keyof typeof GLYPHS;

/** Map images "letec-<kind>", "-est" (timetable estimate) and "-sel" (selected), drawn at 2x for sharp screens. The
 * prefix matters: the base map style has images of its own called "bus" and "tram". */
function vehicleIcons(): [string, ImageData][] {
  const out: [string, ImageData][] = [];
  for (const kind of Object.keys(GLYPHS) as VehicleKind[]) {
    const colour = kind === "metro" ? METRO : NAVY;
    for (const [suffix, fill, ring, glyph] of [["", colour, "#ffffff", "#ffffff"], ["-est", "#ffffff", colour, colour], ["-sel", PRIMARY, "#ffffff", "#ffffff"]]) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      const g = canvas.getContext("2d")!;
      g.scale(2, 2);
      g.beginPath(); g.arc(16, 16.4, 13.6, 0, Math.PI * 2); g.fillStyle = "rgb(0 0 0 / .16)"; g.fill();
      g.beginPath(); g.arc(16, 16, 13, 0, Math.PI * 2); g.fillStyle = fill; g.fill();
      g.lineWidth = suffix === "-est" ? 2.4 : 2; g.strokeStyle = ring; g.stroke();
      g.save(); g.translate(16 - 12 * 0.68, 16 - 12 * 0.68); g.scale(0.68, 0.68);
      g.fillStyle = glyph; g.fill(new Path2D(GLYPHS[kind])); g.restore();
      out.push([`letec-${kind}${suffix}`, g.getImageData(0, 0, 64, 64)]);
    }
  }
  return out;
}

export interface MapHandlers {
  stop(stop: number): void;
  vehicle(id: string): void;
}

/** The TEC network: Wallonia and the lines that reach Brussels, Lille and Luxembourg. */
const WALLONIA: LngLatBoundsLike = [[2.85, 49.5], [6.4, 50.8]];

export const isWide = () => window.innerWidth >= 800;

/** A short message at the bottom of the map, gone after a few seconds. One at a time. */
let toastTimer: number | undefined;
function toast(text: string) {
  let box = document.getElementById("toast");
  if (!box) {
    box = document.createElement("div");
    box.id = "toast";
    box.setAttribute("role", "status");
    document.body.append(box);
  }
  box.textContent = text;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { box!.hidden = true; }, 6000);
}

/** Room the floating search, shortcuts and panel take over the map, so fitted things land in the free part. */
function visiblePadding() {
  const margin = 30;
  const top = (document.getElementById("chips")?.getBoundingClientRect().bottom ?? 0) + margin;
  const panelBox = document.getElementById("panel");
  const panel = panelBox && getComputedStyle(panelBox).display !== "none" ? panelBox.getBoundingClientRect() : null;
  if (isWide()) {
    // The panel is on the left, except the settings, opened on the right under the gear.
    const onRight = !!panel && panel.left > window.innerWidth / 2;
    return onRight
      ? { top, bottom: margin, left: margin, right: Math.max(0, window.innerWidth - panel.left) + margin + 50 }
      : { top, bottom: margin, right: margin + 50, left: Math.max(0, panel?.right ?? 0) + margin };
  }
  const bottom = panel ? Math.max(0, window.innerHeight - panel.top) : 0;
  return { top, bottom: bottom + margin, left: margin, right: margin };
}

export function createMap(container: HTMLElement, handlers: MapHandlers, toggle: HTMLButtonElement) {
  // A view left far out (all of Europe) or away from the network is not worth restoring.
  const last = stored<{ c: [number, number]; z: number }>("letec.view");
  const saved = last && last.z >= 7 && last.c[0] > 2 && last.c[0] < 7 && last.c[1] > 49 && last.c[1] < 51.5 ? last : null;
  const map = new MapLibreMap({
    container,
    // Light grey base, as on the phone, so the blue route and navy vehicles stand out.
    style: `https://tiles.openfreemap.org/styles/${DARK ? "dark" : "positron"}`,
    // First visit: the whole network in the part of the window the panel leaves free; later, where the user left it.
    ...(saved ? { center: saved.c, zoom: saved.z } : { bounds: WALLONIA, fitBoundsOptions: { padding: visiblePadding() } }),
    attributionControl: false,
  });
  // As in Google Maps, every map button bottom right, on phones too (where they ride above the sheet): from the
  // bottom up, the credits, the itinerary button, zoom, then "my position".
  const corner = "bottom-right";
  const attribution = new AttributionControl({ compact: true, customAttribution: "Horaires : LETEC – Open Data (CC BY 4.0)" });
  // No accuracy circle: a computer without GPS is only located to a few kilometres, and MapLibre would draw a
  // circle as large as a town and zoom out to show all of it. A rough position is shown at street level instead,
  // with a word on how rough it is.
  const geolocate = new GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true,
    showAccuracyCircle: false, fitBoundsOptions: { maxZoom: 16 } });
  geolocate.on("geolocate", e => {
    const accuracy = e.coords.accuracy;
    if (accuracy <= 300) return;
    map.easeTo({ center: [e.coords.longitude, e.coords.latitude], zoom: accuracy > 3000 ? 13 : 14.5, duration: 600 });
    toast(`Position approximative, à ${accuracy >= 1000 ? `${Math.round(accuracy / 1000)} km` : `${Math.round(accuracy / 100) * 100} m`} près : cet appareil n’a pas de GPS.`);
  });
  map.addControl(attribution, corner);
  map.addControl(directionsButton, corner);
  map.addControl(new NavigationControl({ showCompass: false }), corner);
  map.addControl(geolocate, corner);

  // "Véhicules" chip: live vehicles can be hidden to read the map. Remembered per browser.
  let showVehicles = stored<boolean>("letec.vehicles") !== false;
  const applyVehicles = () => {
    toggle.setAttribute("aria-pressed", String(showVehicles));
    toggle.title = showVehicles ? "Masquer les véhicules en direct" : "Afficher les véhicules en direct";
    for (const id of VEHICLE_LAYERS) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", showVehicles ? "visible" : "none");
    }
  };
  toggle.addEventListener("click", () => {
    showVehicles = !showVehicles;
    try { localStorage.setItem("letec.vehicles", JSON.stringify(showVehicles)); } catch { /* private mode */ }
    applyVehicles();
  });
  map.on("moveend", () => {
    const c = map.getCenter();
    try { localStorage.setItem("letec.view", JSON.stringify({ c: [c.lng, c.lat], z: map.getZoom() })); } catch { /* private mode */ }
  });

  // MapLibre opens the compact credits at start; keep them folded to their "i" button, as Google Maps does.
  map.once("load", () => container.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show"));

  const ready = new Promise<void>(resolve => map.on("load", () => {
    map.addSource("stops", { type: "geojson", data: empty() });
    map.addSource("route", { type: "geojson", data: empty() });
    map.addSource("vehicles", { type: "geojson", data: empty() });
    // The selected route is drawn in the app blue over a white casing, as on the phone.
    map.addLayer({
      id: "route-casing", type: "line", source: "route", filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": DARK ? "#121620" : "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 6, 16, 10] },
    });
    map.addLayer({
      id: "route-line", type: "line", source: "route", filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": PRIMARY, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3.5, 16, 6] },
    });
    map.addLayer({
      id: "stops", type: "circle", source: "stops", minzoom: 13, filter: ["!", ["get", "metro"]],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 2.5, 17, 7],
        "circle-color": "#ffffff", "circle-stroke-color": NAVY, "circle-stroke-width": 1.5,
      },
    });
    // Metro stations stand out (purple, as in the Android app) and show up earlier: there are few of them.
    map.addLayer({
      id: "metro-stops", type: "circle", source: "stops", minzoom: 11, filter: ["get", "metro"],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 3, 17, 8],
        "circle-color": "#ffffff", "circle-stroke-color": METRO, "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 11, 2, 16, 3],
      },
    });
    map.addLayer({
      id: "stops-label", type: "symbol", source: "stops", minzoom: 13.5,
      // Metro station names from street level, other stop names only when zoomed right in.
      layout: { "text-field": ["step", ["zoom"], ["case", ["get", "metro"], ["get", "name"], ""], 16, ["get", "name"]], "text-size": 11, "text-offset": [0, 1.1], "text-anchor": "top", "text-font": ["Noto Sans Regular"] },
      paint: { "text-color": NAVY, "text-halo-color": "#ffffff", "text-halo-width": 1.5 },
    });
    map.addLayer({
      id: "route-stops", type: "circle", source: "route", filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, ["case", ["get", "main"], 7, 2.5], 16, ["case", ["get", "main"], 7, 4.5]],
        "circle-color": "#ffffff", "circle-stroke-color": PRIMARY, "circle-stroke-width": ["case", ["get", "main"], 4, 2],
      },
    });
    // Vehicles, as in the Android app: a disc with a bus, tram or metro pictogram (navy, the metro purple); a white
    // disc ringed in colour when the position is estimated from the timetable; the line number next to the pictogram
    // once there is room. Always pictograms, never bare dots that read as stops. The selected vehicle is drawn blue,
    // large and on top.
    for (const [name, image] of vehicleIcons()) map.addImage(name, image, { pixelRatio: 2 });
    map.addLayer({
      id: "vehicles-icon", type: "symbol", source: "vehicles", minzoom: VEHICLES_MIN_ZOOM, filter: ["!", ["get", "selected"]],
      layout: {
        "icon-image": ["concat", "letec-", ["get", "icon"]], "icon-size": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 12.5, 0.72, 16, 0.95],
        "icon-allow-overlap": true, "icon-ignore-placement": true,
        "text-field": ["step", ["zoom"], "", 13.5, ["get", "line"]], "text-font": ["Noto Sans Bold"], "text-size": 12,
        "text-anchor": "left", "text-offset": [1.15, 0], "text-optional": true, "text-padding": 1,
        "symbol-sort-key": ["case", ["get", "faded"], 0, 1],
      },
      paint: {
        "text-color": DARK ? "#eef0f5" : NAVY, "text-halo-color": DARK ? "#121620" : "#ffffff", "text-halo-width": 1.6,
        "icon-opacity": ["case", ["get", "faded"], 0.4, 1], "text-opacity": ["case", ["get", "faded"], 0.4, 1],
      },
    });
    map.addLayer({
      id: "vehicles-selected", type: "symbol", source: "vehicles", filter: ["get", "selected"],
      layout: {
        "icon-image": ["concat", "letec-", ["get", "icon"]], "icon-size": 1.1, "icon-allow-overlap": true, "icon-ignore-placement": true,
        "text-field": ["get", "line"], "text-font": ["Noto Sans Bold"], "text-size": 14, "text-anchor": "left", "text-offset": [1.3, 0],
        "text-allow-overlap": true, "text-ignore-placement": true,
      },
      paint: { "text-color": PRIMARY, "text-halo-color": DARK ? "#121620" : "#ffffff", "text-halo-width": 2 },
    });
    for (const layer of ["stops", "metro-stops", "route-stops"]) {
      map.on("click", layer, (e: MapLayerMouseEvent) => { const f = e.features?.[0]; if (f) handlers.stop(Number(f.properties.stop)); });
      map.on("mouseenter", layer, () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", layer, () => { map.getCanvas().style.cursor = ""; });
    }
    applyVehicles();
    for (const layer of VEHICLE_LAYERS) {
      map.on("click", layer, (e: MapLayerMouseEvent) => { const f = e.features?.[0]; if (f) handlers.vehicle(String(f.properties.id)); });
      map.on("mouseenter", layer, () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", layer, () => { map.getCanvas().style.cursor = ""; });
    }
    resolve();
  }));

  const set = async (source: string, features: Feature[]) => {
    await ready;
    (map.getSource(source) as GeoJSONSource).setData({ type: "FeatureCollection", features });
  };

  return {
    map,
    ready,
    geolocate,
    async showStops(s: Stops, metroRoutes: Set<number> = new Set()) {
      const features: Feature[] = [];
      for (let i = 0; i < s.id.length; i++) {
        features.push({ type: "Feature", geometry: { type: "Point", coordinates: [s.lon[i], s.lat[i]] },
          properties: { stop: i, name: s.name[i], metro: metroRoutes.size > 0 && s.routes[i].some(r => metroRoutes.has(r)) } });
      }
      await set("stops", features);
    },
    route: (features: Feature[]) => set("route", features),
    /** Vehicles to draw; lineOnly when they are those of one selected line, shown then at every zoom. */
    async vehicles(features: Feature[], lineOnly = false) {
      await set("vehicles", features);
      map.setLayerZoomRange("vehicles-icon", lineOnly ? 0 : VEHICLES_MIN_ZOOM, 24);
    },
    fit(points: [number, number][], maxZoom = 15) {
      if (!points.length) return;
      const lons = points.map(p => p[0]), lats = points.map(p => p[1]);
      const bounds: LngLatBoundsLike = [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
      map.fitBounds(bounds, { maxZoom, duration: 600, padding: visiblePadding() });
    },
  };
}

export type AppMap = ReturnType<typeof createMap>;
