// Android app colours (res/values/colors.xml), shared by the map and the lists without loading the map library.
export const NAVY = "#292f40"; // explorer_forest: buses
export const METRO = "#6040a8"; // journey_metro: the Charleroi metro
export const TRAM = "#00796b"; // the Liège tram

const DARK = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
/** The line drawn on the map for a line or a trip, as on the phone: navy for buses, purple for the metro, green for the tram. */
export const ROUTE_LINE = DARK ? "#c9d2ea" : NAVY;
export const METRO_LINE = DARK ? "#b49bea" : METRO;
export const TRAM_LINE = DARK ? "#4fd1bd" : TRAM;
// The other networks have a colour of their own, whatever the vehicle, and a shape of their own on the map.
const STIB = "#b8470b", STIB_LINE = DARK ? "#ff9a5c" : STIB, LIJN = "#ffd500", LIJN_LINE = DARK ? "#ffd500" : "#8a6d00";
export const LIJN_INK = "#1d1d1b";
export const vehicleColour = (net: string, kind: "bus" | "tram" | "metro") => net === "stib" ? STIB : net === "delijn" ? LIJN : { metro: METRO, tram: TRAM, bus: NAVY }[kind];
/** The colour of a line on the map; none for a TEC bus (ROUTE_LINE). */
export const routeColour = (net: string, kind: "bus" | "tram" | "metro") => net === "stib" ? STIB_LINE : net === "delijn" ? LIJN_LINE : { metro: METRO_LINE, tram: TRAM_LINE, bus: undefined }[kind];
/** One colour per leg of a journey (map and step list), readable on the light and the dark map. */
export const LEG_COLORS = DARK ? ["#8fa6ff", "#ffa94d", "#69db7c", "#da77f2", "#4dd4e0"] : ["#3154c9", "#d9480f", "#2b8a3e", "#9c36b5", "#0b7285"];
export const legColor = (i: number) => LEG_COLORS[i % LEG_COLORS.length];
/** The same colours as classes for the lists (.leg-0 … .leg-4 in styles.css): the CSP forbids style attributes. */
export const legClass = (i: number) => `leg-${i % LEG_COLORS.length}`;
