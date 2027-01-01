// TEC times are Belgian local times. The browser may be elsewhere, so every clock read goes through Europe/Brussels.
export const ZONE = "Europe/Brussels";

const parts = new Intl.DateTimeFormat("en-CA", {
  timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

export interface LocalNow { date: string; minutes: number; seconds: number }

/** Local date (YYYY-MM-DD) and minutes after midnight in Brussels. */
export function brusselsNow(at = Date.now()): LocalNow {
  const p = Object.fromEntries(parts.formatToParts(new Date(at)).map(x => [x.type, x.value]));
  const minutes = Number(p.hour) * 60 + Number(p.minute);
  return { date: `${p.year}-${p.month}-${p.day}`, minutes, seconds: minutes * 60 + Number(p.second) };
}

/** Offset of Brussels from UTC, in minutes, at the given instant. */
function offsetAt(at: number): number {
  const local = brusselsNow(at);
  const [y, m, d] = local.date.split("-").map(Number);
  const asUtc = Date.UTC(y, m - 1, d) + local.seconds * 1000;
  return Math.round((asUtc - Math.floor(at / 1000) * 1000) / 60000);
}

/** Minute 0 of each service day asked for. Reading a time zone is slow, and the map asks for the same day once for every
 *  stop of every vehicle. */
const starts = new Map<string, number>();

/** Epoch milliseconds of a GTFS service-day time (minutes after midnight, may exceed 24 h). */
export function epochOf(date: string, minutes: number): number {
  let start = starts.get(date);
  if (start === undefined) starts.set(date, start = startOf(date));
  return start + minutes * 60000;
}

function startOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  // GTFS counts from "noon minus 12 h", so the offset is the one in force at noon on the service day.
  const noon = Date.UTC(y, m - 1, d, 12);
  return Date.UTC(y, m - 1, d) - offsetAt(noon) * 60000;
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  const [a, b] = [from, to].map(s => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); });
  return Math.round((b - a) / 86400000);
}

/** "08:05" for a service-day minute (wraps past midnight). */
export function clock(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function compactDate(date: string): string {
  return date.replaceAll("-", "");
}
