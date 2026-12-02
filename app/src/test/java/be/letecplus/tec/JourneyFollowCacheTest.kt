package be.letecplus.tec

import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class JourneyFollowCacheTest {
    private fun stop(id: String, latitude: Double) = TecStop(id, "Arrêt $id", TecPoint(latitude, 4.4))

    private fun call(id: String, latitude: Double, time: Long, delay: Long = 0) = JourneyCall(
        stop(id, latitude), arrival = time + delay, departure = time + delay,
        liveArrival = delay != 0L, liveDeparture = delay != 0L, sequence = time.toInt() % 100,
        scheduledArrival = time, scheduledDeparture = time,
    )

    private fun roundTrip(snapshot: JourneyFollowSnapshot): JourneyFollowSnapshot {
        val bytes = ByteArrayOutputStream()
        DataOutputStream(bytes).use { it.writeJourneyFollowSnapshot(snapshot) }
        return DataInputStream(bytes.toByteArray().inputStream()).use { it.readJourneyFollowSnapshot() }
    }

    @Test
    fun keepsRouteStopsBetweenBoardingAndAlightingAndScheduledTimes() {
        val before = call("A", 50.40, 1_800_000_000)
        val board = call("B", 50.41, 1_800_000_060, delay = 120)
        val middle = call("C", 50.42, 1_800_000_120, delay = 120)
        val exit = call("D", 50.43, 1_800_000_180, delay = 60)
        val after = call("E", 50.44, 1_800_000_240)
        val trip = JourneyTrip("12", TecMode.BUS, "Gare", listOf(before, board, middle, exit, after),
            TecTripKey("trip-1", LocalDate.of(2027, 1, 15)), routeId = "route-12")
        val walk = JourneyLeg.Walk("Départ", board.stop.name, 1_799_999_900, 1_800_000_000, 100,
            TecPoint(50.405, 4.4), board.stop.point)
        val journey = TecJourney(listOf(walk, JourneyLeg.Ride(trip, board, exit)), rides = 1)

        val restored = roundTrip(JourneyFollowSnapshot(journey, emptyList(), 1, boarded = true))
        val ride = restored.journey.services.single()

        assertEquals("route-12", ride.trip.routeId)
        assertEquals(trip.key, ride.trip.key)
        assertEquals(listOf(board, middle, exit), ride.trip.calls)
        assertSame(ride.trip.calls.first(), ride.board)
        assertSame(ride.trip.calls.last(), ride.exit)
        assertEquals(board.scheduledDeparture, ride.board.scheduledDeparture)
        assertEquals(exit.scheduledArrival, ride.exit.scheduledArrival)
        assertEquals(walk, restored.journey.legs.first())
        assertEquals(1, restored.activeLegIndex)
        assertEquals(true, restored.boarded)
    }

    @Test
    fun readsAFileWrittenByTheVersion3Format() {
        val bytes = ByteArrayOutputStream()
        DataOutputStream(bytes).use { out ->
            fun writeCall(id: String, time: Long) {
                out.writeUTF(id); out.writeUTF("Arrêt $id"); out.writeDouble(50.4); out.writeDouble(4.4)
                out.writeLong(time); out.writeLong(time)
                repeat(2) { out.writeBoolean(true) }
                repeat(4) { out.writeBoolean(false) }
                out.writeInt(-1)
            }
            out.writeInt(3); out.writeInt(0); out.writeBoolean(true); out.writeBoolean(false)
            out.writeInt(1)
            out.writeByte(1); out.writeUTF("12"); out.writeInt(1); out.writeUTF("Gare"); out.writeBoolean(false)
            writeCall("B", 1_800_000_060)
            writeCall("D", 1_800_000_180)
            out.writeInt(0)
        }

        val restored = DataInputStream(bytes.toByteArray().inputStream()).use { it.readJourneyFollowSnapshot() }
        val ride = restored.journey.services.single()

        assertEquals(listOf("B", "D"), ride.trip.calls.map { it.stop.id })
        assertEquals(null, ride.trip.routeId)
        assertEquals(1_800_000_060L, ride.departure)
        assertEquals(true, restored.boarded)
    }

    @Test
    fun aRideWithoutRouteOrKeyStillRoundTrips() {
        val board = call("B", 50.41, 1_800_000_060)
        val exit = call("D", 50.43, 1_800_000_180)
        val trip = JourneyTrip("M1", TecMode.METRO, "Gilly", listOf(board, exit))
        val journey = TecJourney(listOf(JourneyLeg.Ride(trip, board, exit)), rides = 1)

        val ride = roundTrip(JourneyFollowSnapshot(journey, emptyList(), 0)).journey.services.single()

        assertEquals(null, ride.trip.routeId)
        assertEquals(null, ride.trip.key)
        assertEquals(listOf(board, exit), ride.trip.calls)
    }
}
