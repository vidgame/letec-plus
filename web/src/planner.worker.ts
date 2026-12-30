// Journey search off the main thread: the page stays fluid while a few hundred timetables are combined.
// Journeys travel back as SavedJourney (indexes and ids), rebuilt on the page from its own timetables.
import { setDataBase, version } from "./data.ts";
import type { LiveAnswers } from "./ontime.ts";
import { plan, planArriving, saveJourney, type Place } from "./planner.ts";

export interface PlanRequest { id: number; base: string; networks: string[]; arrive: boolean; from: Place; to: Place; date: string; minutes: number; live?: LiveAnswers }

let shown = "";
self.onmessage = async (event: MessageEvent<PlanRequest>) => {
  const { id, arrive, from, to, date, minutes, live } = event.data;
  const { base, networks } = event.data, asked = `${base} ${networks}`;
  if (asked !== shown) { shown = asked; setDataBase(base, networks); }
  try {
    const onProgress = (lines: number) => postMessage({ id, progress: lines });
    const list = await (arrive ? planArriving : plan)(from, to, date, minutes, { onProgress, live });
    const { v } = await version();
    postMessage({ id, journeys: list.map(j => saveJourney(j, v)) });
  } catch (error) {
    postMessage({ id, error: String(error) });
  }
};
