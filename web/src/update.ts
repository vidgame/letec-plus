// New versions while the page stays open. GitHub Pages publishes new timetables every night and the site whenever it
// changes; a tab, or an installed app brought back from the background, can keep the previous ones for days. A bar
// offers to reload (never forced: the user may be in the middle of a journey).
import { APP_NAME } from "./app.ts";
import { newerVersion } from "./data.ts";

const CHECK_EVERY = 30 * 60_000;
let lastCheck = Date.now();
let bar: HTMLElement | undefined;
let act: () => void;

export const showUpdate = (kind: "site" | "data") =>
  showBar(kind === "data" ? "Nouveaux horaires TEC disponibles." : `${APP_NAME} : nouvelle version disponible.`, "Recharger", () => location.reload());

/** A message at the top with one button, and a cross to put it away. `text` and `label` are the site's own words. */
export function showBar(text: string, label: string, action: () => void) {
  act = action;
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "update";
    bar.setAttribute("role", "status");
    document.body.append(bar);
    bar.addEventListener("click", e => {
      const button = (e.target as HTMLElement).closest("button");
      if (!button) return;
      bar!.hidden = true;
      if (button.dataset.act === "go") act();
    });
  }
  bar.innerHTML = `<span>${text}</span>
    <button data-act="go" class="go-here">${label}</button><button data-act="later" class="icon-btn" aria-label="Plus tard" title="Plus tard">✕</button>`;
  bar.hidden = false;
}

async function check() {
  lastCheck = Date.now();
  navigator.serviceWorker?.getRegistration().then(r => r?.update()).catch(() => {});
  if (await newerVersion()) showUpdate("data");
}

/** Checks at most every half hour while the page is shown, and when it comes back to the foreground. */
export function watchForUpdates() {
  const due = () => !document.hidden && navigator.onLine && Date.now() - lastCheck > CHECK_EVERY;
  document.addEventListener("visibilitychange", () => { if (due()) check(); });
  setInterval(() => { if (due()) check(); }, 5 * 60_000);
  // The service worker takes over as soon as a new one is installed (skipWaiting): the page still runs the old code.
  if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
    navigator.serviceWorker.addEventListener("controllerchange", () => showUpdate("site"), { once: true });
  }
}

/** Hands the worker the files this page loaded before it was in control (first visit): build files and timetable
 *  files, so a single visit is enough to work offline. Sent again once the worker takes control, for the files read
 *  in between. */
export function keepLoadedFiles() {
  if (!("serviceWorker" in navigator)) return;
  const send = (worker: ServiceWorker | null | undefined) => {
    const keep = performance.getEntriesByType("resource").map(entry => entry.name)
      .filter(url => new URL(url).origin === location.origin && /\/(assets|data)\//.test(url));
    worker?.postMessage({ keep });
  };
  const controlled = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.ready.then(registration => {
    send(registration.active);
    if (!controlled) navigator.serviceWorker.addEventListener("controllerchange", () => send(navigator.serviceWorker.controller), { once: true });
  }).catch(() => {});
}
