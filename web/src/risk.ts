// How likely a change is to be missed, from how wrong the forecasts of each network turn out to be, and what missing it
// costs: the next vehicle of the same line, or none before the next day.
import { canAlight, canBoard, route, runs, type Meta, type Stops } from "./data.ts";
import type { Journey, Leg, Transfer } from "./planner.ts";
import { FORECAST, RIDE, USUAL } from "./delays.ts";
import { addDays, brusselsNow, epochOf } from "./time.ts";

/** One vehicle of a journey: its times in minutes, live ones when known. */
export interface Ride {
  /** "tec bus", "stib metro", "delijn tram"… */
  kind: string; period: Period;
  board: Passage; alight: Passage;
}
/** `since` is the time since the start of the trip; `ahead`, for a live time, how far ahead it is. */
export interface Passage { at: number; since: number; ahead?: number }
export type Period = "peak" | "day" | "night";

/** Rush hours of the working days, their evenings and nights, and all the rest. */
export function periodOf(date: string, minutes: number): Period {
  const at = brusselsNow(epochOf(date, minutes)), day = new Date(`${at.date}T12:00:00Z`).getUTCDay();
  if (day === 0 || day === 6) return "day";
  if (at.minutes < 360 || at.minutes >= 1200) return "night";
  return (at.minutes >= 420 && at.minutes < 540) || (at.minutes >= 900 && at.minutes < 1110) ? "peak" : "day";
}

const row = (table: number[][], limits: number[], value: number, open = false) =>
  table[limits.findIndex(limit => open ? value < limit : value <= limit)] ?? table[limits.length];
const known = <T>(table: Record<string, T>, key: string, spare: string) => table[key] ?? table[spare];

/** Twenty equally likely lates at a stop, in minutes, around the time given. */
function lates(r: Ride, p: Passage): number[] {
  const values = p.ahead !== undefined
    ? row(known(FORECAST, `${r.kind.split(" ")[0]} ${r.period}`, `tec ${r.period}`), [5, 15, 30], p.ahead, true)
    : row(known(USUAL, `${r.kind} ${r.period}`, `tec bus ${r.period}`), [2, 15, 30], p.since);
  return values.map(v => v / 10);
}

export interface JourneyRisk {
  /** The chance of missing each change, from 0 to 1, once the ones before went well. */
  changes: number[];
  /** The chance that at least one is missed. */
  total: number;
  /** When a traveller who misses each change stands at its stop, on average. */
  stuck: number[];
  /** When they get off the last vehicle, on average, once every change is held. */
  off: number;
}

/**
 * How much the live forecasts of two vehicles met at a stop are wrong together (the same traffic), from 0 to 1: only the
 * rest separates them. Set on the training days; against the timetable, the best value there was 0.
 */
const TOGETHER = 0.25;

/**
 * Follows the traveller from vehicle to vehicle. A vehicle that leaves late is easier to catch, but it starts the ride
 * late, and gets later on the way: the next change is worked out from the vehicles that could be caught, not from all.
 */
export function journeyRisk(rides: Ride[], walks: number[]): JourneyRisk {
  const changes: number[] = [], stuck: number[] = [];
  let ok = 1;
  // When the traveller gets off: times with their weights, which add up to 1.
  let off = rides.length ? lates(rides[0], rides[0].alight).map(late => [rides[0].alight.at + late, 0.05]) : [];
  for (let i = 1; i < rides.length; i++) {
    const r = rides[i], mean = off.reduce((sum, [at, weight]) => sum + at * weight, 0), apart = r.board.ahead === undefined ? 1 : Math.sqrt(1 - TOGETHER);
    const ready = off.map(([at, weight]) => [mean + (at - mean) * apart + walks[i - 1], weight]).sort((a, b) => a[0] - b[0]);
    // Up to each moment: the chance to be at the stop, and the sum of the times it is made of.
    const before = [0], times = [0];
    ready.forEach(([at, weight], k) => { before.push(before[k] + weight); times.push(times[k] + at * weight); });
    const there = (at: number) => {
      let low = 0, high = ready.length;
      while (low < high) { const mid = (low + high) >> 1; if (ready[mid][0] <= at) low = mid + 1; else high = mid; }
      return low;
    };
    const late = lates(r, r.board), usual = late.reduce((a, b) => a + b, 0) / late.length;
    const inTime = late.map(x => there(r.board.at + usual + (x - usual) * apart)), caught = inTime.map(k => before[k] / late.length);
    const chance = Math.min(1, caught.reduce((a, b) => a + b, 0));
    changes.push(1 - chance);
    stuck.push(chance < 0.999 ? (mean + walks[i - 1] - inTime.reduce((sum, k) => sum + times[k] / late.length, 0)) / (1 - chance) : r.board.at);
    ok *= chance;
    // Missed whatever happens: what follows is worked out as if it had been held.
    const weights = chance > 0 ? caught.map(x => x / chance) : late.map(() => 1 / late.length);
    const gained = row(known(RIDE, `${r.kind} ${r.period}`, `tec bus ${r.period}`), [3, 8, 15, 30], r.alight.at - r.board.at);
    off = late.flatMap((x, k) => weights[k] ? gained.map(g => [r.alight.at + x + g / 10, weights[k] / gained.length]) : []);
  }
  return { changes, total: 1 - ok, stuck, off: off.reduce((sum, [at, weight]) => sum + at * weight, 0) };
}

