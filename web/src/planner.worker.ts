// Journey search off the main thread: the page stays fluid while a few hundred timetables are combined.
// Journeys travel back as SavedJourney (indexes and ids), rebuilt on the page from its own timetables.
import { setDataBase, stops, version } from "./data.ts";
import { setNeighbour } from "./files.ts";
import type { LiveAnswers } from "./ontime.ts";
import { bringLines, plan, planArriving, saveJourney, type Place } from "./planner.ts";

/** Where the timetables are. Sent before any search, to be ready for it; then with its two ends, for its lines to come while
 *  the page waits for the live data. */
export interface PlannerFiles { base: string; networks: string[]; lines?: [Place, Place] }
/** The page's answer to `need`. */
export interface PageParts { need: number; parts: [string, string][] }
export interface PlanRequest extends PlannerFiles { id: number; arrive: boolean; from: Place; to: Place; date: string; minutes: number; live?: LiveAnswers }

let shown = "", needs = 0;
const waiting = new Map<number, (parts: [string, string][]) => void>();
setNeighbour((network, hashes) => new Promise(resolve => {
  waiting.set(++needs, resolve);
  postMessage({ need: needs, network, hashes });
}));
self.onmessage = async (event: MessageEvent<PlanRequest | PlannerFiles | PageParts>) => {
  if ("need" in event.data) { waiting.get(event.data.need)?.(event.data.parts); waiting.delete(event.data.need); return; }
  const { base, networks } = event.data, asked = `${base} ${networks}`;
  if (asked !== shown) { shown = asked; setDataBase(base, networks); }
  // A failure is not kept: the search asks again, and says so.
  if (!("id" in event.data)) { (event.data.lines ? bringLines(...event.data.lines) : stops()).catch(() => {}); return; }
  const { id, arrive, from, to, date, minutes, live } = event.data;
  try {
    const onProgress = (lines: number) => postMessage({ id, progress: lines });
    const list = await (arrive ? planArriving : plan)(from, to, date, minutes, { onProgress, live });
    const { v } = await version();
    postMessage({ id, journeys: list.map(j => saveJourney(j, v)) });
  } catch (error) {
    postMessage({ id, error: String(error) });
  }
};
