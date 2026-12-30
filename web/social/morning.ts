// Morning post for Instagram and Facebook: draws the pictures and writes the captions. Publishes nothing: that is
// publish.ts and publish-facebook.ts.
//   node --experimental-strip-types social/morning.ts [--output social-out] [--feed alert.pb] [--at 2026-12-30T05:00:00Z]
// Fails without writing anything when the relay is down or its data too old: a wrong post is worse than none.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { APP_NAME, SITE_URL } from "../src/app.ts";
import { decodeFeed } from "../src/gtfsrt.ts";
import { RELAY } from "../src/relay.ts";
import { caption, dateText, hourText, moreText, selectMorning, tripsText, type Morning, type Network } from "./select.ts";

const { values: options } = parseArgs({ options: { output: { type: "string", default: "social-out" }, feed: { type: "string" }, at: { type: "string" } } });
const MAX_AGE = 30 * 60_000;
/** The TEC always has hundreds of disruptions: with fewer, the feed is incomplete. */
const MIN_ALERTS = 50;
const SITE = SITE_URL.replace(/^https:\/\/|\/$/g, "");

async function download(): Promise<Uint8Array> {
  const url = `${(process.env.LETEC_API_BASE_URL || RELAY).replace(/\/$/, "")}/v1/tec/alert`;
  let error = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await new Promise(done => setTimeout(done, 15_000));
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (response.ok) return new Uint8Array(await response.arrayBuffer());
      error = `réponse ${response.status}`;
    } catch (e) { error = String(e); }
  }
  throw new Error(`Relais injoignable : ${error}`);
}

const esc = (text: string) => text.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
const asset = (path: string) => readFileSync(new URL(path, import.meta.url));

function page(m: Morning, network: Network) {
  const font = asset("../site/public/fonts/overpass.woff2").toString("base64");
  // The name in drawn letters, from the presentation page: a new name is redrawn in one place.
  const logo = /<a class="brand"[^>]*>(<svg.*?<\/svg>)/s.exec(asset("../site/index.html").toString())?.[1].replaceAll("%APP_NAME%", APP_NAME) ?? esc(APP_NAME);
  const items = m.items.map(i => `<li class="${i.serious ? "serious" : ""}"><h2>${esc(i.place)}${i.area ? ` <small>${esc(i.area)}</small>` : ""}</h2>
    <p>${esc([i.reason, i.lines].filter(Boolean).join(" : "))}</p><p class="when">${esc(i.when)}</p></li>`).join("");
  const cancelled = m.cancelled.total ? `<section><h2>${tripsText(m.cancelled.total)}${m.cancelled.lines.length > 6 ? ", surtout sur ces lignes" : " aujourd’hui"}</h2><div>${m.cancelled.lines.slice(0, 6)
    .map(l => `<span><b>${esc(l.line)}</b>${esc(l.area)}<i>${l.trips}</i></span>`).join("")}</div></section>` : "";
  return `<!doctype html><html lang="fr"><meta charset="utf-8"><style>
  @font-face { font-family: Overpass; src: url(data:font/woff2;base64,${font}) format("woff2"); font-weight: 100 900; }
  *, ::before { box-sizing: border-box; margin: 0; padding: 0; }
  body { width: 1080px; height: 1350px; display: flex; flex-direction: column; background: #fff; color: #191e2b; font: 500 31px/1.25 Overpass; }
  header { background: #3154c9; color: #fff; position: relative; padding: 44px 72px 26px; }
  header svg { position: absolute; right: 72px; top: 48px; height: 46px; fill: none; stroke: #fff; stroke-width: 58; stroke-linecap: round; stroke-linejoin: round; }
  .terminus { stroke-width: 34; }
  h1 { font-size: 78px; font-weight: 900; line-height: 1; letter-spacing: -.03em; }
  header p { margin-top: 6px; font-size: 38px; font-weight: 600; }
  main { flex: 1; min-height: 0; padding: 0 72px; display: flex; flex-direction: column; justify-content: space-evenly; }
  ul { list-style: none; border-left: 10px solid #3154c9; margin-left: 14px; }
  li { position: relative; padding: 0 0 15px 48px; }
  li:last-child { padding-bottom: 0; }
  li::before { content: ""; position: absolute; left: -24px; top: 2px; width: 38px; height: 38px; border: 9px solid #3154c9; border-radius: 50%; background: #fff; }
  li.serious::before { border-color: #a12636; }
  li h2 { font-size: 38px; font-weight: 800; line-height: 1.1; }
  li p { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1; overflow: hidden; }
  li small { font-size: 27px; font-weight: 600; color: #3154c9; }
  .more { margin-top: 14px; font-size: 27px; font-weight: 700; color: #3154c9; }
  .when { color: #4a5366; font-size: 27px; }
  section { background: #e7edff; border-radius: 28px; padding: 22px 34px 18px; }
  section h2 { font-size: 38px; font-weight: 800; line-height: 1.1; }
  section div { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px 26px; margin-top: 14px; }
  span { display: flex; align-items: center; gap: 12px; font-size: 25px; white-space: nowrap; }
  span b { min-width: 58px; padding: 7px 10px 3px; border-radius: 10px; background: #292f40; color: #fff; text-align: center; font-size: 28px; line-height: 1.2; }
  span i { margin-left: auto; font-style: normal; font-weight: 800; font-size: 29px; }
  /* The way to the site is what the post is for: the largest text after the title. */
  footer { padding: 26px 72px 24px; background: #191e2b; color: #fff; text-align: center; }
  footer p { font-size: 35px; font-weight: 700; line-height: 1.15; }
  footer b { display: block; margin: 16px 0 14px; padding: 19px 0 9px; border-radius: 50px; background: #fff; color: #3154c9; font-size: 62px; font-weight: 900; line-height: 1; letter-spacing: -.02em; }
  footer .bio { font-size: 29px; font-weight: 600; }
  footer small { display: block; margin-top: 10px; color: #c3cad9; font-size: 22px; }
  </style><header>${logo}<h1>Perturbations TEC</h1><p>${esc(dateText(m.at).replace(/^./, c => c.toUpperCase()))}</p></header>
  <main>${items ? `<div><ul>${items}</ul>${m.more ? `<p class="more">${moreText(m.more)}</p>` : ""}</div>` : ""}${cancelled}</main>
  <footer><p>Votre bus est-il à l’heure ? Suivez-le en direct</p><b>${esc(SITE)}</b><p class="bio">Lien dans ${network === "instagram" ? "la bio" : "le texte"}, gratuit et sans compte</p><small>Situation relevée à ${hourText(m.at)}. Compte non officiel, sans lien avec le TEC.</small></footer></html>`;
}

