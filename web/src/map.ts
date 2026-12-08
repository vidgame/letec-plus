// MapLibre map: OpenFreeMap tiles (free, no key), served stops, live vehicles and the selected trip or journey.
import { AttributionControl, GeolocateControl, Map as MapLibreMap, NavigationControl, setWorkerUrl, type GeoJSONSource, type LngLatBoundsLike, type MapLayerMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre looks for its worker next to its own file; once bundled it has to be told where Vite put it.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

setWorkerUrl(workerUrl);
import type { Stops } from "./data.ts";

// Android app colours (res/values/colors.xml): transit_primary and explorer_forest.
const DARK = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
const PRIMARY = DARK ? "#8fa6ff" : "#3154c9";
const NAVY = "#292f40";
// On the dark base map, vehicles are light discs with dark numbers (navy would vanish).
const VEHICLE = DARK ? "#dfe4f0" : NAVY;
const VEHICLE_TEXT = DARK ? "#121620" : "#ffffff";

/** A remembered value, or null when storage is blocked, empty or holds something unreadable. */
function stored<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") as T | null; } catch { return null; }
}

export type Feature = GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>;
const empty = (): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features: [] });

export interface MapHandlers {
  stop(stop: number): void;
  vehicle(id: string): void;
}

/** The TEC network: Wallonia and the lines that reach Brussels, Lille and Luxembourg. */
const WALLONIA: LngLatBoundsLike = [[2.85, 49.5], [6.4, 50.8]];

export const isWide = () => window.innerWidth >= 800;

