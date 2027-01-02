// The pages of the lines for search engines: /lignes/stib/92, /en/lines/stib/92, /nl/lijnen/mivb/92, and the list of each
// network's lines. Plain HTML written at each publication of the timetables, from the files the app reads; the app itself
// does not use them, and the short addresses (/stib/92) still open it at once. Called by tools/assemble_site.mjs.
import { existsSync, readFileSync } from "node:fs";
import { APP_NAME, SITE_URL, type Lang } from "../src/app.ts";
import { canBoard, directions, meta, route, setDataBase, stops, type Direction, type Route } from "../src/data.ts";
import { lineAddresses } from "../src/lines.ts";
import { addDays, clock, daysBetween } from "../src/time.ts";

/** Networks that have these pages. Another one: add it here, with its name, its region and its word in the address, in each language. */
const NETWORKS: Record<string, Record<Lang, { name: string; place: string; path: string }>> = {
  stib: { fr: { name: "STIB", place: "Bruxelles", path: "stib" }, en: { name: "STIB", place: "Brussels", path: "stib" }, nl: { name: "MIVB", place: "Brussel", path: "mivb" } },
};
export const FOLDERS: Record<Lang, string> = { fr: "lignes", en: "en/lines", nl: "nl/lijnen" };
const LOCALES = { fr: "fr-BE", en: "en-GB", nl: "nl-BE" };
const HOMES = { fr: "/", en: "/en/", nl: "/nl/" };

