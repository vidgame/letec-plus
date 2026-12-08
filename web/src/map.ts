// MapLibre map: OpenFreeMap tiles (free, no key), served stops, live vehicles and the selected trip or journey.
import { GeolocateControl, Map as MapLibreMap, NavigationControl, setWorkerUrl, type GeoJSONSource, type LngLatBoundsLike, type MapLayerMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre looks for its worker next to its own file; once bundled it has to be told where Vite put it.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

setWorkerUrl(workerUrl);
import type { Stops } from "./data.ts";

export type Feature = GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>;
const empty = (): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features: [] });

export interface MapHandlers {
  stop(stop: number): void;
  vehicle(id: string): void;
}

export function createMap(container: HTMLElement, handlers: MapHandlers) {
  const saved = JSON.parse(localStorage.getItem("letec.view") ?? "null") as { c: [number, number]; z: number } | null;
  const map = new MapLibreMap({
    container,
    style: "https://tiles.openfreemap.org/styles/liberty",
    center: saved?.c ?? [4.6, 50.45],
    zoom: saved?.z ?? 8,
    attributionControl: { compact: true, customAttribution: "Horaires : LETEC – Open Data (CC BY 4.0)" },
  });
  map.addControl(new NavigationControl({ showCompass: false }), "top-right");
  const geolocate = new GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true });
  map.addControl(geolocate, "top-right");
  map.on("moveend", () => {
    const c = map.getCenter();
    localStorage.setItem("letec.view", JSON.stringify({ c: [c.lng, c.lat], z: map.getZoom() }));
  });

  const ready = new Promise<void>(resolve => map.on("load", () => {
    map.addSource("stops", { type: "geojson", data: empty() });
    map.addSource("route", { type: "geojson", data: empty() });
    map.addSource("vehicles", { type: "geojson", data: empty() });
    // Most TEC lines share the same yellow: a dark casing keeps the selected route readable over yellow roads.
    map.addLayer({
      id: "route-casing", type: "line", source: "route", filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#1f2a44", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 5, 16, 9] },
    });
    map.addLayer({
      id: "route-line", type: "line", source: "route", filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3, 16, 6] },
    });
    map.addLayer({
      id: "stops", type: "circle", source: "stops", minzoom: 13,
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 2.5, 17, 7],
        "circle-color": "#ffffff", "circle-stroke-color": "#1f2a44", "circle-stroke-width": 1.5,
      },
    });
    map.addLayer({
      id: "stops-label", type: "symbol", source: "stops", minzoom: 16,
      layout: { "text-field": ["get", "name"], "text-size": 11, "text-offset": [0, 1.1], "text-anchor": "top", "text-font": ["Noto Sans Regular"] },
      paint: { "text-color": "#1f2a44", "text-halo-color": "#ffffff", "text-halo-width": 1.5 },
    });
    map.addLayer({
      id: "route-stops", type: "circle", source: "route", filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, ["case", ["get", "main"], 7, 2.5], 16, ["case", ["get", "main"], 7, 4.5]],
        "circle-color": "#ffffff", "circle-stroke-color": "#1f2a44", "circle-stroke-width": ["case", ["get", "main"], 3, 1.5],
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
        "circle-color": ["get", "color"],
        "circle-stroke-color": ["case", ["get", "selected"], "#e5005a", "#1f2a44"],
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 8, ["case", ["get", "selected"], 3, 0.5], 13.5, ["case", ["get", "selected"], 3, 1.5]],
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
      paint: { "text-color": ["get", "text"], "text-opacity": ["case", ["get", "faded"], 0.35, 1] },
    });
    map.addLayer({
      id: "vehicles-label-selected", type: "symbol", source: "vehicles", filter: ["get", "selected"],
      layout: { "text-field": ["get", "line"], "text-font": ["Noto Sans Bold"], "text-size": 12, "text-allow-overlap": true, "text-ignore-placement": true },
      paint: { "text-color": ["get", "text"] },
    });
    for (const layer of ["stops", "route-stops"]) {
      map.on("click", layer, (e: MapLayerMouseEvent) => { const f = e.features?.[0]; if (f) handlers.stop(Number(f.properties.stop)); });
      map.on("mouseenter", layer, () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", layer, () => { map.getCanvas().style.cursor = ""; });
    }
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
      const wide = window.innerWidth >= 800;
      map.fitBounds(bounds, {
        maxZoom, duration: 600,
        padding: wide ? { top: 60, bottom: 60, left: 460, right: 60 } : { top: 60, bottom: window.innerHeight * 0.5, left: 40, right: 40 },
      });
    },
  };
}

export type AppMap = ReturnType<typeof createMap>;
