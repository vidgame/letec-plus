// Minimal GTFS-Realtime decoder: only the TripUpdate fields the delay collector needs.
// Field numbers follow gtfs-realtime.proto. Unknown fields are skipped, so newer feeds still decode.
//
// Written for the Worker's CPU budget: one TEC trip-update (~0.8 MB, ~1 700 trips, ~13 000 stops) is decoded every
// collection. Plain loops over (start, end) offsets, no generator, no sub-reader object per message and no BigInt
// on the hot path: the first version spent most of its time in the garbage collector and in BigInt for the
// negative delays (an int32 below zero takes 10 bytes on the wire).

export const StopRelationship = { SCHEDULED: 0, SKIPPED: 1, NO_DATA: 2 };
export const TripRelationship = { SCHEDULED: 0, ADDED: 1, UNSCHEDULED: 2, CANCELED: 3 };

const decoder = new TextDecoder();

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.pos = 0;
  }

  // Unsigned varint as a Number. Exact up to 2^53, which covers every field read here (times are ~2^31).
  varint() {
    const bytes = this.bytes;
    let byte = bytes[this.pos++];
    if (byte < 0x80) return byte;
    let result = byte & 0x7f;
    let factor = 128;
    for (let i = 1; i < 10; i++) {
      if (this.pos >= bytes.length) throw new Error("Varint tronqué");
      byte = bytes[this.pos++];
      result += (byte & 0x7f) * factor;
      if (byte < 0x80) return result;
      factor *= 128;
    }
    throw new Error("Varint invalide");
  }

  // int32: negative values are sign-extended to 10 bytes. Only the low 32 bits matter: the first 5 bytes.
  int32() {
    const bytes = this.bytes;
    let low = 0;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= bytes.length) throw new Error("Varint tronqué");
      const byte = bytes[this.pos++];
      if (i < 5) low |= (byte & 0x7f) << (7 * i);
      if (byte < 0x80) return low | 0;
    }
    throw new Error("Varint invalide");
  }

  // Returns the end offset of the length-delimited field that starts here.
  end(limit) {
    const length = this.varint();
    const end = this.pos + length;
    if (end > limit) throw new Error("Message tronqué");
    return end;
  }

  string(limit) {
    const end = this.end(limit);
    const value = decoder.decode(this.bytes.subarray(this.pos, end));
    this.pos = end;
    return value;
  }

  skip(wireType, limit) {
    if (wireType === 0) this.varint();
    else if (wireType === 1) this.pos += 8;
    else if (wireType === 2) this.pos = this.end(limit);
    else if (wireType === 5) this.pos += 4;
    else throw new Error(`Type de champ protobuf non géré : ${wireType}`);
    if (this.pos > limit) throw new Error("Champ tronqué");
  }
}

/** Decodes a FeedMessage and returns { timestamp, fullDataset, tripUpdates }. Vehicles and alerts are ignored. */
export function decodeTripUpdates(buffer) {
  const r = new Reader(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));
  const limit = r.bytes.length;
  const feed = { timestamp: null, fullDataset: true, tripUpdates: [] };
  while (r.pos < limit) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 1 && wire === 2) header(r, r.end(limit), feed);
    else if (field === 2 && wire === 2) {
      const update = entity(r, r.end(limit));
      if (update) feed.tripUpdates.push(update);
    } else r.skip(wire, limit);
  }
  return feed;
}

function header(r, end, feed) {
  while (r.pos < end) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 2 && wire === 0) feed.fullDataset = r.varint() === 0;
    else if (field === 3 && wire === 0) feed.timestamp = r.varint();
    else r.skip(wire, end);
  }
}

function entity(r, end) {
  let deleted = false;
  let update = null;
  while (r.pos < end) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 2 && wire === 0) deleted = r.varint() !== 0;
    else if (field === 3 && wire === 2) update = tripUpdate(r, r.end(end));
    else r.skip(wire, end);
  }
  return deleted ? null : update;
}

function tripUpdate(r, end) {
  const update = { trip: null, stops: [], timestamp: null, delay: null };
  while (r.pos < end) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 1 && wire === 2) update.trip = trip(r, r.end(end));
    else if (field === 2 && wire === 2) update.stops.push(stopTimeUpdate(r, r.end(end)));
    else if (field === 4 && wire === 0) update.timestamp = r.varint();
    else if (field === 5 && wire === 0) update.delay = r.int32();
    else r.skip(wire, end);
  }
  update.trip ??= { tripId: "", startTime: "", startDate: "", relationship: 0, routeId: "", directionId: null };
  return update;
}

function trip(r, end) {
  const result = { tripId: "", startTime: "", startDate: "", relationship: 0, routeId: "", directionId: null };
  while (r.pos < end) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 1 && wire === 2) result.tripId = r.string(end);
    else if (field === 2 && wire === 2) result.startTime = r.string(end);
    else if (field === 3 && wire === 2) result.startDate = r.string(end);
    else if (field === 4 && wire === 0) result.relationship = r.varint();
    else if (field === 5 && wire === 2) result.routeId = r.string(end);
    else if (field === 6 && wire === 0) result.directionId = r.varint();
    else r.skip(wire, end);
  }
  return result;
}

function stopTimeUpdate(r, end) {
  const result = { sequence: null, stopId: "", arrival: null, departure: null, relationship: 0 };
  while (r.pos < end) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 1 && wire === 0) result.sequence = r.varint();
    else if (field === 2 && wire === 2) result.arrival = stopTimeEvent(r, r.end(end));
    else if (field === 3 && wire === 2) result.departure = stopTimeEvent(r, r.end(end));
    else if (field === 4 && wire === 2) result.stopId = r.string(end);
    else if (field === 5 && wire === 0) result.relationship = r.varint();
    else r.skip(wire, end);
  }
  return result;
}

function stopTimeEvent(r, end) {
  let delay = null;
  let time = null;
  while (r.pos < end) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 1 && wire === 0) delay = r.int32();
    else if (field === 2 && wire === 0) time = r.varint();
    else r.skip(wire, end);
  }
  return delay === null && time === null ? null : { delay, time };
}
