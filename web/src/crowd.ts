// Which vehicles the map draws from afar, where hundreds would pile up. Left to the map, that choice changed at every
// step of a zoom: other buses came up beside those that left, and seemed to jump. Here it is made once: a vehicle
// drawn at some zoom stays at every closer one, and the others only add to it.

export interface Crowded { id: string; lat: number; lon: number; live: boolean }

/** From this zoom (a town), all are drawn, one over the other if need be. */
export const ALL_ZOOM = 13;
const FAR_ZOOM = 8;
/** Room of an icon and its number, in pixels. Two that were drawn already may come closer before one of them leaves. */
const ROOM = 44, ROOM_KEPT = 26;

/** The zoom each vehicle is drawn from. `before`: the last answer, so that the choice stays while they move. */
export function drawnFrom(list: Crowded[], before: ReadonlyMap<string, number> = new Map()): Map<string, number> {
  const rank = (v: Crowded) => before.get(v.id) ?? ALL_ZOOM;
  // Live positions first, then those drawn already; the id settles the rest, whatever order they come in.
  const order = list.map(v => ({ v, x: (v.lon + 180) / 360, y: 0.5 - Math.asinh(Math.tan(v.lat * Math.PI / 180)) / (2 * Math.PI) }))
    .sort((a, b) => Number(b.v.live) - Number(a.v.live) || rank(a.v) - rank(b.v) || (a.v.id < b.v.id ? -1 : 1));
  const from = new Map<string, number>();
  for (let zoom = FAR_ZOOM; zoom < ALL_ZOOM; zoom++) {
    const world = 512 * 2 ** zoom;
    const cells = new Map<string, [number, number][]>();
    const place = (x: number, y: number) => {
      const key = `${Math.floor(x / ROOM)},${Math.floor(y / ROOM)}`;
      cells.get(key)?.push([x, y]) ?? cells.set(key, [[x, y]]);
    };
    const free = (x: number, y: number, room: number) => {
      const cx = Math.floor(x / ROOM), cy = Math.floor(y / ROOM);
      for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) {
        if (cells.get(`${i},${j}`)?.some(([a, b]) => Math.hypot(a - x, b - y) < room)) return false;
      }
      return true;
    };
    for (const { v, x, y } of order) if (from.has(v.id)) place(x * world, y * world);
    for (const { v, x, y } of order) {
      if (from.has(v.id) || !free(x * world, y * world, rank(v) <= zoom ? ROOM_KEPT : ROOM)) continue;
      from.set(v.id, zoom);
      place(x * world, y * world);
    }
  }
  for (const v of list) if (!from.has(v.id)) from.set(v.id, ALL_ZOOM);
  return from;
}
