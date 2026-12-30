// Minimal GTFS-Realtime decoder: only the fields the site shows. No protobuf library, about 3 kB once minified.
import { LANG } from "./i18n.ts";

class Reader {
  pos = 0;
  readonly buf: Uint8Array;
  readonly end: number;
  readonly view: DataView;
  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.end = buf.length;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  /** Unsigned varint as a JS number (exact up to 2^53), with its low 32 bits for int32 fields. */
  varint(): { value: number; low: number } {
    let low = 0, high = 0, shift = 0, byte: number;
    do {
      if (this.pos >= this.end) throw new Error("varint tronqué");
      byte = this.buf[this.pos++];
      if (shift < 28) low |= (byte & 0x7f) << shift;
      else if (shift === 28) { low |= (byte & 0x0f) << 28; high |= (byte & 0x7f) >> 4; }
      else high |= (byte & 0x7f) << (shift - 32);
      shift += 7;
    } while (byte & 0x80 && shift < 70);
    return { value: (high >>> 0) * 4294967296 + (low >>> 0), low: low | 0 };
  }
  bytes(): Uint8Array {
    const length = this.varint().value;
    const start = this.pos;
    this.pos += length;
    if (this.pos > this.end) throw new Error("champ tronqué");
    return this.buf.subarray(start, this.pos);
  }
  skip(wire: number) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.bytes();
    else if (wire === 5) this.pos += 4;
    else throw new Error(`type protobuf ${wire} non géré`);
  }
}

type Fields = (field: number, wire: number, r: Reader) => boolean | void;

/** Calls `onField` for every field; when it returns false (or nothing) the field is skipped. */
function each(buf: Uint8Array, onField: Fields) {
  const r = new Reader(buf);
  while (r.pos < r.end) {
    const key = r.varint().value;
    const field = Math.floor(key / 8), wire = key & 7;
    const start = r.pos;
    if (!onField(field, wire, r) && r.pos === start) r.skip(wire);
  }
}

const text = new TextDecoder();
const str = (r: Reader) => text.decode(r.bytes());
const f32 = (r: Reader) => { const v = r.view.getFloat32(r.pos, true); r.pos += 4; return v; };

export interface TripDescriptor { tripId: string; startDate: string; routeId: string; canceled: boolean }
export interface StopEvent { delay?: number; time?: number }
export interface StopTimeUpdate { sequence?: number; stopId: string; skipped: boolean; noData: boolean; arrival?: StopEvent; departure?: StopEvent }
export interface TripUpdate {
  trip: TripDescriptor; delay?: number; timestamp?: number; stops: StopTimeUpdate[];
  /** Only names the stops it has data for (STIB, De Lijn): the others are as good as marked "no data". */
  sparse?: boolean;
}
export interface Vehicle { id: string; label: string; trip: TripDescriptor; lat: number; lon: number; bearing?: number; timestamp?: number; stopSequence?: number;
  /** Placed from the times of its trip: the network publishes no position (De Lijn). */
  estimated?: boolean;
  /** Seconds late at its next stop, where the position comes from that. */
  delay?: number;
}
export interface Alert { id: string; header: string; description: string; url: string; periods: [number, number][]; routes: string[]; stops: string[];
  /** Its network when it is not the TEC, and the names of the stops concerned, which its text does not give. */
  network?: string; stopNames?: string[];
}
export interface Feed { timestamp: number; tripUpdates: TripUpdate[]; vehicles: Vehicle[]; alerts: Alert[] }

function trip(buf: Uint8Array): TripDescriptor {
  const t: TripDescriptor = { tripId: "", startDate: "", routeId: "", canceled: false };
  each(buf, (f, w, r) => {
    if (f === 1 && w === 2) t.tripId = str(r);
    else if (f === 3 && w === 2) t.startDate = str(r);
    else if (f === 5 && w === 2) t.routeId = str(r);
    else if (f === 4 && w === 0) t.canceled = r.varint().value === 3;
    else return false;
    return true;
  });
  return t;
}

function event(buf: Uint8Array): StopEvent {
  const e: StopEvent = {};
  each(buf, (f, w, r) => {
    if (f === 1 && w === 0) e.delay = r.varint().low;
    else if (f === 2 && w === 0) e.time = r.varint().value;
    else return false;
    return true;
  });
  return e;
}

function stopTimeUpdate(buf: Uint8Array): StopTimeUpdate {
  const s: StopTimeUpdate = { stopId: "", skipped: false, noData: false };
  each(buf, (f, w, r) => {
    if (f === 1 && w === 0) s.sequence = r.varint().value;
    else if (f === 2 && w === 2) s.arrival = event(r.bytes());
    else if (f === 3 && w === 2) s.departure = event(r.bytes());
    else if (f === 4 && w === 2) s.stopId = str(r);
    else if (f === 5 && w === 0) { const v = r.varint().value; s.skipped = v === 1; s.noData = v === 2; }
    else return false;
    return true;
  });
  return s;
}

