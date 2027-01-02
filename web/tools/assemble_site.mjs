// Puts the two builds together for halte.norlide.com: the presentation page at the root (dist-site, already built
// by `vite build --mode site`) and the app (dist) in app/. GitHub Pages publishes dist alone, the app at its old address.
// Then writes the short addresses of the lines (src/lines.ts): /tec/liege/8 is a small page that names the line, for the
// previews of messaging apps, and opens the app on it. Static files: no Worker code, visits stay free.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { APP_NAME, SITE_URL } from "../src/app.ts";
import { lineAddresses, zoneOf } from "../src/lines.ts";
import { linePages } from "./line_pages.ts";

const [app = "dist", site = "dist-site"] = process.argv.slice(2);
for (const file of [`${app}/index.html`, `${site}/index.html`]) if (!existsSync(file)) throw new Error(`${file} is missing: build it first`);
rmSync(`${site}/app`, { recursive: true, force: true });
cpSync(app, `${site}/app`, { recursive: true });

const esc = text => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const write = (name, text) => { mkdirSync(dirname(`${site}/${name}`), { recursive: true }); writeFileSync(`${site}/${name}`, text); };

/** `address`: none for the page of unknown addresses. */
const page = (network, title, description, address) => `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${esc(title)} – ${esc(APP_NAME)}</title>
<meta name="description" content="${esc(description)}">
${address ? `<link rel="canonical" href="${SITE_URL}${address}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(APP_NAME)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${SITE_URL}${address}">
<meta property="og:image" content="${SITE_URL}app/icon-512.png">` : `<meta name="robots" content="noindex">`}
<link rel="icon" href="/app/icon.svg" type="image/svg+xml">
<script src="/${network}/open.js"></script>
</head>
<body><noscript><h1>${esc(title)}</h1><p>${esc(description)}</p><p>${esc(APP_NAME)} a besoin de JavaScript pour afficher les horaires.</p></noscript></body>
</html>
`;

// A link opened in a new tab from a line is "/tec/liege/8#p/12": what follows "#" is then the view to open.
const TARGET = `const view = address => {
  const { href, pathname } = new URL(address), at = href.indexOf("#");
  return "/app/" + (at < 0 ? "#" + pathname.slice(1).replace(/\\/+$/, "") : href.slice(at));
};
`;
const OPEN = `// Opens the app on this line (tools/assemble_site.mjs).
${TARGET}location.replace(view(location.href));
`;
const WORKER = `// Short addresses without network (tools/assemble_site.mjs): straight to the app, whose own worker has it offline.
${TARGET}self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("fetch", event => {
  if (event.request.mode === "navigate") event.respondWith(Response.redirect(new URL(view(event.request.url), location.origin), 302));
});
`;

if (!existsSync(`${app}/data/version.json`)) console.warn("No timetables in the app: no short addresses for the lines.");
else {
  const read = name => JSON.parse(readFileSync(`${app}/data/${name}`, "utf8"));
  const published = read("version.json").networks.map(n => ({ ...n, raw: read(`${n.id}/index-${n.index}.json`) }));
  const lines = {
    networks: published.map(n => ({ id: n.id, route: n.raw.route, edition: new RegExp(n.raw.edition) })),
    routes: published.flatMap((n, network) => n.raw.routes.map(r => ({ network, short: r[0], long: r[1], id: n.raw.route + r[5] }))),
  };
  for (const { id } of published) {
    if (["app", "en", "nl", "page", "fonts", "img", "confidentialite", "lignes"].includes(id)) throw new Error(`network "${id}": this address is taken`);
    rmSync(`${site}/${id}`, { recursive: true, force: true });
    write(`${id}/open.js`, OPEN);
    write(`${id}/sw.js`, WORKER);
    // Shown by Cloudflare for any other address under /tec/ (wrangler.jsonc): the app says the line is gone.
    write(`${id}/404.html`, page(id, "Ligne introuvable", "Cette ligne ne figure plus dans les horaires actuels."));
  }
  const { of, numbers } = lineAddresses(lines);
  const describe = r => `${r.long.replace(/\s+-\s+/g, " · ")}. Horaires, prochains départs et bus en direct.`;
  let count = 0;
  const put = (address, title, description, canonical = address) => { write(`${address}.html`, page(address.split("/")[0], title, description, canonical)); count++; };
  const titleOf = r => { const zone = zoneOf(lines, r); return `${published[r.network].name} ${r.short}${zone ? ` · ${zone.name}` : ""}`; };
  // Numbers alone first: a network without zones has its lines there.
  for (const [address, found] of numbers) {
    const first = lines.routes[found[0]];
    if (found.length === 1) put(address, titleOf(first), describe(first), of[found[0]]);
    else put(address, `Quelle ligne ${first.short} ?`, `${found.length} lignes ${published[first.network].name} portent ce numéro : choisissez la vôtre.`);
  }
  lines.routes.forEach((r, i) => { if (of[i] && !numbers.has(of[i])) put(of[i], titleOf(r), describe(r)); });
  console.log(`${count} short addresses`);

  // The pages that search engines read, beside the short addresses, and their place in the sitemap.
  const { files, addresses } = await linePages(`${app}/data`, readFileSync(`${site}/index.html`, "utf8"));
  for (const { path, text } of files) write(path, text);
  const map = readFileSync(`${site}/sitemap.xml`, "utf8").replace(/ {2}<url><loc>[^<]*\/(?:lignes|lines|lijnen)\/[^<]*<\/loc><\/url>\n/g, "");
  writeFileSync(`${site}/sitemap.xml`, map.replace("</urlset>", addresses.map(a => `  <url><loc>${a}</loc></url>\n`).join("") + "</urlset>"));
  console.log(`${addresses.length} pages of lines`);
}
