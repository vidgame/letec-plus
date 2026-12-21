// Test helpers: a GTFS-RT writer and the Durable Object SQL API on top of node:sqlite.
import { DatabaseSync } from "node:sqlite";

// --- Minimal protobuf writer, enough to build GTFS-RT test feeds. ---
export const varint = value => {
  const out = [];
  let big = BigInt.asUintN(64, BigInt(value));
  do {
    let byte = Number(big & 0x7fn);
    big >>= 7n;
    if (big) byte |= 0x80;
    out.push(byte);
  } while (big);
  return out;
};
const field = (number, value) => {
  if (value === undefined || value === null) return [];
  if (typeof value === "number") return [...varint(number * 8), ...varint(value)];
  const bytes = typeof value === "string" ? [...new TextEncoder().encode(value)] : value;
  return [...varint(number * 8 + 2), ...varint(bytes.length), ...bytes];
};
const event = ({ delay, time }) => [...field(1, delay), ...field(2, time)];
const stop = s => [
  ...field(1, s.sequence), ...(s.arrival ? field(2, event(s.arrival)) : []),
  ...(s.departure ? field(3, event(s.departure)) : []), ...field(4, s.stopId), ...field(5, s.relationship),
];
const tripUpdate = t => [
  ...field(1, [...field(1, t.tripId), ...field(2, t.startTime), ...field(3, t.startDate), ...field(4, t.relationship),
    ...field(5, t.routeId), ...field(6, t.directionId)]),
  ...(t.stops || []).flatMap(s => field(2, stop(s))), ...field(5, t.delay),
];
export const feed = (timestamp, trips) => new Uint8Array([
  ...field(1, [...field(1, "2.0"), ...field(2, 0), ...field(3, timestamp)]),
  ...trips.flatMap((t, i) => field(2, [...field(1, `e${i}`), ...field(3, tripUpdate(t))])),
]);

export function sqlStorage() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...bindings) {
      const statement = db.prepare(query);
      const rows = /^\s*SELECT/i.test(query) ? statement.all(...bindings) : (statement.run(...bindings), []);
      return { toArray: () => rows };
    },
    /** How SQLite would run the query, one step per line. */
    explain: (query, ...bindings) => db.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...bindings).map(row => row.detail).join("\n"),
  };
}

