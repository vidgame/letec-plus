package be.letecplus.tec

import java.time.Instant
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TecJourneyTest {
    private val start = stop("Départ", 50.40)
    private val interchange = stop("Correspondance", 50.42)
    private val otherPlatform = stop("Quai opposé", 50.421)
    private val end = stop("Arrivée", 50.44)
    private val stops = JourneyStops(listOf(start, interchange, otherPlatform, end))

    @Test fun comparesWalkingFromAnAddressWithTransitByArrivalTime() {
        val from = JourneyPlace("Rue de départ", start.point)
        val to = JourneyPlace("Commerce", interchange.point)
        val walk = requireNotNull(directWalkingJourney(from, to, Instant.EPOCH))
        val fast = trip("1", call(start, 2), call(interchange, 7))
        val slow = trip("2", call(start, 40), call(interchange, 55))
        val transit = planJourneys(from, to, Instant.EPOCH, stops, listOf(fast, slow))
        assertEquals(listOf(1, 0, 1), journeyOptions(transit, walk)?.map { it.rides })
        assertEquals(0L, walk.departure)
        assertEquals(listOf(walk), journeyOptions(null, walk))
    }

    @Test fun comparesTheFastestConnectionWithASlowerDirectBus() {
        val direct = trip("1", call(start, 10), call(end, 50))
        val first = trip("2", call(start, 5), call(interchange, 15))
        val second = trip("3", call(otherPlatform, 21), call(end, 30))
        val results = plan(listOf(direct, first, second))
        assertEquals(listOf(2, 1), results.map { it.rides })
        assertEquals(listOf(1800L, 3000L), results.map { it.arrival })
        assertTrue(results.first().legs[1] is JourneyLeg.Walk)
    }

    @Test fun rejectsAMissedConnectionAfterALiveDelay() {
        val first = trip("2", call(start, 5), call(interchange, 19).copy(liveArrival = true))
        val missed = trip("3", call(otherPlatform, 21), call(end, 30))
        val later = trip("3", call(otherPlatform, 27).copy(liveDeparture = true), call(end, 38))
        val result = plan(listOf(first, missed, later)).single()
        assertEquals(38 * 60L, result.arrival)
        assertTrue((result.legs.last() as JourneyLeg.Ride).board.liveDeparture)
    }

    @Test fun neverBoardsOrExitsAtRestrictedStops() {
        val pickupForbidden = trip("1", call(start, 5).copy(board = false), call(end, 20))
        val dropOffForbidden = trip("1", call(start, 8), call(end, 22).copy(alight = false))
        assertTrue(plan(listOf(pickupForbidden, dropOffForbidden)).isEmpty())
    }

    @Test fun keepsLaterDirectDeparturesAndDeduplicatesIdenticalOptions() {
        val trips = (1..6).map { trip("1", call(start, it * 10), call(end, it * 10 + 12)) }
        val results = plan(listOf(trips.first().copy()) + trips)
        assertEquals(listOf(600L, 1200L, 1800L, 2400L), results.map { it.departure })
        assertTrue(results.all { it.rides == 1 })
    }

    @Test fun dropsAnUnnecessaryFeederToTheSameBus() {
        val direct = trip("1", call(start, 10), call(interchange, 20), call(end, 40))
        val feeder = trip("2", call(start, 5), call(interchange, 15))
        assertEquals(listOf(1), plan(listOf(direct, feeder)).map { it.rides })
    }

    @Test fun itineraryMapClipsTheRideAndFallsBackToItsStops() {
        val board = call(start, 10)
        val exit = call(end, 50)
        val key = TecTripKey("ride", LocalDate.of(2026, 11, 8))
        val ride = trip("1", call(stop("Before", 50.39), 5), board, call(interchange, 20), exit,
            call(stop("After", 50.45), 55)).copy(key = key)
        val journey = TecJourney(listOf(JourneyLeg.Ride(ride, board, exit)), 1)
        val points = ride.calls.map { it.stop.point }
        assertEquals(listOf(JourneySegment(points.subList(1, 4), TecMode.BUS, false)), journey.geometry { points })
        assertEquals(listOf(JourneySegment(points.subList(1, 4), TecMode.BUS, true)), journey.geometry { emptyList() })
    }

    private fun plan(trips: List<JourneyTrip>) = planJourneys(
        JourneyPlace(start.name, start.point, start), JourneyPlace(end.name, end.point, end),
        Instant.EPOCH, stops, trips,
    )
    private fun stop(name: String, latitude: Double) = TecStop(name, name, TecPoint(latitude, 4.4))
    private fun call(stop: TecStop, minute: Int) = JourneyCall(stop, minute * 60L, minute * 60L)
    private fun trip(line: String, vararg calls: JourneyCall) = JourneyTrip(line, TecMode.BUS, "Terminus", calls.toList())
}
