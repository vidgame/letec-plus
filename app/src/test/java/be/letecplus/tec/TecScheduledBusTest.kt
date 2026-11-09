package be.letecplus.tec

import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TecScheduledBusTest {
    private val key = TecTripKey("course", LocalDate.of(2026, 11, 9))
    private val start = TecPoint(50.0, 4.0)
    private val bend = TecPoint(50.01, 4.01)
    private val middle = TecPoint(50.02, 4.0)
    private val end = TecPoint(50.04, 4.0)

    @Test
    fun followsShapeWaitsAtStopAndOnlyAppearsDuringTheTrip() {
        val stops = listOf(TecTimedStop(start, 95, 100), TecTimedStop(middle, 160, 180), TecTimedStop(end, 240, 250))
        val bus = TecScheduledBus(key, "route", scheduledLegs(stops, 90, 260) { listOf(start, bend, middle, end) })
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
        val bus = TecScheduledBus(key, "route", scheduledLegs(stops, departure + 20, departure + 40) { emptyList() })
        assertEquals(middle.latitude, bus.positionAt(departure + 30)!!.latitude, 0.000001)
        assertNull(bus.positionAt(departure + 60))
    }
}
