// Stand-in for the map when it cannot be shown: no WebGL2 (old devices, hardware acceleration turned off, some
// privacy settings), or the map library did not download. Search, departures, lines, journeys and tracking work the
// same; only the drawing is missing. "Arrêts à proximité" follows the user's position instead of the map centre.
import { tr } from "./i18n.ts";
import type { AppMap } from "./map.ts";
import { toast } from "./toast.ts";

type Listener = () => void;

export type MapProblem = "webgl" | "download";

export function noMap(container: HTMLElement, problem: MapProblem): AppMap {
  document.body.classList.add("no-map");
  container.innerHTML = `<div class="no-map-note" role="note"><b>${tr("Carte indisponible")}</b><span>${problem === "webgl"
    ? tr("Ce navigateur ne peut pas afficher la carte (WebGL2 désactivé ou non pris en charge).")
    : tr("La carte n’a pas pu être téléchargée. Elle reviendra au prochain chargement avec une connexion.")}
    ${tr("Recherche, horaires, itinéraires et suivi fonctionnent normalement.")}</span></div>`;
  // Charleroi: the "nearby" list needs a centre until the user shares a position.
  let center = { lat: 50.4108, lng: 4.4446 };
  const moved = new Set<Listener>();
  const map = {
    on: (_event: "moveend", listener: Listener) => { moved.add(listener); },
    once: () => {},
    off: (_event: "moveend", listener: Listener) => { moved.delete(listener); },
    getZoom: () => 15,
    getCenter: () => center,
    flyTo: ({ center: [lng, lat] }: { center: [number, number] }) => {
      center = { lat, lng };
      for (const listener of [...moved]) listener();
    },
  };
  const nothing = async () => {};
  return {
    map, ready: Promise.resolve(), geolocate: undefined, toast,
    showStops: nothing, route: nothing, me: nothing, vehicles: nothing,
    pin: () => {}, detailed: () => {}, fit: () => {},
  } as unknown as AppMap;
}
