// Scrolling comes first: drawing the map again, or a list under the finger, freezes a fast scroll on a phone. What can
// wait does so until the page is still; the map does not draw at all behind a page that covers it.

/** Longer than the time between two flicks of a fast scroll. */
const QUIET_MS = 400;
/** A finger resting on the page, which sends nothing: not held against the updates for ever. */
const RESTING_MS = 2000;
let moving = false, timer: ReturnType<typeof setTimeout> | undefined, waiting: (() => void)[] = [];

function busyFor(ms: number) {
  moving = true;
  clearTimeout(timer);
  timer = setTimeout(() => {
    moving = false;
    const ready = waiting;
    waiting = [];
    for (const go of ready) go();
  }, ms);
}

/** Watches the fingers on `box` and what scrolls inside it. */
export function watchScroll(box: HTMLElement) {
  // Capture: a scroll does not bubble.
  const watch = (type: string, then: () => void) => box.addEventListener(type, then, { capture: true, passive: true });
  let touching = false;
  watch("touchstart", () => { touching = true; busyFor(RESTING_MS); });
  watch("touchmove", () => busyFor(RESTING_MS));
  for (const type of ["touchend", "touchcancel"]) watch(type, () => { touching = false; busyFor(QUIET_MS); });
  watch("scroll", () => busyFor(touching ? RESTING_MS : QUIET_MS));
}

export const scrolling = () => moving;

/** Once nothing scrolls any more; at once when nothing does. */
export const still = (): Promise<void> => moving ? new Promise(resolve => { waiting.push(resolve); }) : Promise.resolve();

/** Phones: a page, or the sheet at full height, hides the whole map. */
export const mapCovered = () => window.innerWidth < 800 && document.body.dataset.sheet === "full" && !document.body.classList.contains("home");