/** Room the floating search, shortcuts and panel take over the map, so fitted things land in the free part. */
function visiblePadding() {
  const margin = 30;
  const top = (document.getElementById("chips")?.getBoundingClientRect().bottom ?? 0) + margin;
  const panelBox = document.getElementById("panel");
  const panel = panelBox && getComputedStyle(panelBox).display !== "none" ? panelBox.getBoundingClientRect() : null;
  if (isWide()) return { top, bottom: margin, right: margin + 50, left: Math.max(0, panel?.right ?? 0) + margin };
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
  // As in Google Maps: zoom and "my position" bottom right on a computer; on a phone (pinch to zoom) only "my
  // position", top right under the shortcuts, since the sheet covers the bottom.
  const corner = isWide() ? "bottom-right" : "top-right";
  // Bottom corners stack upwards: credits at the very bottom, then zoom, then "my position" on top.
  const attribution = new AttributionControl({ compact: true, customAttribution: "Horaires : LETEC – Open Data (CC BY 4.0)" });
  const geolocate = new GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true });
  if (isWide()) {
    map.addControl(attribution, corner);
    map.addControl(new NavigationControl({ showCompass: false }), corner);
    map.addControl(geolocate, corner);
  } else {
    map.addControl(geolocate, corner);
    map.addControl(attribution, corner);
  }

  // "Véhicules" chip: live vehicles can be hidden to read the map. Remembered per browser.
  let showVehicles = stored<boolean>("letec.vehicles") !== false;
  const applyVehicles = () => {
    toggle.setAttribute("aria-pressed", String(showVehicles));
    toggle.title = showVehicles ? "Masquer les véhicules en direct" : "Afficher les véhicules en direct";
    for (const id of ["vehicles", "vehicles-label", "vehicles-label-selected"]) {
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
      id: "stops", type: "circle", source: "stops", minzoom: 13,
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 2.5, 17, 7],
        "circle-color": "#ffffff", "circle-stroke-color": NAVY, "circle-stroke-width": 1.5,
      },
    });
    map.addLayer({
      id: "stops-label", type: "symbol", source: "stops", minzoom: 16,
      layout: { "text-field": ["get", "name"], "text-size": 11, "text-offset": [0, 1.1], "text-anchor": "top", "text-font": ["Noto Sans Regular"] },
      paint: { "text-color": NAVY, "text-halo-color": "#ffffff", "text-halo-width": 1.5 },
    });
    map.addLayer({
      id: "route-stops", type: "circle", source: "route", filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, ["case", ["get", "main"], 7, 2.5], 16, ["case", ["get", "main"], 7, 4.5]],
        "circle-color": "#ffffff", "circle-stroke-color": PRIMARY, "circle-stroke-width": ["case", ["get", "main"], 4, 2],
      },
    });
    // Vehicles: small dots when zoomed out, numbered discs only once there is room for them.
    // Numbers that would collide are hidden (the dot stays); the selected vehicle is always drawn and on top.
    map.addLayer({
      id: "vehicles", type: "circle", source: "vehicles",
      layout: { "circle-sort-key": ["case", ["get", "selected"], 2, ["get", "faded"], 0, 1] },
      paint: {
        // Zoom must be the outermost expression in MapLibre: the selected vehicle is chosen at each stop.
        "circle-radius": ["interpolate", ["linear"], ["zoom"],
          8, ["case", ["get", "selected"], 9, 2.5], 12, ["case", ["get", "selected"], 11, 4],
          13.5, ["case", ["get", "selected"], 13, 9], 16, ["case", ["get", "selected"], 14, 11]],
        "circle-color": ["case", ["get", "selected"], PRIMARY, VEHICLE],
        "circle-stroke-color": VEHICLE_TEXT,
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 8, ["case", ["get", "selected"], 3, 0.8], 13.5, ["case", ["get", "selected"], 3, 2]],
        "circle-opacity": ["case", ["get", "faded"], 0.35, 1],
        "circle-stroke-opacity": ["case", ["get", "faded"], 0.35, 1],
      },
    });
    map.addLayer({
      id: "vehicles-label", type: "symbol", source: "vehicles", minzoom: 13.5,
      filter: ["!", ["get", "selected"]],
      layout: {
        "text-field": ["get", "line"], "text-font": ["Noto Sans Bold"], "text-size": 10, "text-padding": 1,
        "symbol-sort-key": ["case", ["get", "faded"], 1, 0],
      },
      paint: { "text-color": VEHICLE_TEXT, "text-opacity": ["case", ["get", "faded"], 0.35, 1] },
    });
    map.addLayer({
      id: "vehicles-label-selected", type: "symbol", source: "vehicles", filter: ["get", "selected"],
      layout: { "text-field": ["get", "line"], "text-font": ["Noto Sans Bold"], "text-size": 12, "text-allow-overlap": true, "text-ignore-placement": true },
      paint: { "text-color": DARK ? "#0d1530" : "#ffffff" },
    });
    for (const layer of ["stops", "route-stops"]) {
      map.on("click", layer, (e: MapLayerMouseEvent) => { const f = e.features?.[0]; if (f) handlers.stop(Number(f.properties.stop)); });
      map.on("mouseenter", layer, () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", layer, () => { map.getCanvas().style.cursor = ""; });
    }
    applyVehicles();
    map.on("click", "vehicles", (e: MapLayerMouseEvent) => { const f = e.features?.[0]; if (f) handlers.vehicle(String(f.properties.id)); });
    map.on("mouseenter", "vehicles", () => { map.getCanvas().style.cursor = "pointer"; });
    map.on("mouseleave", "vehicles", () => { map.getCanvas().style.cursor = ""; });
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
    async showStops(s: Stops) {
      const features: Feature[] = [];
      for (let i = 0; i < s.id.length; i++) {
        features.push({ type: "Feature", geometry: { type: "Point", coordinates: [s.lon[i], s.lat[i]] }, properties: { stop: i, name: s.name[i] } });
      }
      await set("stops", features);
    },
    route: (features: Feature[]) => set("route", features),
    vehicles: (features: Feature[]) => set("vehicles", features),
    fit(points: [number, number][], maxZoom = 15) {
      if (!points.length) return;
      const lons = points.map(p => p[0]), lats = points.map(p => p[1]);
      const bounds: LngLatBoundsLike = [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
      map.fitBounds(bounds, { maxZoom, duration: 600, padding: visiblePadding() });
    },
  };
}

export type AppMap = ReturnType<typeof createMap>;
