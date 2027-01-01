// Whose timetables the app shows, as their licence (CC BY 4.0) asks.
import { chosenNetworks } from "./files.ts";

const SOURCES: Record<string, string> = { tec: "LETEC", stib: "STIB-MIVB", delijn: "De Lijn" };
export const sources = () => Object.keys(SOURCES).filter(id => chosenNetworks().includes(id)).map(id => SOURCES[id]).join(", ");
