// The finger comes first: working out the vehicles, drawing the map again or a list, freezes a fast scroll or a map being
// moved. What can wait does so until they are still; the map does not draw at all behind a page that covers it.

/** Longer than the time between two flicks of a fast scroll. */
const QUIET_MS = 400;
/** A finger resting on the screen, which sends nothing: not held against the updates for ever. */
const RESTING_MS = 2000;

class Motion {
  moving = false;
  private touching = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private waiting: (() => void)[] = [];

  /** It moves now: scrolls, goes on by itself after the finger, or flies to what it has to show. */
  moved() {
    this.moving = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.moving = false;
      const ready = this.waiting;
      this.waiting = [];
      for (const go of ready) go();
    }, this.touching ? RESTING_MS : QUIET_MS);
  }

  /** Watches the fingers on `box`. */
  watch(box: HTMLElement) {
    for (const [type, touching] of [["touchstart", true], ["touchmove", true], ["touchend", false], ["touchcancel", false]] as const) {
      box.addEventListener(type, () => { this.touching = touching; this.moved(); }, { capture: true, passive: true });
    }
  }

  /** Once it no longer moves; at once when it does not, or when `left` says that nobody waits any more. */
  still(left?: AbortSignal): Promise<void> {
    if (!this.moving || left?.aborted) return Promise.resolve();
    return new Promise(resolve => {
      this.waiting.push(resolve);
      left?.addEventListener("abort", () => resolve(), { once: true });
    });
  }
}

const page = new Motion(), map = new Motion();

/** Watches the panel, with what scrolls inside it, and the map. */
export function watchMotion(panel: HTMLElement, mapBox: HTMLElement) {
  page.watch(panel);
  map.watch(mapBox);
  // Capture: a scroll does not bubble.
  panel.addEventListener("scroll", () => page.moved(), { capture: true, passive: true });
}

/** The map moves, whoever moves it (map.ts). */
export const mapMoved = () => map.moved();

/** For the lists of a page: once it no longer scrolls, or is left (to be checked then). */
export const still = (left?: AbortSignal) => page.still(left);

/** For the vehicles: once neither the page nor the map moves, or when `over` says that a newer drawing took over. */
export async function allStill(over?: AbortSignal) {
  while (moving() && !over?.aborted) { await page.still(over); await map.still(over); }
}

/** Whether the page or the map moves, or may be about to. */
export const moving = () => page.moving || map.moving;

/** Phones: a page, or the sheet at full height, hides the whole map. */
export const mapCovered = () => window.innerWidth < 800 && document.body.dataset.sheet === "full" && !document.body.classList.contains("home");
