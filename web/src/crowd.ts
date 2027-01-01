// Which vehicles the map draws from afar, where hundreds would pile up. Left to the map, that choice changed at every
// step of a zoom: other buses came up beside those that left, and seemed to jump. Here it is made once: a vehicle
// drawn at some zoom stays at every closer one, and the others only add to it.

export interface Crowded {
  id: string; lat: number; lon: number;
  /** who comes first when room is short, whatever the line: see tierOf */
  tier: number;
  /** the number under the icon, which takes room too */
  line: string;
  /** how many trips its line runs that day: the busiest lines come first */
  trips: number;
}

/** The metro and the tram always come first (0, then 1 for a tram placed from the timetable), then the buses: live (2),
 *  then estimated (3). An estimated metro counts as a live one: many of them send no position. */
export const tierOf = (kind: "bus" | "tram" | "metro", estimated: boolean) =>
  kind === "metro" ? 0 : (kind === "tram" ? 0 : 2) + Number(estimated);

/** From this zoom (a town), all are drawn, one over the other if need be. */
export const ALL_ZOOM = 13;
/** From this zoom, the minutes late show under the numbers: as soon as every vehicle is drawn. Farther out, they would fill
 *  the map, and the times of the trips are not asked for. */
export const NEAR_ZOOM = ALL_ZOOM;
/** The zooms where more come out: often enough that room does not stay empty for long, each being a layer on the map. */
export const ZOOMS = Array.from({ length: 20 }, (_, i) => 8 + i / 4);

/** Lines that run about as often count the same (each step is twice as many trips), so that who was drawn stays. */
const weight = (v: Crowded) => Math.round(Math.log2(1 + v.trips));
/** Two that were drawn already may come this much closer before one of them leaves. */
const KEPT = 0.6;

/** Pixels, as map.ts draws them: the width of an icon, and the height it takes with its number. */
const iconWidth = (zoom: number) => zoom < 11 ? 19.6 + (zoom - 8) * 2.33 : 26.6 + (zoom - 11) * 1.8;
export function roomFor(a: Pick<Crowded, "line">, b: Pick<Crowded, "line">, zoom: number): [number, number] {
  const icon = iconWidth(zoom), width = (v: Pick<Crowded, "line">) => Math.max(icon, v.line.length * 6.8);
  return [(width(a) + width(b)) / 2 + 3, icon / 2 + 23 + (zoom - 8) * 2];
}

interface Spot { v: Crowded; x: number; y: number }
/** Side of the squares neighbours are looked for in: more than the room of any two. */
const CELL = 64;
class Grid {
  private readonly cells = new Map<string, Spot[]>();
  private readonly world: number;
  constructor(world: number) { this.world = world; }
  add(s: Spot) {
    const key = `${Math.floor(s.x * this.world / CELL)},${Math.floor(s.y * this.world / CELL)}`;
    const cell = this.cells.get(key);
    if (cell) cell.push(s); else this.cells.set(key, [s]);
  }
  /** Whether any vehicle around satisfies `hit`, given how far it is in pixels. */
  some(s: Spot, hit: (other: Spot, dx: number, dy: number) => boolean): boolean {
    const x = Math.floor(s.x * this.world / CELL), y = Math.floor(s.y * this.world / CELL);
    for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) {
      if (this.cells.get(`${i},${j}`)?.some(o => hit(o, Math.abs(o.x - s.x) * this.world, Math.abs(o.y - s.y) * this.world))) return true;
    }
    return false;
  }
}

/** The zoom each vehicle is drawn from. `before`: the last answer, so that the choice stays while they move. */
export function drawnFrom(list: Crowded[], before: ReadonlyMap<string, number> = new Map()): Map<string, number> {
  const rank = (v: Crowded) => before.get(v.id) ?? ALL_ZOOM;
  const spots = list.map(v => ({ v, x: (v.lon + 180) / 360, y: 0.5 - Math.asinh(Math.tan(v.lat * Math.PI / 180)) / (2 * Math.PI) }));
  const from = new Map<string, number>();
  const touches = (a: Spot, b: Spot, dx: number, dy: number, zoom: number, share: number) => {
    const [width, height] = roomFor(a.v, b.v, zoom);
    return dx < width * share && dy < height * share;
  };
  const fill = (some: Spot[], refused: (s: Spot, zoom: number) => boolean) => {
    for (const zoom of ZOOMS) {
      // The busiest lines first. Those drawn already count for a step more: only a line that is clearly busier takes
      // their room. The id settles the rest, whatever order they come in.
      const score = (v: Crowded) => weight(v) + Number(rank(v) <= zoom);
      const grid = new Grid(512 * 2 ** zoom), waiting: Spot[] = [];
      for (const s of some) if (from.has(s.v.id)) grid.add(s); else waiting.push(s);
      waiting.sort((a, b) => score(b.v) - score(a.v) || rank(a.v) - rank(b.v) || (a.v.id < b.v.id ? -1 : 1));
      for (const s of waiting) {
        const share = rank(s.v) <= zoom ? KEPT : 1;
        if (grid.some(s, (o, dx, dy) => touches(s, o, dx, dy, zoom, share)) || refused(s, zoom)) continue;
        from.set(s.v.id, zoom);
        grid.add(s);
      }
    }
    for (const s of some) if (!from.has(s.v.id)) from.set(s.v.id, ALL_ZOOM);
  };
  // One tier after the other, each in the room left. They never take that of a tier before: neither here, nor closer
  // in, where more of those come out, and they do not cover the dot of one that waits.
  const grids = new Map(ZOOMS.map(zoom => [zoom, new Grid(512 * 2 ** zoom)]));
  for (const tier of [...new Set(list.map(v => v.tier))].sort((a, b) => a - b)) {
    const some = spots.filter(s => s.v.tier === tier);
    fill(some, (s, zoom) => grids.get(zoom)!.some(s, (o, dx, dy) => {
      const its = from.get(o.v.id)!;
      if (its <= zoom) return touches(s, o, dx, dy, zoom, 1);
      const closer = 2 ** (its - zoom);
      return Math.hypot(dx, dy) < iconWidth(zoom) / 2 + 4 || its < ALL_ZOOM && touches(s, o, dx * closer, dy * closer, its, 1);
    }));
    for (const grid of grids.values()) for (const s of some) grid.add(s);
  }
  return from;
}

/** How long a choice holds for the same vehicles: a little less than the time between two drawings (10 s, main.ts). */
export const CHOICE_MS = 9000;
export type Choose = (list: Crowded[], before: ReadonlyMap<string, number>) => Map<string, number> | Promise<Map<string, number>>;
/** Keeps the last choice. Moving the map draws the vehicles again, for their minutes late, but changes nothing to who has
 *  room: it is only made again for a vehicle not seen yet, one that became live or estimated, or once they have moved. */
export function keptChoice(choose: Choose, now = () => performance.now()): (list: Crowded[]) => Promise<ReadonlyMap<string, number>> {
  let from = new Map<string, number>(), tiers = new Map<string, number>(), at = -Infinity;
  return async list => {
    const asked = now();
    if (asked - at < CHOICE_MS && list.every(v => tiers.get(v.id) === v.tier)) return from;
    const made = await choose(list, from);
    from = made; tiers = new Map(list.map(v => [v.id, v.tier])); at = asked;
    return made;
  };
}
