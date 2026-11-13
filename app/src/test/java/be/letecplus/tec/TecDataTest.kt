package be.letecplus.tec

import com.google.transit.realtime.GtfsRealtime.FeedEntity
import com.google.transit.realtime.GtfsRealtime.FeedHeader
import com.google.transit.realtime.GtfsRealtime.FeedMessage
import com.google.transit.realtime.GtfsRealtime.Position
import com.google.transit.realtime.GtfsRealtime.VehicleDescriptor
import com.google.transit.realtime.GtfsRealtime.VehiclePosition
import java.time.Instant
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TecDataTest {
    @Test fun classifiesTecMetroAndKeepsOldBusCacheCodes() {
        assertEquals(TecMode.METRO, TecMode.fromGtfs(1))
        assertEquals(TecMode.OTHER, TecMode.fromGtfs(0))
        assertEquals(TecMode.BUS, TecMode.fromGtfs(3))
        assertEquals(TecMode.BUS, TecMode.fromCache(1))
        assertEquals(TecMode.OTHER, TecMode.fromCache(0))
        assertEquals(TecMode.METRO, TecMode.fromCache(TecMode.METRO.cacheCode))
    }

    @Test fun csvFieldsPreserveQuotedCommasEscapedQuotesAndEmptyCells() {
        assertEquals(listOf("id", "NAMUR, \"Gare\"", "", ""), csvFields("id,\"NAMUR, \"\"Gare\"\"\",,\"\""))
    }

    @Test fun gtfsServiceDaySupportsMidnightAndTheBrusselsClockChange() {
        val seconds = requireNotNull(gtfsSeconds("25:15:00"))
        assertEquals(Instant.parse("2026-11-09T00:15:00Z"), gtfsInstant(LocalDate.of(2026, 11, 8), seconds))
        assertEquals(
            Instant.parse("2026-03-29T01:30:00Z"),
            gtfsInstant(LocalDate.of(2026, 3, 29), requireNotNull(gtfsSeconds("3:30:00"))),
        )
        assertNull(gtfsSeconds("25:60:00"))
    }

    @Test fun liveSnapshotFiltersMissingFixesStalePositionsAndDistantVehicles() {
        val now = Instant.parse("2026-11-08T13:00:00Z")
        val feed = FeedMessage.newBuilder()
            .setHeader(FeedHeader.newBuilder().setGtfsRealtimeVersion("2.0").setTimestamp(now.epochSecond))
            .addEntity(vehicle("namur", 50.467f, 4.867f, now.minusSeconds(10)))
            .addEntity(vehicle("sans-gps", 0f, 0f, now))
            .addEntity(vehicle("ancien", 50.467f, 4.867f, now.minusSeconds(91)))
            .addEntity(vehicle("dans-la-zone", 50.63f, 4.867f, now))
            .addEntity(vehicle("loin", 50.63f, 5.57f, now))
            .build()
        val snapshot = TecSnapshot.parse(feed.toByteArray())
        assertEquals(4, snapshot.vehicles.size)
        assertEquals(listOf("namur", "dans-la-zone"), snapshot.near(TecPoint(50.467, 4.867), now).map(TecVehicle::id))
        assertTrue(snapshot.isFresh(now))
        assertFalse(snapshot.isFresh(now.plusSeconds(91)))
    }

    @Test fun tripLookupKeepsTheLatestFreshLivePositionForTheRequestedServiceDay() {
        val now = Instant.parse("2026-11-08T13:00:00Z")
        val key = TecTripKey("trip", LocalDate.of(2026, 11, 8))
        val base = TecVehicle("old", "route", TecPoint(50.46, 4.86), now.minusSeconds(20), key, null)
        val winner = base.copy(id = "winner", observed = now.minusSeconds(5))
        val snapshot = TecSnapshot(now, listOf(
            base,
            winner.copy(id = "same-time"),
            winner,
            base.copy(id = "tomorrow", trip = key.copy(day = key.day.plusDays(1)), observed = now),
            base.copy(id = "estimated", observed = now, estimatedFromSchedule = true),
            base.copy(id = "future", observed = now.plusSeconds(31)),
        ))
        assertEquals(winner, snapshot.freshVehicleForTrip(key, now))
        assertEquals(snapshot.freshVehiclesByTrip(now)[key], snapshot.freshVehicleForTrip(key, now))
        assertEquals("future", snapshot.freshVehicleForTrip(key, now.plusSeconds(1))?.id)
        assertNull(snapshot.freshVehicleForTrip(key, now.plusSeconds(91)))
    }

    @Test fun favoriteVehicleIdentityFollowsTheFleetIdAcrossFeedEntities() {
        val now = Instant.parse("2026-11-08T13:00:00Z")
        fun snapshot(entityId: String, fleetId: String? = null): TecVehicle {
            val entity = vehicle(entityId, 50.467f, 4.867f, now).toBuilder()
            if (fleetId != null) entity.vehicleBuilder.setVehicle(VehicleDescriptor.newBuilder().setId(fleetId))
            val feed = FeedMessage.newBuilder()
                .setHeader(FeedHeader.newBuilder().setGtfsRealtimeVersion("2.0").setTimestamp(now.epochSecond))
                .addEntity(entity)
                .build()
            return TecSnapshot.parse(feed.toByteArray()).vehicles.single()
        }

        val first = snapshot("entity-a", "123")
        val second = snapshot("entity-b", "123")
        val fallback = snapshot("123", " ")
        assertEquals("entity-a", first.id)
        assertEquals("entity-b", second.id)
        assertEquals("123", first.displayId)
        assertEquals(first.favoriteId, second.favoriteId)
        assertEquals("123", fallback.displayId)
        assertEquals("entity:123", fallback.favoriteId)
        assertTrue(first.favoriteId != fallback.favoriteId)
    }

    @Test fun favoriteBusLookupUsesTheFreshestLivePositionEvenAfterTheRouteChanges() {
        val now = Instant.parse("2026-11-08T13:00:00Z")
        val old = TecVehicle("previous", "old-route", TecPoint(50.46, 4.86), now.minusSeconds(20), null, null,
            fleetId = "123")
        val current = old.copy(id = "new", routeId = "new-route", observed = now.minusSeconds(5))
        val estimated = old.copy(id = "estimate", observed = now, estimatedFromSchedule = true)
        val unrelated = old.copy(id = "unrelated", observed = now, fleetId = "456")
        val snapshot = TecSnapshot(now, listOf(current, old, estimated, unrelated))
        val ids = setOf(old.favoriteId)
        assertEquals(mapOf(old.favoriteId to current), snapshot.freshFavoriteVehicles(ids, now))
        assertTrue(snapshot.freshFavoriteVehicles(ids, now.plusSeconds(91)).isEmpty())
        assertTrue(TecSnapshot(now, listOf(estimated)).freshFavoriteVehicles(ids, now).isEmpty())
    }

    private fun vehicle(id: String, latitude: Float, longitude: Float, observed: Instant): FeedEntity =
        FeedEntity.newBuilder().setId(id).setVehicle(
            VehiclePosition.newBuilder().setTimestamp(observed.epochSecond)
                .setPosition(Position.newBuilder().setLatitude(latitude).setLongitude(longitude))
        ).build()
}
