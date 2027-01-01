// Journey search off the main thread: the page stays fluid while a few hundred timetables are combined.
// Journeys travel back as SavedJourney (indexes and ids), rebuilt on the page from its own timetables.
import { setDataBase, useNetworks, version } from "./data.ts";
import { plan, planArriving, saveJourney, type Place } from "./planner.ts";

export interface PlanRequest { id: number; base: string; networks: readonly string[]; arrive: boolean; from: Place; to: Place; date: string; minutes: number }

let base = "";
self.onmessage = async (event: MessageEvent<PlanRequest>) => {
  const { id, arrive, from, to, date, minutes } = event.data;
  if (event.data.base !== base) { base = event.data.base; useNetworks(event.data.networks); setDataBase(base); }
  try {
    const onProgress = (lines: number) => postMessage({ id, progress: lines });
    const list = await (arrive ? planArriving : plan)(from, to, date, minutes, { onProgress });
    const { v } = await version();
    postMessage({ id, journeys: list.map(j => saveJourney(j, v)) });
  } catch (error) {
    postMessage({ id, error: String(error) });
  }
};