type Kind = "metro" | "tram" | "bus" | "night";
const TEXTS = {
  fr: {
    kinds: { metro: "Métro", tram: "Tram", bus: "Bus", night: "Bus de nuit" }, groups: { metro: "Métro", tram: "Tram", bus: "Bus", night: "Bus de nuit (Noctis)" },
    skip: "Aller au contenu", open: "Ouvrir l’app", live: "Voir les départs en direct",
    title: (net: string, kind: string, n: string, way: string) => `${kind} ${n} ${net} : horaires et arrêts, ${way}`,
    description: (net: string, kind: string, n: string, way: string, count: number, place: string) => `${kind} ${n} de la ${net} à ${place}, ${way} : ${count} arrêts, premiers et derniers départs, fréquence et départs en direct. Gratuit, non officiel.`,
    intro: (net: string, kind: string, n: string, from: string, to: string, place: string) => `Le ${kind.toLowerCase()} ${n} de la ${net} relie ${from} à ${to}, à ${place}. Ses arrêts et ses horaires sont ci-dessous ; l’app montre les prochains départs et les véhicules sur la carte.`,
    hours: "Premiers et derniers départs", stops: "Arrêts", towards: (x: string) => `Vers ${x}`, from: (x: string) => `Départs de ${x}`,
    day: "Jour", first: "Premier", last: "Dernier", every: "En journée, environ", week: "Semaine", none: "Ne circule pas", next: "Après minuit : la nuit qui suit le jour indiqué.",
    minutes: (n: number) => `toutes les ${n} min`, oneMinute: "chaque minute", change: "Correspondances",
    note: (date: string) => `Horaires prévus, publiés le ${date}. Ils changent pendant les congés, les jours fériés et les travaux : l’app donne ceux de chaque jour.`,
    independent: (net: string) => `${APP_NAME} est une application indépendante, sans lien avec la ${net}.`,
    all: (net: string) => `Toutes les lignes de la ${net}`,
    listTitle: (net: string, place: string) => `Lignes de la ${net} à ${place} : métro, tram et bus`,
    listDescription: (net: string, place: string, count: number) => `Les ${count} lignes de métro, de tram et de bus de la ${net} à ${place} : trajet, arrêts, premiers et derniers départs, et départs en direct.`,
    listIntro: "Choisissez une ligne pour voir ses arrêts, ses premiers et derniers départs et sa fréquence.",
    source: "Horaires : STIB-MIVB, via Belgian Mobility.", privacy: "Confidentialité de l’app", privacyAt: "/confidentialite/", home: "Accueil", lines: "Lignes",
  },
  en: {
    kinds: { metro: "Metro", tram: "Tram", bus: "Bus", night: "Night bus" }, groups: { metro: "Metro", tram: "Tram", bus: "Bus", night: "Night bus (Noctis)" },
    skip: "Skip to content", open: "Open the app", live: "See live departures",
    title: (net: string, kind: string, n: string, way: string) => `${net} ${kind.toLowerCase()} ${n}: timetable and stops, ${way}`,
    description: (net: string, kind: string, n: string, way: string, count: number, place: string) => `${net} ${kind.toLowerCase()} ${n} in ${place}, ${way}: ${count} stops, first and last departures, frequency and live departures. Free, unofficial.`,
    intro: (net: string, kind: string, n: string, from: string, to: string, place: string) => `${net} ${kind.toLowerCase()} ${n} runs between ${from} and ${to} in ${place}. Its stops and times are below; the app shows the next departures and the vehicles on the map.`,
    hours: "First and last departures", stops: "Stops", towards: (x: string) => `To ${x}`, from: (x: string) => `Departures from ${x}`,
    day: "Day", first: "First", last: "Last", every: "Daytime, about", week: "Weekdays", none: "No service", next: "After midnight: the night that follows the day shown.",
    minutes: (n: number) => `every ${n} min`, oneMinute: "every minute", change: "Connections",
    note: (date: string) => `Scheduled times, published on ${date}. They change during holidays and works: the app gives those of each day.`,
    independent: (net: string) => `${APP_NAME} is an independent app with no link to ${net}.`,
    all: (net: string) => `All ${net} lines`,
    listTitle: (net: string, place: string) => `${net} lines in ${place}: metro, tram and bus`,
    listDescription: (net: string, place: string, count: number) => `The ${count} metro, tram and bus lines of ${net} in ${place}: route, stops, first and last departures, and live departures.`,
    listIntro: "Choose a line to see its stops, its first and last departures and how often it runs.",
    source: "Timetables: STIB-MIVB, via Belgian Mobility.", privacy: "Privacy of the app", privacyAt: "/en/privacy/", home: "Home", lines: "Lines",
  },
  nl: {
    kinds: { metro: "Metro", tram: "Tram", bus: "Bus", night: "Nachtbus" }, groups: { metro: "Metro", tram: "Tram", bus: "Bus", night: "Nachtbus (Noctis)" },
    skip: "Naar de inhoud", open: "Open de app", live: "Bekijk de vertrekken live",
    title: (net: string, kind: string, n: string, way: string) => `${kind} ${n} ${net}: dienstregeling en haltes, ${way}`,
    description: (net: string, kind: string, n: string, way: string, count: number, place: string) => `${kind} ${n} van de ${net} in ${place}, ${way}: ${count} haltes, eerste en laatste vertrek, frequentie en live vertrekken. Gratis, niet-officieel.`,
    intro: (net: string, kind: string, n: string, from: string, to: string, place: string) => `${kind} ${n} van de ${net} rijdt tussen ${from} en ${to} in ${place}. De haltes en uren staan hieronder; de app toont de volgende vertrekken en de voertuigen op de kaart.`,
    hours: "Eerste en laatste vertrek", stops: "Haltes", towards: (x: string) => `Naar ${x}`, from: (x: string) => `Vertrek vanaf ${x}`,
    day: "Dag", first: "Eerste", last: "Laatste", every: "Overdag, ongeveer", week: "Weekdagen", none: "Rijdt niet", next: "Na middernacht: de nacht na de vermelde dag.",
    minutes: (n: number) => `om de ${n} min.`, oneMinute: "elke minuut", change: "Overstappen",
    note: (date: string) => `Geplande uren, gepubliceerd op ${date}. Ze veranderen tijdens vakanties, feestdagen en werken: de app geeft die van elke dag.`,
    independent: (net: string) => `${APP_NAME} is een onafhankelijke app zonder band met de ${net}.`,
    all: (net: string) => `Alle lijnen van de ${net}`,
    listTitle: (net: string, place: string) => `Lijnen van de ${net} in ${place}: metro, tram en bus`,
    listDescription: (net: string, place: string, count: number) => `De ${count} metro-, tram- en buslijnen van de ${net} in ${place}: traject, haltes, eerste en laatste vertrek, en live vertrekken.`,
    listIntro: "Kies een lijn om de haltes, het eerste en laatste vertrek en de frequentie te zien.",
    source: "Dienstregeling: STIB-MIVB, via Belgian Mobility.", privacy: "Privacy van de app", privacyAt: "/nl/privacy/", home: "Startpagina", lines: "Lijnen",
  },
};
const LANGS = Object.keys(TEXTS) as Lang[];

