// Stand-in for the map while its library, by far the largest file, is still on its way: departures, lines and journeys
// show without waiting for it. What the views ask it to draw is kept, and drawn once the map is there.
import type { AppMap } from "./map.ts";
import { toast } from "./toast.ts";

/** The order matters: the view is framed last. */
const DRAWN = ["pin", "route", "me", "vehicles", "fit"] as const;

/** The stand-in, and what hands its drawings over to the map. */
export function lateMap(): { map: AppMap; handOver: (real: AppMap) => void } {
  const last = new Map<string, unknown[]>();
  const keep = (name: string) => async (...args: unknown[]) => { last.set(name, args); };
  const map = {
    // Zoom 0: no vehicle and no delay is asked for a map that is not there. No centre: "Arrêts proches" waits for the map.
    map: { getZoom: () => 0 }, toast,
    // The map starts in the style chosen in the settings.
    detailed: () => {},
    ...Object.fromEntries(DRAWN.map(name => [name, keep(name)])),
  } as unknown as AppMap;
  return {
    map,
    handOver(real) {
      for (const name of DRAWN) {
        const args = last.get(name);
        if (args) (real[name] as (...args: unknown[]) => unknown)(...args);
      }
    },
  };
}
