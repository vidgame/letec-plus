// What the morning Instagram post says: which TEC disruptions matter today, and the trips cancelled, line by line.
// Pure functions (tested in select.test.ts); morning.ts reads the feed and draws the picture.
//
// The feed holds over 500 disruptions in force, most of them roadworks open for months: ranked by size, the post would
// be the same every day. So it only keeps what starts now or lasts a few days, whatever its size.
import type { Alert } from "../src/gtfsrt.ts";
import { addDays, brusselsNow, epochOf } from "../src/time.ts";

const DAY = 86_400_000;
/** Disruptions shown at most. */
export const MAX_ITEMS = 5;
/** Without a disruption of this many lines (or a serious one), nor this many cancelled trips, the morning is calm: no post. */
const MIN_LINES = 3, MIN_CANCELLED = 20;
/** An event of at most this many days is told on each of them; a longer one only on its first two days. */
const SHORT_DAYS = 7;
/** Strikes, storms and lines that stopped running come first, and stay for two weeks. */
const SERIOUS = /gr[èe]ve|syndical|mouvement social|verglas|temp[êe]te|intemp[ée]rie|chutes? de neige|enneig|ne circulent? (?:plus|pas)|(?:lignes?|service|trafic) (?:est |sont )?(?:interromp|suspend)/i;
const SERIOUS_DAYS = 14;
/** Weekly markets: the TEC publishes each of their days as a new disruption. "Les jeudis", but not "les jeudis 24 et 31 décembre". */
const RECURRING = /(?:tous les|chaque) (?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)|\bles (?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)s(?! \d)|hebdomadaire/i;
const CANCELLED = /annulations?\s+(?:d[eu]s?\s+)?(?:voyages?|courses?)\s*(?:n\s*[°o]\.?\s*)?(\d+(?:\s*(?:,|et|&|\/)\s*\d+)*)/gi;
/** First letter of a TEC line id: line 1 exists in several of these areas. */
const AREAS: Record<string, string> = { B: "Brabant wallon", C: "Charleroi", H: "Hainaut", L: "Liège", N: "Namur", X: "Luxembourg" };

export interface Item { place: string; area: string; reason: string; lines: string; when: string; text: string; url: string; lineCount: number; serious: boolean; score: number }
export interface CancelledLine { line: string; area: string; trips: number }
/** `more`: disruptions left out for want of room. */
export interface Morning { at: number; items: Item[]; more: number; cancelled: { total: number; lines: CancelledLine[] }; publish: boolean }

/** "gr:tec:C0071-22026" → "C0071": the same line whatever the edition of its timetable. */
const lineKey = (route: string) => route.replace(/^.*:/, "").replace(/-\d+$/, "");
const clean = (text: string) => text.replace(/\s+/g, " ").trim();

const dayName = new Intl.DateTimeFormat("fr-BE", { timeZone: "Europe/Brussels", day: "numeric", month: "long" });
const longDay = new Intl.DateTimeFormat("fr-BE", { timeZone: "Europe/Brussels", weekday: "long", day: "numeric", month: "long" });
const french = (format: Intl.DateTimeFormat, at: number) => format.format(at).replace(/\b1 (?=[a-zéû])/, "1er ");
export const dateText = (at: number) => french(longDay, at);
export function hourText(at: number) {
  const { minutes } = brusselsNow(at);
  return `${Math.floor(minutes / 60)}h${minutes % 60 ? String(minutes % 60).padStart(2, "0") : ""}`;
}

