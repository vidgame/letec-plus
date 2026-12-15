package be.letecplus.tec

import java.time.Instant
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TecScheduledVehicleTest {
    private val key = TecTripKey("course", LocalDate.of(2026, 11, 9))
    private val start = TecPoint(50.0, 4.0)
    private val bend = TecPoint(50.01, 4.01)
    private val middle = TecPoint(50.02, 4.0)
    private val end = TecPoint(50.04, 4.0)

    @Test
    fun followsShapeWaitsAtStopAndOnlyAppearsDuringTheTrip() {
        val stops = listOf(TecTimedStop(start, 95, 100), TecTimedStop(middle, 160, 180), TecTimedStop(end, 240, 250))
        val bus = TecScheduledVehicle(key, "route", scheduledLegs(stops, 90, 260) { listOf(start, bend, middle, end) })
        assertNull(bus.positionAt(99))
        assertEquals(start, bus.positionAt(100))
        assertEquals(bend.latitude, bus.positionAt(130)!!.latitude, 0.000001)
        assertEquals(bend.longitude, bus.positionAt(130)!!.longitude, 0.000001)
        assertEquals(middle, bus.positionAt(160))
        assertEquals(middle, bus.positionAt(179))
        assertEquals(middle, bus.positionAt(180))
        assertEquals(50.03, bus.positionAt(210)!!.latitude, 0.000001)
        assertNull(bus.positionAt(240))
    }

    @Test
    fun interpolatesBetweenStopsForAnOvernightTripWithoutShape() {
        val departure = gtfsInstant(key.day, 24 * 3600 + 600).epochSecond
        val stops = listOf(TecTimedStop(start, departure, departure), TecTimedStop(end, departure + 60, departure + 60))
        val bus = TecScheduledVehicle(key, "route", scheduledLegs(stops, departure + 20, departure + 40) { emptyList() })
        assertEquals(middle.latitude, bus.positionAt(departure + 30)!!.latitude, 0.000001)
        assertNull(bus.positionAt(departure + 60))
    }

    @Test
    fun aGpsFixOnlyHidesItsOwnTripSoTheLinesOtherBusesStayEstimated() {
        val bus = TecScheduledVehicle(key.copy(id = "bus"), "bus", emptyList())
        val otherBus = bus.copy(key = key.copy(id = "autre bus"))
        val metro = TecScheduledVehicle(key, "metro", emptyList())
        val otherMetro = metro.copy(key = key.copy(id = "autre rame"))
        val scheduled = listOf(bus, otherBus, metro, otherMetro)
        val busFix = TecVehicle("live-bus", "bus", start, Instant.EPOCH, otherBus.key, null)
        val metroFix = TecVehicle("live-metro", "metro", start, Instant.EPOCH, key, null)

        assertEquals(scheduled, scheduled.withoutLivePositions(emptyList(), 0))
        assertEquals(listOf(bus, otherMetro), scheduled.withoutLivePositions(listOf(busFix, metroFix), 0))
        // Without a trip ID nothing tells which course it is, so the whole line keeps the GPS only.
        assertEquals(listOf(metro, otherMetro), scheduled.withoutLivePositions(listOf(busFix.copy(trip = null)), 0))
    }

    @Test
    fun aGpsFixWhoseTripIsNotInTheTimetableHidesOnlyTheEstimatesNearIt() {
        val stops = listOf(TecTimedStop(start, 0, 0), TecTimedStop(end, 600, 600))
        val legs = scheduledLegs(stops, 0, 600) { emptyList() }
        val near = TecScheduledVehicle(key.copy(id = "proche"), "bus", legs)
        val far = TecScheduledVehicle(key.copy(id = "loin"), "bus", legs.map { it.copy(start = it.start + 500, end = it.end + 500) })
        val otherLine = TecScheduledVehicle(key.copy(id = "autre ligne"), "autre", legs)
        val scheduled = listOf(near, far, otherLine)
        val unknownTrip = TecVehicle("live", "bus", end, Instant.EPOCH, key.copy(id = "inconnue"), null)

        // At 590 s "proche" is about 70 m from the fix, "loin" is still about 4 km away.
        assertEquals(listOf(far, otherLine), scheduled.withoutLivePositions(listOf(unknownTrip), 590))
    }
}
