// The address bar. Every view of the app has a "#…" address under the app's own ("/app/#p/12"), except lines, which have
// a short one at the root of the site ("/tec/liege/8", src/lines.ts). The page itself is always loaded from the app's
// address: the short ones only hold a small page that opens it (tools/assemble_site.mjs). GitHub Pages has the app
// alone: there, and in the installed app (which would show a browser bar outside its own address), a line is "#tec/liege/8".
import { SITE_URL } from "./app.ts";
import { APP } from "./base.ts";

/** The root of the site, when the short addresses exist here. */
const ROOT = new URL(APP).pathname === "/app/" ? `${location.origin}/` : undefined;
export const installed = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

const outside = () => !location.href.startsWith(APP);

// These would follow the address shown.
for (const link of document.querySelectorAll<HTMLLinkElement>("link[rel=manifest], link[rel=icon], link[rel=apple-touch-icon]")) link.href = link.href;

/** The view shown, as "#…" whatever the address looks like. */
export const hash = () => outside() && !location.href.includes("#") ? `#${location.pathname.slice(1)}` : location.hash;

/** What the address was when a view was last opened or renamed: tells a new address from an event about the same one. */
let shown = "";
let open: () => void = () => {};
const arrive = () => { if (location.href !== shown) open(); };

/** Calls `view` whenever the address changes: link, back, forward. */
export function onAddress(view: () => void) {
  open = view;
  addEventListener("hashchange", arrive);
  // Back and forward between a short address and a "#…" one. After "hashchange", which usually comes too.
  addEventListener("popstate", () => setTimeout(arrive));
  document.addEventListener("click", event => {
    if (!outside() || event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element).closest?.("a[href^='#']");
    if (!link) return;
    event.preventDefault();
    go(link.getAttribute("href")!);
  });
}

/** At the start of a view: "/tec/liege/8#p/12" (a link followed from a line) becomes "/app/#p/12". */
export function settle() {
  if (outside() && location.href.includes("#")) history.replaceState(history.state, "", APP + location.hash);
  shown = location.href;
}

/** Opens a view, as a link to it would. */
export function go(to: string) {
  if (!outside()) { location.hash = to; return; }
  history.pushState(null, "", APP + to);
  setTimeout(arrive);
}

/** Back to the map, in place of the current address. */
export function goHome() {
  if (!outside()) { location.replace("#"); return; }
  history.replaceState(null, "", `${APP}#`);
  setTimeout(arrive);
}

/** Renames the address of the view shown, without opening anything. `short`: its address at the root, if it has one. */
export function rename(to: string, short?: string) {
  const url = short && ROOT && !installed() ? ROOT + short : outside() ? APP + to : new URL(to, location.href).href;
  if (location.href !== url) history.replaceState(history.state, "", url);
  shown = url;
}

/** The link to share for a short address: on the public site when this one does not have them. */
export const shareable = (short: string) => (ROOT ?? SITE_URL) + short;

/** Lets the short addresses of these networks open without network (tools/assemble_site.mjs writes their worker). */
export function keepShortAddresses(networks: string[]) {
  if (ROOT) for (const id of networks) navigator.serviceWorker.register(`${ROOT}${id}/sw.js`).catch(() => {});
}