/** The disruption's hours or days, as read on the day of `dayStart`. */
function whenText(start: number, end: number, dayStart: number, dayEnd: number) {
  const endsToday = end <= dayEnd, early = end <= dayEnd - 60 * 60_000;
  if (start > dayStart && start < dayEnd && endsToday) return early ? `Aujourd’hui, de ${hourText(start)} à ${hourText(end)}` : `Aujourd’hui, dès ${hourText(start)}`;
  if (endsToday) return early ? `Jusqu’à ${hourText(end)} aujourd’hui` : start >= dayStart - 60_000 ? "Aujourd’hui" : "Dernier jour";
  // The TEC writes "until further notice" as the year 2199. An end at midnight belongs to the day before.
  if (end - dayStart < 2 * 365 * DAY) return `Jusqu’au ${french(dayName, end - 60_000)}`;
  return `${start >= dayStart - 60_000 ? "Dès aujourd’hui" : `Depuis le ${french(dayName, start)}`}, durée indéterminée`;
}

/** "Tournai | Travaux | Lignes 1 et 2" or "Halle / Travaux / Lignes 1 et 2". */
function titleParts(header: string) {
  const parts = clean(header).split(/\s*\|\s*|\s+\/\s+/).filter(Boolean);
  const lines = parts.length > 1 ? parts.pop()! : "";
  return { place: parts[0] ?? "Réseau TEC", reason: parts.slice(1).join(", "), lines: lines.replace(/[.\s]+$/, "") };
}

/** "Lignes 77, 831 et 832" + "Ligne 71" → "Lignes 77, 831, 832, 71": roadworks the TEC announces line by line. */
function joinLines(a: string, b: string) {
  if (!a || !b || a === b) return a || b;
  if (![a, b].every(x => /^lignes? /i.test(x))) return `${a}, ${b}`;
  const all = [a, b].flatMap(x => x.replace(/^lignes? /i, "").split(/\s*,\s*|\s+(?:et|&|-)\s+/)).filter(Boolean);
  return `Lignes ${[...new Set(all)].join(", ")}`;
}

export function selectMorning(alerts: Alert[], at: number): Morning {
  const today = brusselsNow(at).date, dayStart = epochOf(today, 0), dayEnd = epochOf(addDays(today, 1), 0);
  /** The period in force during what is left of the day. */
  const periodToday = (a: Alert) => {
    if (!a.periods.length) return undefined;
    const found = a.periods.find(([s, e]) => s * 1000 < dayEnd && (!e || e * 1000 > at));
    return found && { start: found[0] * 1000, end: found[1] ? found[1] * 1000 : Infinity };
  };

  const items = new Map<string, { item: Item; keys: Set<string> }>(), trips = new Map<string, { line: string; area: string; numbers: Set<string> }>();
  for (const a of alerts) {
    const period = periodToday(a);
    if (!period) continue;
    const text = clean(a.description), all = `${a.header} ${text}`;
    const numbers = [...all.matchAll(CANCELLED)].flatMap(m => m[1].match(/\d+/g)!);
    if (numbers.length) {
      const key = a.routes[0] ? lineKey(a.routes[0]) : "";
      const line = /\blignes?\s+([\w/]+)/i.exec(text)?.[1] ?? key.replace(/^[A-Z]0*/, "");
      const entry = trips.get(key || line) ?? { line, area: AREAS[key[0]] ?? "", numbers: new Set<string>() };
      numbers.forEach(n => entry.numbers.add(n));
      trips.set(key || line, entry);
      continue;
    }
    if (/^annulation/i.test(a.header) || RECURRING.test(all)) continue;
    const age = dayStart - period.start, serious = SERIOUS.test(all) && age < SERIOUS_DAYS * DAY;
    // A clock change makes a day 23 or 25 hours long: hence the hour of margin.
    const recent = age <= DAY + 3_600_000, short = period.end - period.start <= SHORT_DAYS * DAY + 3_600_000;
    if (!serious && !recent && !short) continue;
    const { place, reason, lines } = titleParts(a.header), when = whenText(period.start, period.end, dayStart, dayEnd);
    // The same roadworks are often published several times: one per day, per direction or per group of lines.
    const key = `${place}|${reason.replace(/ 20\d\d$/, "") || lines}|${when}`.toLowerCase(), known = items.get(key);
    const keys = new Set([...a.routes.map(lineKey), ...(known?.keys ?? [])]), lineCount = keys.size;
    const score = (serious ? 1000 : 0) + (period.start >= dayStart - 60_000 ? 60 : 0) + (period.end <= dayEnd ? 30 : 0) + Math.min(lineCount, 30) * 5;
    const areas = new Set([...keys].map(k => AREAS[k[0]])), area = areas.size === 1 ? [...areas][0] ?? "" : "";
    const item: Item = { place, area: place.includes(area) ? "" : area, reason, lines, when, text, url: a.url, lineCount, serious, score };
    items.set(key, { keys, item: known ? { ...item, lines: joinLines(known.item.lines, lines), text: known.item.text, url: known.item.url,
      serious: serious || known.item.serious, score: Math.max(score, known.item.score) } : item });
  }

  const lines = [...trips.values()].map(({ line, area, numbers }) => ({ line, area, trips: numbers.size }))
    .sort((a, b) => b.trips - a.trips || a.line.localeCompare(b.line, "fr", { numeric: true }));
  const total = lines.reduce((sum, l) => sum + l.trips, 0);
  const sorted = [...items.values()].map(x => x.item).sort((a, b) => b.score - a.score || a.place.localeCompare(b.place, "fr"));
  const kept = sorted.slice(0, MAX_ITEMS);
  return { at, items: kept, more: sorted.length - kept.length, cancelled: { total, lines }, publish: total >= MIN_CANCELLED || kept.some(i => i.serious || i.lineCount >= MIN_LINES) };
}

