// Short addresses of lines: "tec/liege/8", at the root of the site (halte.norlide.com/tec/liege/8).
//
// Many lines share a number (seven TEC lines are called 25), so an address is the network, its zone, then the number.
// Used by the app and, at build time, by tools/assemble_site.mjs, which writes a page for each address: no browser
// code here. An address must keep opening the same line: add zones, do not rename them.

interface Line { short: string; id: string; network: number }
interface Network { id: string; route: string; edition: RegExp }
export interface Lines { routes: Line[]; networks: Network[] }
export interface Zone { slug: string; name: string }

/** How the ids of a network's lines start in each of its zones. A network whose numbers are unique needs none. The TEC
 *  has its own division, close to the provinces; Hainaut is split, its parts use the same numbers. */
const ZONES: Record<string, [prefix: RegExp, zone: Zone][]> = {
  tec: [
    [/^B/, { slug: "brabant", name: "Brabant wallon" }],
    [/^C/, { slug: "charleroi", name: "Charleroi" }],
    [/^H1/, { slug: "mons", name: "Mons" }],
    [/^H2/, { slug: "la-louviere", name: "La Louvière (Centre)" }],
    [/^H4/, { slug: "tournai", name: "Tournai, Mouscron" }],
    [/^L/, { slug: "liege", name: "Liège, Verviers" }],
    [/^N/, { slug: "namur", name: "Namur" }],
    [/^X/, { slug: "luxembourg", name: "Luxembourg" }],
  ],
  // De Lijn numbers its lines province by province. The STIB's numbers are unique.
  delijn: [
    [/^1/, { slug: "antwerpen", name: "Antwerpen" }],
    [/^2/, { slug: "oost-vlaanderen", name: "Oost-Vlaanderen" }],
    [/^3/, { slug: "vlaams-brabant", name: "Vlaams-Brabant" }],
    [/^4/, { slug: "limburg", name: "Limburg" }],
    [/^5/, { slug: "west-vlaanderen", name: "West-Vlaanderen" }],
  ],
};

/** The line's id without its network nor the edition of its timetable, which changes with each one: "L0008". */
const codeOf = (m: Lines, r: Line) => r.id.slice(m.networks[r.network].route.length).replace(m.networks[r.network].edition, "");
export const zoneOf = (m: Lines, r: Line) => ZONES[m.networks[r.network].id]?.find(([prefix]) => prefix.test(codeOf(m, r)))?.[1];

/** A line number in an address: "10/2" → "10-2"; "8/" (a line of its own beside the 8) → "8-barre"; "29'" → "29-prime". */
export const numberSlug = (short: string) => short.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim()
  .replace(/\/$/, "-barre").replace(/'$/, "-prime").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export interface LineAddresses {
  /** Address of each line, by index. None for a second edition of a line: the address opens the first. */
  of: (string | undefined)[];
  /** Lines an address may mean: several for "tec/25", none when unknown. */
  find(address: string): number[];
  /** Addresses that name a number only, and the lines that have it. */
  numbers: Map<string, number[]>;
}

const known = new WeakMap<Lines, LineAddresses>();
export function lineAddresses(m: Lines): LineAddresses {
  const kept = known.get(m);
  if (kept) return kept;
  const codes = new Map<string, number>(), numbers = new Map<string, number[]>(), zoned = new Map<string, number[]>();
  const add = (map: Map<string, number[]>, key: string, index: number) => { map.set(key, [...map.get(key) ?? [], index]); };
  const names = m.routes.map((r, index) => {
    const network = m.networks[r.network].id, code = `${network}/${codeOf(m, r).toLowerCase()}`;
    if (codes.has(code)) return undefined;
    codes.set(code, index);
    const number = numberSlug(r.short), zone = zoneOf(m, r);
    if (!number) return { code };
    add(numbers, `${network}/${number}`, index);
    if (zone) add(zoned, `${network}/${zone.slug}/${number}`, index);
    return { code, number: `${network}/${number}`, zoned: zone && `${network}/${zone.slug}/${number}` };
  });
  const alone = (map: Map<string, number[]>, key?: string) => key !== undefined && map.get(key)?.length === 1 ? key : undefined;
  const addresses: LineAddresses = {
    // Two lines of the same number in the same zone, should it happen: each goes by its code ("tec/l0008").
    of: names.map(n => n && (n.zoned ? alone(zoned, n.zoned) : alone(numbers, n.number)) || n?.code),
    find(address) {
      const key = address.toLowerCase().replace(/\/+$/, "");
      const code = codes.get(key);
      return zoned.get(key) ?? numbers.get(key) ?? (code === undefined ? [] : [code]);
    },
    numbers,
  };
  known.set(m, addresses);
  return addresses;
}
