// New versions while the page stays open. GitHub Pages publishes new timetables every night and the site whenever it
// changes; a tab, or an installed app brought back from the background, can keep the previous ones for days. A bar
// offers to reload (never forced: the user may be in the middle of a journey).
import { APP } from "./base.ts";
import { APP_NAME } from "./app.ts";
import { newerVersion } from "./data.ts";
import { SILENCE_MS } from "./download.ts";
import { tr } from "./i18n.ts";

const CHECK_EVERY = 30 * 60_000;
let lastCheck = Date.now();
let bar: HTMLElement | undefined;

export function showUpdate(kind: "site" | "data") {
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "update";
    bar.setAttribute("role", "status");
    document.body.append(bar);
    bar.addEventListener("click", e => {
      const button = (e.target as HTMLElement).closest("button");
      if (!button) return;
      if (button.dataset.act === "reload") location.reload();
      else bar!.hidden = true;
    });
  }
  bar.innerHTML = `<span>${kind === "data" ? tr("Nouveaux horaires disponibles.") : tr("{0} : nouvelle version disponible.", APP_NAME)}</span>
    <button data-act="reload" class="go-here">${tr("Recharger")}</button><button data-act="later" class="icon-btn" aria-label="${tr("Plus tard")}" title="${tr("Plus tard")}">✕</button>`;
  bar.hidden = false;
}

async function check() {
  lastCheck = Date.now();
  navigator.serviceWorker?.getRegistration(APP).then(r => r?.update()).catch(() => {});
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
 *  files, so a single visit is enough to work offline. Sent again once a worker takes control, for the files read
 *  in between. True once the worker has them all; false when one could not be kept, or when it does not answer. */
export function keepLoadedFiles(): Promise<boolean> {
  if (!("serviceWorker" in navigator)) return Promise.resolve(false);
  return new Promise(resolve => {
    const send = (worker: ServiceWorker | null | undefined) => {
      const keep = performance.getEntriesByType("resource").map(entry => entry.name)
        .filter(url => new URL(url).origin === location.origin && /\/(assets|data)\//.test(url));
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = e => { port1.close(); resolve(e.data === true); };
      worker?.postMessage({ keep }, [port2]);
    };
    // A worker of before this answer existed says nothing: the one that replaces it is asked again.
    navigator.serviceWorker.addEventListener("controllerchange", () => send(navigator.serviceWorker.controller), { once: true });
    navigator.serviceWorker.ready.then(registration => send(registration.active)).catch(() => resolve(false));
    // The worker downloads some of them again, and that connection can go silent too.
    setTimeout(() => resolve(false), SILENCE_MS);
  });
}
