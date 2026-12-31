// Android app colours (res/values/colors.xml), shared by the map and the lists without loading the map library.
export const NAVY = "#292f40"; // explorer_forest: buses
export const METRO = "#6040a8"; // journey_metro: the Charleroi metro
export const TRAM = "#00796b"; // every tram

const DARK = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
/** The line drawn on the map for a line or a trip, as on the phone: navy for buses, purple for the metro, green for the tram. */
export const ROUTE_LINE = DARK ? "#c9d2ea" : NAVY;
export const METRO_LINE = DARK ? "#b49bea" : METRO;
export const TRAM_LINE = DARK ? "#4fd1bd" : TRAM;
// The buses of the other networks have a colour of their own; all their vehicles have a shape of their own on the map.
const STIB = "#b8470b", STIB_LINE = DARK ? "#ff9a5c" : STIB, LIJN = "#ffd500", LIJN_LINE = DARK ? "#ffd500" : "#8a6d00";
export const LIJN_INK = "#1d1d1b";
export type VehicleKind = "bus" | "tram" | "metro";

// What tells a metro or a tram from a bus, whatever the network: a plate with a white M on blue, or a white tram on green.
// The colour beside it says which line (the STIB's metro) or whose it is.
export const M_GLYPH = "M4,20V4h4.2L12,12.4 15.8,4H20v16h-3.7V10.8L13.2,17.4h-2.4L7.7,10.8V20z";
export const TRAM_GLYPH = "M19,16.94V8.5c0,-2.79 -2.61,-3.4 -6.01,-3.49l0.76,-1.51H17V2H7v1.5h4.75l-0.76,1.52C7.86,5.11 5,5.73 5,8.5v8.44c0,1.45 1.19,2.66 2.59,2.97L6,21.5v0.5h2.23l2,-2H14l2,2h2v-0.5L16.5,20h-0.08c1.69,0 2.58,-1.37 2.58,-3.06zM12,18.5c-0.83,0 -1.5,-0.67 -1.5,-1.5s0.67,-1.5 1.5,-1.5 1.5,0.67 1.5,1.5 -0.67,1.5 -1.5,1.5zM17,14H7V9h10v5z";
export const METRO_SIGN = "#123a8c";

/** The four metro lines of Brussels in the colours of its stations ("own", with the ink readable on it), and as drawn on a
 *  white or dark map ("line"). The trams have official colours too, but several share one: they stay green. */
export const STIB_METRO: Record<string, { own: string; ink: string; line: string }> = {
  1: { own: "#b5378c", ink: "#ffffff", line: DARK ? "#e27bc0" : "#b5378c" },
  2: { own: "#ed6c23", ink: LIJN_INK, line: DARK ? "#ff8a47" : "#e05f16" },
  5: { own: "#f6a90b", ink: LIJN_INK, line: DARK ? "#f6a90b" : "#cc8a00" },
  6: { own: "#0066a3", ink: "#ffffff", line: DARK ? "#4fb0e8" : "#0066a3" },
};
const metroLine = (net: string, kind: VehicleKind, short = "") => net === "stib" && kind === "metro" ? STIB_METRO[short] : undefined;
export const vehicleColour = (net: string, kind: VehicleKind, short?: string) =>
  metroLine(net, kind, short)?.own ?? (kind === "tram" ? TRAM : net === "stib" ? STIB : net === "delijn" ? LIJN : kind === "metro" ? METRO : NAVY);
/** The name of a vehicle's image on the map (map.ts), and the class of a badge (styles.css): the line only for the STIB's metro. */
export const lineLook = (net: string, kind: VehicleKind, short?: string) => `${net}-${kind}${metroLine(net, kind, short) ? `-${short}` : ""}`;
/** The colour of a line on the map; none for a TEC bus (ROUTE_LINE). */
export const routeColour = (net: string, kind: VehicleKind, short?: string) =>
  metroLine(net, kind, short)?.line ?? (kind === "tram" ? TRAM_LINE : net === "stib" ? STIB_LINE : net === "delijn" ? LIJN_LINE : kind === "metro" ? METRO_LINE : undefined);
/** One colour per leg of a journey (map and step list), readable on the light and the dark map. */
export const LEG_COLORS = DARK ? ["#8fa6ff", "#ffa94d", "#69db7c", "#da77f2", "#4dd4e0"] : ["#3154c9", "#d9480f", "#2b8a3e", "#9c36b5", "#0b7285"];
export const legColor = (i: number) => LEG_COLORS[i % LEG_COLORS.length];
/** The same colours as classes for the lists (.leg-0 … .leg-4 in styles.css): the CSP forbids style attributes. */
export const legClass = (i: number) => `leg-${i % LEG_COLORS.length}`;
