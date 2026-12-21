// The test encoder (e2e/gtfsrt.ts) must produce what the real decoder reads, or the browser tests prove nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeFeed } from "./gtfsrt.ts";
import { encodeFeed } from "../e2e/gtfsrt.ts";

test("e2e GTFS-RT encoder round-trips through the app decoder", () => {
  const feed = decodeFeed(encodeFeed(1_800_000_000, {
    trips: [{ tripId: "gt:tec:1-0-1000-W", startDate: "20261214", routeId: "gr:tec:1", delay: 240, stops: [{ sequence: 2, stopId: "gs:tec:JUM1", delay: 240 }] },
      { tripId: "gt:tec:52-0-1000-W", startDate: "20261214", canceled: true }],
    vehicles: [{ id: "v1", label: "7301", tripId: "gt:tec:1-0-1000-W", startDate: "20261214", lat: 50.44, lon: 4.43, sequence: 2 }],
    alerts: [{ id: "a1", header: "Travaux", description: "Arrêt déplacé", routes: ["gr:tec:52"], stops: ["gs:tec:MAR1"], start: 1, end: 2 }],
  }));
  assert.equal(feed.timestamp, 1_800_000_000);
  assert.equal(feed.tripUpdates[0].trip.tripId, "gt:tec:1-0-1000-W");
  assert.equal(feed.tripUpdates[0].delay, 240);
  assert.deepEqual(feed.tripUpdates[0].stops[0].departure, { delay: 240 });
  assert.equal(feed.tripUpdates[1].trip.canceled, true);
  assert.equal(feed.vehicles[0].label, "7301");
  assert.ok(Math.abs(feed.vehicles[0].lat - 50.44) < 1e-4);
  assert.equal(feed.vehicles[0].stopSequence, 2);
  assert.deepEqual(feed.alerts[0], { id: "a1", header: "Travaux", description: "Arrêt déplacé", url: "", periods: [[1, 2]], routes: ["gr:tec:52"], stops: ["gs:tec:MAR1"] });
});
