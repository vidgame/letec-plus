// Step-by-step journey follow-up, as in the Android app: walk to the stop, board, get off, change, arrive. With the
// position (while this page is open), steps move on by themselves and an alert comes before the stop to get off at.
// The screen is kept on meanwhile: a browser stops following the position once the screen is off.
import { APP } from "./base.ts";
import { distanceMeters, type Stops } from "./data.ts";
import { tr } from "./i18n.ts";
import { loadJourney, saveJourney, type Journey, type SavedJourney } from "./planner.ts";
import { epochOf } from "./time.ts";

export type Step =
  | { kind: "walk"; leg: number; lat: number; lon: number; name: string; minutes: number } // leg -1: to the destination
  | { kind: "board"; leg: number }
  | { kind: "ride"; leg: number }
  | { kind: "arrive" };

export interface Destination { label: string; lat: number; lon: number }

export function stepsOf(s: Stops, j: Journey, to: Destination): Step[] {
  if (!j.legs.length) return [{ kind: "walk", leg: -1, lat: to.lat, lon: to.lon, name: to.label, minutes: j.walkStart }, { kind: "arrive" }];
  const steps: Step[] = [];
  j.legs.forEach((l, i) => {
    const stop = l.pattern.stops[l.from];
    // Walking to the first stop always shows (it says where the bus leaves from); a change at the same stop does not.
    if (i === 0 || j.transfers[i - 1].walk > 0) {
      steps.push({ kind: "walk", leg: i, lat: s.lat[stop], lon: s.lon[stop], name: s.name[stop], minutes: i === 0 ? j.walkStart : j.transfers[i - 1].walk });
    }
    steps.push({ kind: "board", leg: i }, { kind: "ride", leg: i });
  });
  if (j.walkEnd > 0) steps.push({ kind: "walk", leg: -1, lat: to.lat, lon: to.lon, name: to.label, minutes: j.walkEnd });
  steps.push({ kind: "arrive" });
  return steps;
}

export interface FollowState {
  saved: SavedJourney; date: string; from: string; to: Destination; step: number;
  /** steps whose "get ready to get off" alert was given */
  alerted: number[];
  /** changes whose risk was told: "2" for the one after the third leg, "2!" once live data says it is missed */
  warned?: string[];
}
const KEY = "letec.follow";

export function readFollow(): FollowState | undefined {
  try {
    const f = JSON.parse(localStorage.getItem(KEY) ?? "null") as FollowState | null;
    if (!f?.saved?.legs || typeof f.step !== "number") return undefined;
    // A journey over for more than an hour is not resumed.
    if (Date.now() > epochOf(f.date, f.saved.arrive) + 3600_000) { clearFollow(); return undefined; }
    return f;
  } catch { return undefined; }
}
const writeFollow = (f: FollowState) => { try { localStorage.setItem(KEY, JSON.stringify(f)); } catch { /* private mode */ } };
export const clearFollow = () => { try { localStorage.removeItem(KEY); } catch { /* private mode */ } };

export interface Fix { lat: number; lon: number; accuracy: number; at: number }

export class Follower {
  steps: Step[];
  fix?: Fix;
  /** "prepare" once the stop to get off at is close, "here" at it */
  approach?: "prepare" | "here";
  positionError?: string;
  private watch?: number;
  private lock?: { release(): Promise<void> } | null;
  private wasAtStop = false;
  private onVisible = () => { if (document.visibilityState === "visible") this.keepAwake(); };

  readonly s: Stops; readonly journey: Journey; readonly state: FollowState; automatic: boolean; alerts: boolean;
  private readonly changed: () => void;

  constructor(s: Stops, journey: Journey, state: FollowState, automatic: boolean, alerts: boolean, changed: () => void) {
    this.s = s; this.journey = journey; this.state = state; this.automatic = automatic; this.alerts = alerts; this.changed = changed;
    this.steps = stepsOf(s, journey, state.to);
    this.state.step = Math.min(Math.max(0, state.step), this.steps.length - 1);
  }

  static create(s: Stops, j: Journey, v: string, date: string, from: string, to: Destination, automatic: boolean, alerts: boolean, changed: () => void) {
    const state: FollowState = { saved: saveJourney(j, v), date, from, to, step: 0, alerted: [] };
    writeFollow(state);
    return new Follower(s, j, state, automatic, alerts, changed);
  }

  static async resume(s: Stops, v: string, automatic: boolean, alerts: boolean, changed: () => void): Promise<Follower | undefined> {
    const state = readFollow();
    if (!state || state.saved.v !== v) { if (state) clearFollow(); return undefined; }
    const j = await loadJourney(state.saved);
    if (!j) { clearFollow(); return undefined; }
    return new Follower(s, j, state, automatic, alerts, changed);
  }

  get step(): Step { return this.steps[this.state.step]; }