function tripUpdate(buf: Uint8Array): TripUpdate {
  const u: TripUpdate = { trip: trip(new Uint8Array()), stops: [] };
  each(buf, (f, w, r) => {
    if (f === 1 && w === 2) u.trip = trip(r.bytes());
    else if (f === 2 && w === 2) u.stops.push(stopTimeUpdate(r.bytes()));
    else if (f === 4 && w === 0) u.timestamp = r.varint().value;
    else if (f === 5 && w === 0) u.delay = r.varint().low;
    else return false;
    return true;
  });
  return u;
}

function vehicle(id: string, buf: Uint8Array): Vehicle {
  const v: Vehicle = { id, label: "", trip: trip(new Uint8Array()), lat: NaN, lon: NaN };
  each(buf, (f, w, r) => {
    if (f === 1 && w === 2) v.trip = trip(r.bytes());
    else if (f === 2 && w === 2) each(r.bytes(), (pf, pw, pr) => {
      if (pw !== 5) return false;
      if (pf === 1) v.lat = f32(pr); else if (pf === 2) v.lon = f32(pr); else if (pf === 3) v.bearing = f32(pr); else return false;
      return true;
    });
    else if (f === 3 && w === 0) v.stopSequence = r.varint().value;
    else if (f === 5 && w === 0) v.timestamp = r.varint().value;
    else if (f === 8 && w === 2) each(r.bytes(), (df, dw, dr) => {
      if (df === 2 && dw === 2) { v.label = str(dr); return true; }
    });
    else return false;
    return true;
  });
  return v;
}

/** Picks the text in the language of the app, else in French, else the first one. */
function translated(buf: Uint8Array): string {
  let first = "", french = "", own = "";
  each(buf, (f, w, r) => {
    if (f !== 1 || w !== 2) return false;
    let value = "", language = "";
    each(r.bytes(), (tf, tw, tr) => {
      if (tw !== 2) return false;
      if (tf === 1) value = str(tr); else if (tf === 2) language = str(tr); else return false;
      return true;
    });
    if (!first) first = value;
    if (language.toLowerCase().startsWith("fr") && !french) french = value;
    if (language.toLowerCase().startsWith(LANG) && !own) own = value;
    return true;
  });
  return own || french || first;
}

function alert(id: string, buf: Uint8Array): Alert {
  const a: Alert = { id, header: "", description: "", url: "", periods: [], routes: [], stops: [] };
  each(buf, (f, w, r) => {
    if (w !== 2) return false;
    if (f === 1) {
      let start = 0, end = 0;
      each(r.bytes(), (pf, pw, pr) => {
        if (pw !== 0) return false;
        if (pf === 1) start = pr.varint().value; else if (pf === 2) end = pr.varint().value; else return false;
        return true;
      });
      a.periods.push([start, end]);
    } else if (f === 5) each(r.bytes(), (ef, ew, er) => {
      if (ew !== 2) return false;
      if (ef === 2) a.routes.push(str(er)); else if (ef === 5) a.stops.push(str(er)); else return false;
      return true;
    });
    else if (f === 8) a.url = translated(r.bytes());
    else if (f === 10) a.header = translated(r.bytes());
    else if (f === 11) a.description = translated(r.bytes());
    else return false;
    return true;
  });
  return a;
}

export function decodeFeed(buf: Uint8Array): Feed {
  const feed: Feed = { timestamp: 0, tripUpdates: [], vehicles: [], alerts: [] };
  each(buf, (f, w, r) => {
    if (w !== 2) return false;
    if (f === 1) each(r.bytes(), (hf, hw, hr) => {
      if (hf === 3 && hw === 0) { feed.timestamp = hr.varint().value; return true; }
    });
    else if (f === 2) {
      let id = "", deleted = false;
      const bodies: [number, Uint8Array][] = [];
      each(r.bytes(), (ef, ew, er) => {
        if (ef === 1 && ew === 2) id = str(er);
        else if (ef === 2 && ew === 0) deleted = er.varint().value === 1;
        else if (ew === 2 && (ef === 3 || ef === 4 || ef === 5)) bodies.push([ef, er.bytes()]);
        else return false;
        return true;
      });
      if (deleted) return true;
      for (const [kind, body] of bodies) {
        if (kind === 3) feed.tripUpdates.push(tripUpdate(body));
        else if (kind === 4) feed.vehicles.push(vehicle(id, body));
        else feed.alerts.push(alert(id, body));
      }
    } else return false;
    return true;
  });
  return feed;
}
