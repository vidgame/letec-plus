package be.letecplus.tec

import java.time.DayOfWeek
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class JourneyAlertTest {
    private val a = TecStop("a", "Namur Gare", TecPoint(50.468, 4.862))
    private val b = TecStop("b", "Jambes", TecPoint(50.460, 4.870))
    private val c = TecStop("c", "Erpent", TecPoint(50.450, 4.890))
    private val zone = ZoneId.of("Europe/Brussels")

    @Test
    fun liveDelayIsAddedToScheduledArrival() {
        val board = JourneyCall(a, 1_180, 1_180, liveDeparture = true, scheduledArrival = 1_000, scheduledDeparture = 1_000)
        val exit = JourneyCall(b, 2_000, 2_000, scheduledArrival = 1_800, scheduledDeparture = 1_800)
        val walk = JourneyLeg.Walk("Maison", a.name, 700, 1_000, 300, a.point, a.point)
        val ride = JourneyLeg.Ride(JourneyTrip("12", TecMode.BUS, "Jambes", listOf(board, exit)), board, exit)
        val summary = requireNotNull(journeyAlertSummary(TecJourney(listOf(walk, ride), 1)))
        assertEquals("Namur Gare", summary.stop)
        assertEquals("12", summary.line)
        assertEquals(180L, summary.departureDelay)
        assertEquals(1_180L, summary.departure)
        assertEquals(300L, summary.walkToStopSeconds)
        // No prediction published at the exit: the boarding delay is carried to the scheduled arrival.
        assertEquals(180L, summary.arrivalDelay)
        assertEquals(1_980L, summary.arrival)
    }

    @Test
    fun exitPredictionAndFinalWalkDriveArrival() {
        val board = JourneyCall(a, 1_000, 1_000, scheduledArrival = 1_000, scheduledDeparture = 1_000)
        val transferIn = JourneyCall(b, 1_500, 1_500, scheduledArrival = 1_500, scheduledDeparture = 1_500)
        val transferOut = JourneyCall(b, 1_700, 1_700, scheduledArrival = 1_700, scheduledDeparture = 1_700)
        val exit = JourneyCall(c, 2_340, 2_340, liveArrival = true, scheduledArrival = 2_400, scheduledDeparture = 2_400)
        val first = JourneyLeg.Ride(JourneyTrip("12", TecMode.BUS, "Jambes", listOf(board, transferIn)), board, transferIn)
        val second = JourneyLeg.Ride(JourneyTrip("4", TecMode.BUS, "Erpent", listOf(transferOut, exit)), transferOut, exit)
        val walk = JourneyLeg.Walk(c.name, "Bureau", 2_340, 2_640, 300, c.point, c.point)
        val summary = requireNotNull(journeyAlertSummary(TecJourney(listOf(first, second, walk), 2)))
        assertNull(summary.departureDelay)
        assertEquals(-60L, summary.arrivalDelay)
        assertEquals(2_700L, summary.scheduledArrival)
        assertEquals(2_640L, summary.arrival)
        assertEquals(1, summary.transfers)
    }

    @Test
    fun nextTriggerSkipsUnselectedDays() {
        val journey = FavoriteJourney(JourneyPlace("A", a.point, a), JourneyPlace("B", b.point, b))
        val alert = JourneyAlert(journey, LocalTime.of(7, 45), setOf(DayOfWeek.MONDAY, DayOfWeek.FRIDAY))
        // Friday 27 November 2026, after the reminder time.
        val now = ZonedDateTime.of(2026, 11, 27, 8, 0, 0, 0, zone)
        assertEquals(ZonedDateTime.of(2026, 11, 30, 7, 45, 0, 0, zone), alert.nextTrigger(now))
        val once = alert.copy(days = emptySet())
        assertEquals(ZonedDateTime.of(2026, 11, 28, 7, 45, 0, 0, zone), once.nextTrigger(now))
        assertNull(alert.copy(enabled = false).nextTrigger(now))
    }
}
