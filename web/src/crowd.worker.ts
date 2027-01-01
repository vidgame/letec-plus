// The choice of the vehicles drawn from afar (crowd.ts), off the main thread: with thousands of them at rush hour, it
// would hold the map back for a second on a slow phone.
import { drawnFrom, type Crowded } from "./crowd.ts";

export interface CrowdRequest { id: number; list: Crowded[]; before: ReadonlyMap<string, number> }
export interface CrowdAnswer { id: number; from: Map<string, number> }

self.onmessage = (event: MessageEvent<CrowdRequest>) => {
  const { id, list, before } = event.data;
  postMessage({ id, from: drawnFrom(list, before) } satisfies CrowdAnswer);
};