const esc = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const kindOf = (r: Route): Kind => r.type === 1 ? "metro" : r.type === 0 ? "tram" : /^N\d/.test(r.short) ? "night" : "bus";
const dayOfWeek = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
/** How bright a colour is, as the accessibility rules count it. */
const light = (colour: string) => [1, 3, 5].map(i => parseInt(colour.slice(i, i + 2), 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
/** The network's own text colour, or black where its white cannot be read (STIB orange and light green). */
const inkOn = (r: Route) => { const [low, high] = [light(r.color), light(r.text)].sort((a, b) => a - b); return (high + .05) / (low + .05) < 4.5 && light(r.color) > .179 ? "#000000" : r.text; };
const colourOf = (r: Route) => `c${r.color.slice(1).toLowerCase()}-${r.text.slice(1).toLowerCase()}`;

export interface Page { path: string; text: string }

/** The pages of every network that has some, from the timetables in `data`; `shell` is a built page of the site, for its style sheet. */
export async function linePages(data: string, shell: string): Promise<{ files: Page[]; addresses: string[] }> {
  const files: Page[] = [], addresses: string[] = [];
  const style = /<link rel="stylesheet"[^>]*href="([^"]+)"/.exec(shell)?.[1];
  const logo = /<svg data-name="halte"[\s\S]*?<\/svg>/.exec(shell)?.[0];
  if (!style || !logo) throw new Error("the presentation page has no style sheet or no logo");
  const browserFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const file = `${data}/${String(url).slice("disk://".length).split("?")[0]}`;
    return existsSync(file) ? new Response(readFileSync(file)) : new Response("", { status: 404 });
  }) as typeof fetch;
  try {
    const published = JSON.parse(readFileSync(`${data}/version.json`, "utf8")).networks as { id: string }[];
    for (const { id } of published) if (NETWORKS[id]) await network(id);
  } finally { globalThis.fetch = browserFetch; }
  return { files, addresses };

  async function network(id: string) {
    setDataBase("disk://", [id]);
    const m = await meta(), s = await stops(), { of } = lineAddresses(m);
    const nl: Record<string, string> = JSON.parse(readFileSync(`${data}/${id}/index-${(JSON.parse(readFileSync(`${data}/version.json`, "utf8")).networks as { id: string; index: string }[]).find(n => n.id === id)!.index}.json`, "utf8")).nl ?? {};
    const say = (name: string, lang: Lang) => lang === "nl" ? nl[name] ?? name : name;
    const runs = (service: number, date: string) => m.services[service][daysBetween(m.day0, date)] === "1";

    // Buses that replace a metro or a tram for a while (M1, T39) have no page: it would be gone before anyone finds it.
    const all = (await Promise.all(m.routes.filter(r => of[r.index] && !/^[MT]\d/.test(r.short)).map(async r => ({ r, ways: directions((await route(r.index)).patterns) }))));
    // The days shown: the next Saturday and Sunday, and the next weekday that is not a holiday (as many trips as the busiest, or nearly).
    const ahead = Array.from({ length: 14 }, (_, i) => addDays(m.published, i));
    const weekdays = ahead.filter(d => dayOfWeek(d) % 6), count = new Map(weekdays.map(d => [d, all.reduce((sum, { ways }) => sum + ways.reduce((n, w) => n + w.patterns.reduce((k, p) => k + p.trips.filter(t => runs(t.service, d)).length, 0), 0), 0)]));
    const busiest = Math.max(...count.values());
    const days = [weekdays.find(d => count.get(d)! >= busiest * .9)!, ahead.find(d => dayOfWeek(d) === 6)!, ahead.find(d => dayOfWeek(d) === 0)!];

    /** Departures from the usual first stop, those of the short trips that call there too. */
    const departures = (way: Direction, date: string) => way.patterns.flatMap(p => {
      const at = p.stops.indexOf(way.main.stops[0]);
      return at < 0 || at === p.stops.length - 1 || !canBoard(p, at) ? [] : p.trips.filter(t => runs(t.service, date)).map(t => t.times[at]);
    }).sort((a, b) => a - b);
    const lines = all.map(({ r, ways }) => ({ r, ways: ways.map(way => ({ way, times: days.map(d => departures(way, d)) })).filter(w => w.times.some(t => t.length)) }))
      .filter(l => l.ways.length);
    const slug = (r: Route) => of[r.index]!; // "stib/92", the address in the app
    const listPath = (l: Lang) => `${FOLDERS[l]}/${NETWORKS[id][l].path}/`;
    const linePath = (l: Lang, r: Route) => listPath(l) + slug(r).slice(id.length + 1); // "nl/lijnen/mivb/92"
    const withPage = new Map(lines.map(l => [l.r.index, l]));

    for (const lang of LANGS) {
      const t = TEXTS[lang], { name, place } = NETWORKS[id][lang], list = listPath(lang);
      const stopName = (stop: number) => say(s.name[stop], lang);
      const ends = ({ ways: [{ way }] }: typeof lines[number]) => [stopName(way.main.stops[0]), stopName(way.main.stops.at(-1)!)];
      const badge = (r: Route) => `<span class="num ${colourOf(r)}">${esc(r.short)}</span>`;
      const date = (d: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALES[lang], { timeZone: "UTC", ...options }).format(new Date(`${d}T12:00:00Z`)).replace(/^1 (?=\D)/, lang === "fr" ? "1er " : "1 ");
      const write = (folderPath: (l: Lang) => string, file: string, title: string, whole: string, crumbs: [string, string][], app: string, body: string) => {
        addresses.push(`${SITE_URL}${folderPath(lang)}`);
        // Search engines cut beyond about 160 characters: the last sentence goes first.
        const description = whole.length > 160 ? whole.replace(/(?<=\.) [^.]+\.$/, "") : whole;
        const alternate = (l: string, of: Lang) => `  <link rel="alternate" hreflang="${l}" href="${SITE_URL}${folderPath(of)}">\n`;
        const trail = JSON.stringify({ "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: crumbs.map(([text, path], i) => ({ "@type": "ListItem", position: i + 1, name: text, item: SITE_URL + path.slice(1) })) }).replaceAll("<", "\\u003c");
        files.push({ path: file, text: `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${esc(title)} | ${esc(APP_NAME)}</title>
  <meta name="description" content="${esc(description)}">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#3154c9">
  <link rel="canonical" href="${SITE_URL}${folderPath(lang)}">
${LANGS.map(l => alternate(l, l)).join("")}${alternate("x-default", "fr")}  <script src="/langue.js"></script>
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="${esc(APP_NAME)}">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${SITE_URL}${folderPath(lang)}">
  <meta property="og:image" content="${SITE_URL}img/partage${lang === "fr" ? "" : `-${lang}`}.png">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/icon-192.png">
  <link rel="stylesheet" href="${new URL(style!, "http://x/").pathname}">
  <link rel="stylesheet" href="/lignes/${id}.css">
  <script type="application/ld+json">${trail}</script>
</head>
<body>
  <a class="skip" href="#contenu">${t.skip}</a>
  <div class="hero plain">
    <header>
      <a class="brand" href="${HOMES[lang]}">${logo}</a>
      <nav class="langs" aria-label="${{ fr: "Langue", en: "Language", nl: "Taal" }[lang]}">${LANGS.filter(l => l !== lang).map(l => `<a class="lang" href="/${folderPath(l)}" hreflang="${l}" lang="${l}" data-lang="${l}" aria-label="${{ fr: "FR, français", en: "EN, English", nl: "NL, Nederlands" }[l]}">${l.toUpperCase()}</a>`).join("")}</nav>
      <a class="open-small" href="${esc(app)}">${t.open}</a>
    </header>
${body}
  </main>
  <footer>
    <p>${t.independent(name)}</p>
    <p>${t.source}</p>
    <p><a href="${HOMES[lang]}">${t.home}</a> · <a href="${t.privacyAt}">${t.privacy}</a></p>
  </footer>
</body>
</html>
` });
      };

      for (const line of lines) {
        const { r, ways } = line, kind = t.kinds[kindOf(r)], [from, to] = ends(line), way = `${from} – ${to}`;
        const folderPath = (l: Lang) => linePath(l, r), app = `/app/?lang=${lang}#${slug(r)}`;
        const table = ({ way: w, times }: typeof ways[number]) => `
        <section>
          <h3>${esc(t.towards(stopName(w.main.stops.at(-1)!)))}</h3>
          <p class="from">${esc(t.from(stopName(w.main.stops[0])))}</p>
          <table>
            <thead><tr><th scope="col">${t.day}</th><th scope="col">${t.first}</th><th scope="col">${t.last}</th><th scope="col">${t.every}</th></tr></thead>
            <tbody>${days.map((d, i) => {
          const list = times[i];
          const noon = list.filter(x => x >= 540 && x < 1020), gaps = noon.slice(1).map((x, k) => x - noon[k]).sort((a, b) => a - b), gap = gaps.length > 3 ? Math.round(gaps[gaps.length >> 1]) : 0;
          const label = i ? date(d, { weekday: "long" }) : t.week;
          return `<tr><th scope="row">${label[0].toUpperCase() + label.slice(1)} <small>${date(d, { day: "numeric", month: "long" })}</small></th>${list.length
            ? `<td>${clock(list[0])}</td><td>${clock(list.at(-1)!)}</td><td>${gap > 1 ? t.minutes(gap) : gap ? t.oneMinute : "–"}</td>` : `<td colspan="3">${t.none}</td>`}</tr>`;
        }).join("")}</tbody>
          </table>${times.some(list => list.length && list.at(-1)! >= 1440) ? `
          <p class="from">${t.next}</p>` : ""}
        </section>`;
        const route = ({ way: w }: typeof ways[number]) => `
        <section>
          <h3>${esc(t.towards(stopName(w.main.stops.at(-1)!)))}</h3>
          <ol class="stops">${[...w.main.stops].map(stop => {
          const others = [...new Set(s.placeStops[s.place[stop]].flatMap(x => s.routes[x]))].filter(x => x !== r.index && withPage.has(x)).sort((a, b) => Number(kindOf(withPage.get(a)!.r) === "night") - Number(kindOf(withPage.get(b)!.r) === "night") || a - b);
          return `<li>${esc(stopName(stop))}${others.length ? ` <span class="change"><span class="sr">${t.change} : </span>${others.map(x => { const o = withPage.get(x)!.r; return `<a href="/${linePath(lang, o)}"><span class="sr">${esc(t.kinds[kindOf(o)])} </span>${badge(o)}</a>`; }).join(" ")}</span>` : ""}</li>`;
        }).join("")}</ol>
        </section>`;
        write(folderPath, `${folderPath(lang)}.html`, t.title(name, kind, r.short, way), t.description(name, kind, r.short, way, ways[0].way.main.stops.length, place),
          [[t.home, HOMES[lang]], [t.all(name), `/${list}`], [`${kind} ${r.short}`, `/${folderPath(lang)}`]], app, `    <section class="pitch line-pitch" aria-labelledby="titre">
      <h1 id="titre">${esc(kind)} ${badge(r)} <span class="way">${esc(way)}</span></h1>
      <p>${esc(t.intro(name, kind, r.short, from, to, place))}</p>
      <a class="button" href="${esc(app)}">${t.live}</a>
    </section>
  </div>
  <main id="contenu" class="line-page">
    <h2>${t.hours}</h2>
    <div class="ways">${ways.map(table).join("")}
    </div>
    <p class="note">${esc(t.note(date(m.published, { day: "numeric", month: "long", year: "numeric" })))}</p>
    <h2>${t.stops}</h2>
    <div class="ways">${ways.map(route).join("")}
    </div>
    <p class="note"><a href="/${list}">${esc(t.all(name))}</a></p>`);
      }

      const groups = (["metro", "tram", "bus", "night"] as Kind[]).map(k => [k, lines.filter(l => kindOf(l.r) === k)] as const).filter(([, l]) => l.length);
      write(listPath, `${list}index.html`, t.listTitle(name, place), t.listDescription(name, place, lines.length), [[t.home, HOMES[lang]], [t.all(name), `/${list}`]], `/app/?lang=${lang}`, `    <section class="pitch line-pitch" aria-labelledby="titre">
      <h1 id="titre">${esc(t.all(name))}</h1>
      <p>${t.listIntro}</p>
    </section>
  </div>
  <main id="contenu" class="line-page">${groups.map(([k, group]) => `
    <h2>${t.groups[k]}</h2>
    <ul class="lines-list">${group.map(l => `<li><a href="/${linePath(lang, l.r)}">${badge(l.r)} <span>${esc(ends(l).join(" – "))}</span></a></li>`).join("")}</ul>`).join("")}`);
    }
    // The strict policy of the pages forbids colours written in them.
    const colours = new Map(lines.map(({ r }) => [colourOf(r), r]));
    files.push({ path: `lignes/${id}.css`, text: [...colours].map(([name, r]) => `.${name}{background:${r.color};color:${inkOn(r)}}`).join("\n") + "\n" });
  }
}
