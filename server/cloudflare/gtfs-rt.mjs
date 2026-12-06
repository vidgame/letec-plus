// Minimal GTFS-Realtime decoder: only the TripUpdate fields the delay collector needs.
// Field numbers follow gtfs-realtime.proto. Unknown fields are skipped, so newer feeds still decode.

export const StopRelationship = { SCHEDULED: 0, SKIPPED: 1, NO_DATA: 2 };
export const TripRelationship = { SCHEDULED: 0, ADDED: 1, UNSCHEDULED: 2, CANCELED: 3 };

class Reader {
  constructor(bytes, start = 0, end = bytes.length) {
    this.bytes = bytes;
    this.pos = start;
    this.end = end;
  }

  get done() {
    return this.pos >= this.end;
  }

  // Varints up to 2^53 stay Numbers; longer ones (negative int32/int64 use 10 bytes) go through BigInt.
  varint() {
    let result = 0;
    let factor = 1;
    const start = this.pos;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.end) throw new Error("Varint tronqué");
      const byte = this.bytes[this.pos++];
      if (i < 7) {
        result += (byte & 0x7f) * factor;
        factor *= 128;
        if (byte < 0x80) return result;
      } else if (byte < 0x80 || i === 9) {
        return this.bigVarint(start);
      }
    }
    throw new Error("Varint invalide");
  }

  bigVarint(start) {
    let value = 0n;
    let shift = 0n;
    for (let pos = start; pos < this.pos; pos++) {
      value |= BigInt(this.bytes[pos] & 0x7f) << shift;
      shift += 7n;
    }
    return Number(BigInt.asIntN(64, value));
  }

  // int32 fields are sign-extended to 64 bits on the wire.
  int32() {
    const value = this.varint();
    return value >= 2 ** 31 && value < 2 ** 32 ? value - 2 ** 32 : value;
  }

  message() {
    const length = this.varint();
    const end = this.pos + length;
    if (end > this.end) throw new Error("Message tronqué");
    const child = new Reader(this.bytes, this.pos, end);
    this.pos = end;
    return child;
  }

  string() {
    const child = this.message();
    return decoder.decode(this.bytes.subarray(child.pos, child.end));
  }

  skip(wireType) {
    if (wireType === 0) this.varint();
    else if (wireType === 1) this.pos += 8;
    else if (wireType === 2) {
      const length = this.varint(); // read first: `this.pos += this.varint()` would add to the old position
      this.pos += length;
    }
    else if (wireType === 5) this.pos += 4;
    else throw new Error(`Type de champ protobuf non géré : ${wireType}`);
    if (this.pos > this.end) throw new Error("Champ tronqué");
  }

  *fields() {
    while (!this.done) {
      const tag = this.varint();
      yield [Math.floor(tag / 8), tag & 7];
    }
  }
}

const decoder = new TextDecoder();

/** Decodes a FeedMessage and returns { timestamp, fullDataset, tripUpdates }. Vehicles and alerts are ignored. */
export function decodeTripUpdates(buffer) {
  const reader = new Reader(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));
  const feed = { timestamp: null, fullDataset: true, tripUpdates: [] };
  for (const [field, wire] of reader.fields()) {
    if (field === 1 && wire === 2) Object.assign(feed, header(reader.message()));
    else if (field === 2 && wire === 2) {
      const update = entity(reader.message());
      if (update) feed.tripUpdates.push(update);
    } else reader.skip(wire);
  }
  return feed;
}

function header(reader) {
  const result = {};
  for (const [field, wire] of reader.fields()) {
    if (field === 2 && wire === 0) result.fullDataset = reader.varint() === 0;
    else if (field === 3 && wire === 0) result.timestamp = reader.varint();
    else reader.skip(wire);
  }
  return result;
}

function entity(reader) {
  let deleted = false;
  let update = null;
  for (const [field, wire] of reader.fields()) {
    if (field === 2 && wire === 0) deleted = reader.varint() !== 0;
    else if (field === 3 && wire === 2) update = tripUpdate(reader.message());
    else reader.skip(wire);
  }
  return deleted ? null : update;
}

function tripUpdate(reader) {
  const update = { trip: {}, stops: [], timestamp: null, delay: null };
  for (const [field, wire] of reader.fields()) {
    if (field === 1 && wire === 2) update.trip = trip(reader.message());
    else if (field === 2 && wire === 2) update.stops.push(stopTimeUpdate(reader.message()));
    else if (field === 4 && wire === 0) update.timestamp = reader.varint();
    else if (field === 5 && wire === 0) update.delay = reader.int32();
    else reader.skip(wire);
  }
  return update;
}

function trip(reader) {
  const result = { tripId: "", startTime: "", startDate: "", relationship: 0, routeId: "", directionId: null };
  for (const [field, wire] of reader.fields()) {
    if (field === 1 && wire === 2) result.tripId = reader.string();
    else if (field === 2 && wire === 2) result.startTime = reader.string();
    else if (field === 3 && wire === 2) result.startDate = reader.string();
    else if (field === 4 && wire === 0) result.relationship = reader.varint();
    else if (field === 5 && wire === 2) result.routeId = reader.string();
    else if (field === 6 && wire === 0) result.directionId = reader.varint();
    else reader.skip(wire);
  }
  return result;
}

function stopTimeUpdate(reader) {
  const result = { sequence: null, stopId: "", arrival: null, departure: null, relationship: 0 };
  for (const [field, wire] of reader.fields()) {
    if (field === 1 && wire === 0) result.sequence = reader.varint();
    else if (field === 2 && wire === 2) result.arrival = stopTimeEvent(reader.message());
    else if (field === 3 && wire === 2) result.departure = stopTimeEvent(reader.message());
    else if (field === 4 && wire === 2) result.stopId = reader.string();
    else if (field === 5 && wire === 0) result.relationship = reader.varint();
    else reader.skip(wire);
  }
  return result;
}

function stopTimeEvent(reader) {
  const result = { delay: null, time: null };
  for (const [field, wire] of reader.fields()) {
    if (field === 1 && wire === 0) result.delay = reader.int32();
    else if (field === 2 && wire === 0) result.time = reader.varint();
    else reader.skip(wire);
  }
  return result.delay === null && result.time === null ? null : result;
}
