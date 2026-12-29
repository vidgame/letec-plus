// Tiny GTFS-Realtime encoder for the tests: only the fields src/gtfsrt.ts reads.
const enc = new TextEncoder();

function varint(n: number): number[] {
  const out: number[] = [];
  let v = BigInt.asUintN(64, BigInt(Math.trunc(n)));
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v) byte |= 0x80;
    out.push(byte);
  } while (v);
  return out;
}
const key = (field: number, wire: number) => varint(field * 8 + wire);
const int = (field: number, value: number) => [...key(field, 0), ...varint(value)];
const bytes = (field: number, value: number[] | Uint8Array) => [...key(field, 2), ...varint(value.length), ...value];
const text = (field: number, value: string) => bytes(field, enc.encode(value));
const float = (field: number, value: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setFloat32(0, value, true);
  return [...key(field, 5), ...b];
};

export interface TripUpdateSpec { tripId: string; startDate: string; routeId?: string; delay?: number; canceled?: boolean; stops?: { sequence: number; stopId: string; delay?: number }[] }
export interface VehicleSpec { id: string; label: string; tripId: string; startDate: string; routeId?: string; lat: number; lon: number; sequence?: number }
export interface AlertSpec { id: string; header: string; description: string; routes?: string[]; stops?: string[]; start?: number; end?: number }

const tripDescriptor = (t: { tripId: string; startDate: string; routeId?: string; canceled?: boolean }) =>
  bytes(1, [...text(1, t.tripId), ...text(3, t.startDate), ...(t.routeId ? text(5, t.routeId) : []), ...(t.canceled ? int(4, 3) : [])]);
const translation = (value: string) => bytes(1, [...text(1, value), ...text(2, "fr")]);

export function encodeFeed(timestamp: number, entities: { trips?: TripUpdateSpec[]; vehicles?: VehicleSpec[]; alerts?: AlertSpec[] }): Uint8Array {
  const out: number[] = [...bytes(1, [...text(1, "2.0"), ...int(3, timestamp)])];
  for (const t of entities.trips ?? []) {
    const body = [...tripDescriptor(t), ...int(4, timestamp), ...(t.delay !== undefined ? int(5, t.delay) : [])];
    // Without a delay, the stop is marked NO_DATA, as the TEC does for most stops ahead of a bus.
    for (const s of t.stops ?? []) body.push(...bytes(2, [...int(1, s.sequence),
      ...(s.delay === undefined ? [] : [...bytes(2, int(1, s.delay)), ...bytes(3, int(1, s.delay))]), ...text(4, s.stopId), ...(s.delay === undefined ? int(5, 2) : [])]));
    out.push(...bytes(2, [...text(1, `tu-${t.tripId}`), ...bytes(3, body)]));
  }
  for (const v of entities.vehicles ?? []) {
    const body = [...tripDescriptor(v), ...bytes(2, [...float(1, v.lat), ...float(2, v.lon)]),
      ...(v.sequence !== undefined ? int(3, v.sequence) : []), ...int(5, timestamp), ...bytes(8, [...text(1, v.id), ...text(2, v.label)])];
    out.push(...bytes(2, [...text(1, v.id), ...bytes(4, body)]));
  }
  for (const a of entities.alerts ?? []) {
    const informed = [...(a.routes ?? []).map(r => bytes(5, text(2, r))), ...(a.stops ?? []).map(s => bytes(5, text(5, s)))].flat();
    const body = [...bytes(1, [...int(1, a.start ?? 0), ...int(2, a.end ?? 0)]), ...informed,
      ...bytes(10, translation(a.header)), ...bytes(11, translation(a.description))];
    out.push(...bytes(2, [...text(1, a.id), ...bytes(5, body)]));
  }
  return new Uint8Array(out);
}
