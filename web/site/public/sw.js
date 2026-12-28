// The app's service worker was here before the app moved to /app/ (which has its own, /app/sw.js). Browsers that still
// have the old one get this file instead: it hands the timetables kept for offline use over to the new address, drops
// the rest of the old site's files, and removes itself. The presentation page registers no worker.
const SHELL = "letec-shell-v1", DATA = "letec-data-v2"; // same names as in public/sw.js, shared by the whole address

async function moveOut() {
  const shell = await caches.open(SHELL), data = await caches.open(DATA);
  const outside = async cache => (await cache.keys()).filter(key => !new URL(key.url).pathname.startsWith("/app/"));
  for (const key of await outside(shell)) await shell.delete(key);
  for (const key of await outside(data)) {
    const url = new URL(key.url);
    if (url.pathname.startsWith("/data/")) {
      const target = `/app${url.pathname}`;
      const kept = await data.match(key, { ignoreVary: true });
      if (kept && !await data.match(target, { ignoreVary: true })) await data.put(target, kept);
    }
    await data.delete(key);
  }
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => {
  event.waitUntil(moveOut().catch(() => {}).then(() => self.registration.unregister()));
});