  start() {
    if (navigator.geolocation && this.watch === undefined) {
      this.watch = navigator.geolocation.watchPosition(p => {
        this.positionError = undefined;
        this.onFix({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, at: Date.now() });
      }, e => {
        this.positionError = e.code === e.PERMISSION_DENIED ? tr("Accès à la position refusé : validez les étapes vous-même.") : tr("Position indisponible pour l’instant.");
        this.changed();
      }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
    }
    this.keepAwake();
    document.addEventListener("visibilitychange", this.onVisible);
  }

  stop(clear = true) {
    if (this.watch !== undefined) navigator.geolocation.clearWatch(this.watch);
    this.watch = undefined;
    this.lock?.release().catch(() => {});
    this.lock = undefined;
    document.removeEventListener("visibilitychange", this.onVisible);
    if (clear) clearFollow();
  }

  private async keepAwake() {
    try {
      const wakeLock = (navigator as { wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock;
      if (wakeLock && !this.lock) {
        this.lock = await wakeLock.request("screen");
        (this.lock as unknown as EventTarget).addEventListener?.("release", () => { this.lock = undefined; });
      }
    } catch { /* not allowed (battery saver, hidden page): the follow-up goes on */ }
  }

  next() {
    if (this.state.step >= this.steps.length - 1) return;
    this.state.step++;
    this.approach = undefined;
    this.wasAtStop = false;
    writeFollow(this.state);
    this.changed();
  }

  /** Metres from the last position to a point, when the position is known and recent. */
  distanceTo(lat: number, lon: number): number | undefined {
    if (!this.fix || Date.now() - this.fix.at > 120_000) return undefined;
    return distanceMeters(this.fix.lat, this.fix.lon, lat, lon);
  }

  /** Time (epoch ms) of a leg's stop, live when known. */
  at(leg: number, which: "from" | "to", liveMinutes?: number) {
    const l = this.journey.legs[leg];
    return epochOf(this.state.date, liveMinutes ?? (which === "from" ? l.depart : l.arrive));
  }

  private onFix(fix: Fix) {
    this.fix = fix;
    if (this.automatic) this.progress();
    this.changed();
  }

  /** Tells once that a change ahead is at risk, and once more if it is lost. */
  warn(change: number, broken: boolean, title: string, body: string) {
    const warned = this.state.warned ??= [], key = `${change}${broken ? "!" : ""}`;
    if (warned.includes(key) || warned.includes(`${change}!`)) return;
    warned.push(key);
    writeFollow(this.state);
    if (this.alerts) notify(title, body, "letec-change");
  }

  /** Moves on by itself when the position says so; also called every few seconds for the time-based alert. */
  progress(liveArrival?: number) {
    const step = this.step, s = this.s;
    if (step.kind === "walk") {
      const d = this.distanceTo(step.lat, step.lon);
      if (this.automatic && d !== undefined && d < Math.max(40, Math.min(this.fix!.accuracy, 80))) this.next();
      return;
    }
    if (step.kind === "board") {
      const l = this.journey.legs[step.leg], stop = l.pattern.stops[l.from];
      const d = this.distanceTo(s.lat[stop], s.lon[stop]);
      // On board once well away from the stop after the departure time.
      if (this.automatic && d !== undefined && d > 180 && Date.now() >= this.at(step.leg, "from") - 60_000) this.next();
      return;
    }
    if (step.kind === "ride") {
      const l = this.journey.legs[step.leg], stop = l.pattern.stops[l.to];
      const d = this.distanceTo(s.lat[stop], s.lon[stop]);
      const before = l.to - 1 > l.from ? l.pattern.stops[l.to - 1] : -1;
      const dBefore = before >= 0 ? this.distanceTo(s.lat[before], s.lon[before]) : undefined;
      const arrival = this.at(step.leg, "to", liveArrival);
      let approach: "prepare" | "here" | undefined;
      if (d !== undefined) {
        if (d < 60) approach = "here";
        else if (d < 600 || (dBefore !== undefined && dBefore < 80)) approach = "prepare";
        if (d < 120) this.wasAtStop = true;
        // Gone past the stop (or got off and walked away): next step.
        if (this.automatic && this.wasAtStop && d > 220) { this.next(); return; }
      } else if (Date.now() >= arrival - 2.5 * 60_000) {
        approach = "prepare"; // no position: two minutes or so before the time of arrival
      }
      if (approach && approach !== this.approach) {
        this.approach = approach;
        if (approach === "prepare" && !this.state.alerted.includes(this.state.step)) {
          this.state.alerted.push(this.state.step);
          writeFollow(this.state);
          if (this.alerts) alertStop(s.name[stop]);
        }
        this.changed();
      }
    }
  }
}

const alertStop = (name: string) => notify(tr("Votre arrêt approche"), tr("Préparez-vous à descendre à {0}", name), "letec-follow");

/** A vibration, and a notification when allowed. */
function notify(title: string, body: string, tag: string) {
  try { navigator.vibrate?.([250, 120, 250, 120, 400]); } catch { /* no vibration */ }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const options = { body, tag, icon: "icon-192.png", renotify: true } as NotificationOptions;
  // Android browsers only show notifications through the service worker.
  navigator.serviceWorker?.getRegistration(APP).then(reg => { if (reg) return reg.showNotification(title, options); new Notification(title, options); })
    .catch(() => { try { new Notification(title, options); } catch { /* not allowed here */ } });
}
