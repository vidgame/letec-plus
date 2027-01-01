// Whose timetables the app shows, as their licence (CC BY 4.0) asks.
import { addedNetworks } from "./files.ts";

const SOURCES: Record<string, string> = { stib: "STIB-MIVB", delijn: "De Lijn" };
export const sources = () => ["LETEC", ...addedNetworks().map(id => SOURCES[id] ?? id)].join(", ");