/** What to expect of a journey: its chance of going as planned, when it really arrives on average, and how much that varies. */
export interface Outlook {
  /** the chance that the first vehicle or a change is missed */ miss: number;
  /** each way it can end: its chance, and the arrival */ ends: [chance: number, arrive: number][];
  mean: number; spread: number;
}
/** Two vehicles in a hundred announced never came, on ten days of 2026. */
const GONE = 0.02;
/** No way on at all, or only much later: four hours lost. */
const STRANDED = 240;

/**
 * `backs`: the arrival by the best way on from each change once it is missed, undefined when there is none; `start`: the same
 * for the first vehicle, with its chance. One that never comes is not counted there: the live feeds tell it before one leaves.
 */
export function outlook(arrive: number, off: number, changes: number[], backs: (number | undefined)[], start?: { chance: number; back?: number }): Outlook {
  let left = 1, ok = 1;
  const all = start ? [start.chance, ...changes] : changes, ways = start ? [start.back, ...backs] : backs;
  const ends = all.map((chance, i): [number, number] => {
    const missed = left * (start && i === 0 ? chance : chance + GONE * (1 - chance));
    left -= missed;
    ok *= 1 - chance;
    return [missed, arrive + Math.min(STRANDED, Math.max(0, (ways[i] ?? Infinity) - arrive))];
  });
  ends.push([left, off]);
  const mean = ends.reduce((sum, [p, at]) => sum + p * at, 0);
  return { miss: 1 - ok, ends, mean, spread: Math.sqrt(ends.reduce((sum, [p, at]) => sum + p * (at - mean) ** 2, 0)) };
}

/** The next vehicle of a leg's line, after the one planned: its times, and the minutes lost by taking it. */
export interface Next { depart: number; arrive: number; lost: number }
/** Beyond this wait, the vehicle missed is as good as the last one. */
const LAST = 180;

/**
 * `date` is the day the journey's minutes count from; `there`, when the traveller who missed the leg stands at its stop: a
 * vehicle gone by then is no way on. Null when nothing else runs within three hours.
 */
export async function nextAfter(m: Meta, s: Stops, leg: Leg, date: string, there = leg.depart): Promise<Next | null> {
  const from = s.place[leg.pattern.stops[leg.from]], to = s.place[leg.pattern.stops[leg.to]];
  const since = Math.max(there, leg.depart);
  let best: Next | null = null;
  for (const pattern of (await route(leg.route.index)).patterns) {
    const places = Array.from(pattern.stops, stop => s.place[stop]);
    for (let i = 0; i < places.length; i++) {
      if (places[i] !== from || !canBoard(pattern, i)) continue;
      const end = places.findIndex((place, k) => k > i && place === to && canAlight(pattern, k));
      if (end < 0) continue;
      for (const [day, shift] of [[addDays(date, -1), 1440], [date, 0], [addDays(date, 1), -1440]] as const) {
        for (const trip of pattern.trips) {
          const depart = trip.times[i] - shift, arrive = trip.times[end] - shift;
          if (depart <= leg.depart || depart < since || depart > since + LAST || (best && arrive >= best.arrive) || !runs(m, trip.service, day)) continue;
          best = { depart, arrive, lost: Math.max(0, arrive - leg.arrive) };
        }
      }
    }
  }
  return best;
}

/**
 * When to be at the first stop, in minutes on `date`. A bus said to be late makes up part of it: on 10 December 2026, one in
 * six said to leave 15 to 30 minutes later left over two minutes sooner than said, and one in four beyond. So the advice keeps
 * a margin, which grows with how far ahead it is, and never goes before the timetable. The STIB's lates are too often those
 * of another vehicle of the line: its timetable is kept.
 */
export function readyAt(leg: Leg, live: Known, date: string, walk = 0, now = Date.now()): number {
  const at = live.dep?.minutes ?? leg.depart;
  if (at <= leg.depart) return at;
  const ahead = (epochOf(date, at) - now) / 60_000;
  const margin = leg.route.net === "stib" ? Infinity : ahead < 5 ? 1 : ahead < 15 ? 2 : ahead < 30 ? 4 : 6;
  // Already under way: no sooner than one can be there.
  return Math.min(at, Math.max(leg.depart, at - margin, at - ahead + walk));
}
/** Nobody gets to the stop at the very minute: two minutes before the time advised. */
const EARLY = 2;