/** The picture, 1080 × 1350 (4:5) in JPEG as Instagram wants it. Drops the last disruptions until everything fits. */
async function draw(m: Morning, network: Network): Promise<{ image: Buffer; shown: Morning }> {
  const browser = await chromium.launch();
  try {
    const tab = await browser.newPage({ viewport: { width: 1080, height: 1350 } });
    for (let shown = m; ; shown = { ...shown, items: shown.items.slice(0, -1), more: shown.more + 1 }) {
      await tab.setContent(page(shown, network));
      await tab.evaluate(() => document.fonts.ready);
      const fits = await tab.evaluate(() => {
        const main = document.querySelector("main")!;
        const used = [...main.children].reduce((sum, e) => sum + e.getBoundingClientRect().height + 36, 36);
        return used <= main.clientHeight && document.documentElement.scrollHeight <= 1350;
      });
      if (fits) return { image: await tab.screenshot({ type: "jpeg", quality: 92 }), shown };
      if (!shown.items.length) throw new Error("L’image déborde même sans perturbation.");
    }
  } finally { await browser.close(); }
}

const feed = decodeFeed(options.feed ? new Uint8Array(readFileSync(options.feed)) : await download());
const at = options.at ? Date.parse(options.at) : options.feed ? feed.timestamp * 1000 : Date.now();
if (Number.isNaN(at)) throw new Error("--at : date illisible");
if (!options.feed && Date.now() - feed.timestamp * 1000 > MAX_AGE) throw new Error(`Données trop anciennes : ${new Date(feed.timestamp * 1000).toISOString()}`);
if (feed.alerts.length < MIN_ALERTS) throw new Error(`Flux incomplet : ${feed.alerts.length} perturbations`);

const morning = selectMorning(feed.alerts, at);
const { image, shown } = await draw(morning, "instagram"), facebook = await draw(morning, "facebook");
const text = caption(shown, SITE);
mkdirSync(options.output, { recursive: true });
writeFileSync(join(options.output, "image.jpg"), image);
writeFileSync(join(options.output, "legende.txt"), text);
writeFileSync(join(options.output, "image-facebook.jpg"), facebook.image);
writeFileSync(join(options.output, "legende-facebook.txt"), caption(facebook.shown, SITE_URL, "facebook"));
writeFileSync(join(options.output, "selection.json"), JSON.stringify(morning, null, 2));

const verdict = morning.publish ? "Ce matin, un post serait publié." : "Matin calme : rien ne serait publié.";
console.log(`${verdict}\n\n${text}`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `publish=${morning.publish}\n`);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${verdict}\n\nL’image est dans l’artefact ci-dessous.\n\n~~~text\n${text}\n~~~\n`);
}
