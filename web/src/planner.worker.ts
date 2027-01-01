// Journey search off the main thread: the page stays fluid while a few hundred timetables are combined.
// Journeys travel back as SavedJourney (indexes and ids), rebuilt on the page from its own timetables.
import { setDataBase, stops, version } from "./data.ts";
import type { LiveAnswers } from "./ontime.ts";
import { plan, planArriving, saveJourney, type Place } from "./planner.ts";

/** Where the timetables are. Sent alone, before any search: to be ready for it. */
export interface PlannerFiles { base: string; networks: string[] }
export interface PlanRequest extends PlannerFiles { id: number; arrive: boolean; from: Place; to: Place; date: string; minutes: number; live?: LiveAnswers }

let shown = "";
self.onmessage = async (event: MessageEvent<PlanRequest | PlannerFiles>) => {
  const { base, networks } = event.data, asked = `${base} ${networks}`;
  if (asked !== shown) { shown = asked; setDataBase(base, networks); }
  // A failure is not kept: the search asks again, and says so.
  if (!("id" in event.data)) { stops().catch(() => {}); return; }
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
