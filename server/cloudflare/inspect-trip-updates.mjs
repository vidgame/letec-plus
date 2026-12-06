// Describes saved TEC trip-update snapshots, to check the collector's assumptions on real data.
//
//   curl -o snap-1.pb https://<relais>/v1/tec/trip-update      (then again a few minutes later: snap-2.pb, ...)
//   node server/cloudflare/inspect-trip-updates.mjs snap-1.pb snap-2.pb ...
//
// Questions it answers (docs/prevision-retards.md, "À vérifier en premier"):
// - Which fields does TEC fill: delay, time, both? Arrival or departure? stop_sequence?
// - When both are given, is `time` the planned time or the predicted one?
// - Do passed stops stay in the feed, and do their values still change afterwards?

import { readFileSync } from "node:fs";
import { decodeTripUpdates } from "./gtfs-rt.mjs";

const files = process.argv.slice(2);
if (!files.length) {
  console.error("Usage : node inspect-trip-updates.mjs instantané.pb [instantané.pb ...]");
  process.exit(2);
}

const percent = (part, total) => total ? `${(100 * part / total).toFixed(1)} %` : "—";
const snapshots = files.map(file => ({ file, feed: decodeTripUpdates(readFileSync(file)) }))
  .sort((a, b) => a.feed.timestamp - b.feed.timestamp);

for (const { file, feed } of snapshots) {
  const stops = feed.tripUpdates.flatMap(update => update.stops);
  const events = stops.map(stop => stop.arrival ?? stop.departure).filter(Boolean);
  const both = events.filter(event => event.delay !== null && event.time !== null);
  const lengths = feed.tripUpdates.map(update => update.stops.length).sort((a, b) => a - b);
  const passed = events.filter(event => event.time !== null && event.time < feed.timestamp - 120);
  console.log(`\n${file} — ${new Date(feed.timestamp * 1000).toISOString()} (${feed.fullDataset ? "complet" : "différentiel"})`);
  console.log(`  courses : ${feed.tripUpdates.length}, annulées : ${feed.tripUpdates.filter(u => u.trip.relationship === 3).length}, avec retard global : ${feed.tripUpdates.filter(u => u.delay !== null).length}`);
  console.log(`  route_id renseigné : ${percent(feed.tripUpdates.filter(u => u.trip.routeId).length, feed.tripUpdates.length)}, direction_id : ${percent(feed.tripUpdates.filter(u => u.trip.directionId !== null).length, feed.tripUpdates.length)}`);
  console.log(`  arrêts par course : min ${lengths[0] ?? 0}, médiane ${lengths[lengths.length >> 1] ?? 0}, max ${lengths.at(-1) ?? 0}`);
  console.log(`  arrêts : ${stops.length}, avec stop_sequence : ${percent(stops.filter(s => s.sequence !== null).length, stops.length)}, arrivée : ${percent(stops.filter(s => s.arrival).length, stops.length)}, départ : ${percent(stops.filter(s => s.departure).length, stops.length)}`);
  console.log(`  événements : delay seul ${percent(events.filter(e => e.time === null).length, events.length)}, time seul ${percent(events.filter(e => e.delay === null).length, events.length)}, les deux ${percent(both.length, events.length)}`);
  console.log(`  arrêts déjà passés (time < instantané − 2 min) encore présents : ${passed.length}`);
  // If time were the planned time, (time + delay) would often be later than the snapshot for imminent stops while
  // time itself is already past. Show a few raw examples to judge by eye.
  for (const event of both.slice(0, 5)) {
    console.log(`    exemple : time ${new Date(event.time * 1000).toISOString().slice(11, 19)} UTC, delay ${event.delay} s`);
  }
}

// Between consecutive snapshots: does a stop keep changing once it is behind the snapshot time?
for (let i = 1; i < snapshots.length; i++) {
  const before = snapshots[i - 1].feed;
  const after = snapshots[i].feed;
  const index = new Map();
  for (const update of after.tripUpdates) {
    for (const stop of update.stops) index.set(`${update.trip.startDate}|${update.trip.tripId}|${stop.sequence ?? stop.stopId}`, stop);
  }
  let passed = 0;
  let gone = 0;
  let changed = 0;
  for (const update of before.tripUpdates) {
    for (const stop of update.stops) {
      const event = stop.arrival ?? stop.departure;
      if (!event || event.time === null || event.time >= before.timestamp - 120) continue;
      passed++;
      const later = index.get(`${update.trip.startDate}|${update.trip.tripId}|${stop.sequence ?? stop.stopId}`);
      const next = later && (later.arrival ?? later.departure);
      if (!next) gone++;
      else if (next.delay !== event.delay || next.time !== event.time) changed++;
    }
  }
  console.log(`\n${snapshots[i - 1].file} → ${snapshots[i].file} : ${passed} arrêts passés, ${percent(gone, passed)} retirés ensuite, ${percent(changed, passed)} encore modifiés`);
}