/** The chance that the first vehicle is gone when the traveller gets to its stop at the time advised. */
export function firstRisk(leg: Leg, live: Known, date: string, walk = 0, now = Date.now()): number {
  const ride = rideOf(leg, live, date, now), soonest = (now - epochOf(date, 0)) / 60_000 + walk;
  // A departure in the past is only looked at: nobody is on the way to it.
  const there = Math.max(readyAt(leg, live, date, walk, now) - EARLY, soonest <= ride.board.at ? soonest : -Infinity);
  const late = lates(ride, ride.board);
  return late.filter(x => ride.board.at + x < there - 0.5).length / late.length;
}

export interface ChangeRisk {
  /** 0 to 1 */
  chance: number;
  /** By the live times, the second vehicle leaves first: missed, unless it waits. */
  broken: boolean;
  /** When a traveller who misses it stands at the stop, in whole minutes: what left before is no way on. */
  there: number;
}

/** The arrival by the way on found at the search, unless a delay known since makes the traveller miss that one too. */
export const backFrom = (t: Transfer, there: number): number | undefined => t.backBy !== undefined && t.backBy < there ? undefined : t.back;

/** The live times of a leg, when known. */
export interface Known { dep?: { minutes: number }; arr?: { minutes: number } }

/** A leg with its live times when known (minutes on `date`). A delay known at the first stop alone goes on to the last. */
export function rideOf(leg: Leg, live: Known, date: string, now = Date.now()): Ride {
  const passage = (at: number, position: number, isLive: boolean): Passage =>
    ({ at, since: leg.trip.times[position] - leg.trip.times[0], ...(isLive ? { ahead: (epochOf(date, at) - now) / 60_000 } : {}) });
  const late = live.dep ? live.dep.minutes - leg.depart : 0;
  return {
    kind: `${leg.route.net} ${leg.route.type === 1 ? "metro" : leg.route.type === 0 ? "tram" : "bus"}`, period: periodOf(date, leg.depart),
    board: passage(live.dep?.minutes ?? leg.depart, leg.from, !!live.dep),
    alight: passage(live.arr?.minutes ?? leg.arrive + late, leg.to, !!(live.arr ?? live.dep)),
  };
}

/**
 * The first vehicle and every change of a journey, and all of them together (`total`). From leg `first` on: the ones before
 * are behind the traveller, and so is the start.
 */
export function changeRisks(j: Pick<Journey, "legs" | "transfers"> & { walkStart?: number }, lives: Known[], date: string, first = 0, now = Date.now()): { start: number; changes: ChangeRisk[]; total: number; off: number } {
  const rides = j.legs.map((l, i) => rideOf(l, lives[i], date, now)), walks = j.transfers.map(t => t.walk);
  const { changes, total, stuck, off } = journeyRisk(rides.slice(first), walks.slice(first));
  const start = first === 0 && j.legs.length ? firstRisk(j.legs[0], lives[0], date, j.walkStart, now) : 0;
  return { start, total: 1 - (1 - start) * (1 - total), off, changes: walks.map((walk, i) => {
    const planned = j.legs[i + 1].depart + 1;
    if (i < first) return { chance: 0, broken: false, there: planned };
    const arrive = rides[i].alight.at + walk, broken = arrive > rides[i + 1].board.at;
    // Never before the arrival announced, when that one is already too late.
    return { chance: changes[i - first], broken, there: Math.ceil(Math.max(planned, stuck[i - first], broken ? arrive : 0)) };
  }) };
}

/** From this chance on, a change is worth a look at the vehicle after it. */
export const DOUBT = 0.1;
/** The same for a whole journey: one time in four, some change is missed. */
export const HIGH = 0.25;
const LONG = 30;
/** Missing a change that costs less than this is no trouble. */
export const HARMLESS = 5;
/**
 * Worth a warning: missed one time in four or more, whatever follows; or one in ten, when that costs half an hour or
 * there is nothing after; never when the next way on arrives about as soon. `lost` is what missing it costs, Infinity without any way on, undefined while it is not known.
 */
export const isRisky = (r: Pick<ChangeRisk, "chance" | "broken">, lost: number | undefined) =>
  r.broken || (r.chance >= HIGH && (lost === undefined || lost >= HARMLESS)) || (r.chance >= DOUBT && lost !== undefined && lost >= LONG);

/** "1 time in N": 2 to 10. */
export const oneIn = (chance: number) => Math.min(10, Math.max(2, Math.round(1 / chance)));