/** Whole sentences while they fit, else cut at a word. */
export function shorten(text: string, max: number) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max), sentence = cut.lastIndexOf(". ");
  return sentence > max / 2 ? cut.slice(0, sentence + 1) : `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[\s,;:]+$/, "")}…`;
}

export const moreText = (n: number) => `Et ${n} autre${n > 1 ? "s" : ""} perturbation${n > 1 ? "s" : ""} du jour, à voir sur le site.`;
export const tripsText = (n: number) => `${n} voyage${n > 1 ? "s" : ""} annulé${n > 1 ? "s" : ""}`;

export type Network = "instagram" | "facebook";

/** Instagram's limit is 2,200 characters; links in a caption cannot be tapped, so the address is written out. On Facebook,
 *  `site` is the whole address, which can be tapped. */
export function caption(m: Morning, site: string, network: Network = "instagram") {
  // The first line names the day: publish.ts looks for it. The address comes next, before the caption is folded.
  const parts = [`Perturbations sur le réseau TEC, ${dateText(m.at)}.\n👉 Votre bus en direct : ${site}${network === "instagram" ? " (lien dans la bio)" : ""}`];
  for (const i of m.items) {
    parts.push(`▪️ ${[i.area ? `${i.place} (${i.area})` : i.place, i.reason].filter(Boolean).join(", ")}${i.lines ? ` : ${i.lines}` : ""}\n${i.when}.${i.text ? ` ${shorten(i.text, 200)}` : ""}`);
  }
  if (m.more) parts.push(moreText(m.more));
  if (m.cancelled.total) {
    const top = m.cancelled.lines.slice(0, 8).map(l => `${l.line}${l.area ? ` ${l.area}` : ""} (${l.trips})`).join(", ");
    parts.push(`▪️ ${tripsText(m.cancelled.total)} aujourd’hui. ${m.cancelled.lines.length > 8 ? "Lignes les plus touchées" : "Lignes touchées"} : ${top}.`);
  }
  parts.push(`Situation relevée à ${hourText(m.at)}, elle peut changer dans la journée. Retards, bus sur la carte et itinéraires, gratuit et sans compte : ${site}`,
    "Compte non officiel, sans lien avec le TEC. Source : données ouvertes du TEC.", "#TEC #Wallonie #bus");
  return parts.join("\n\n");
}
