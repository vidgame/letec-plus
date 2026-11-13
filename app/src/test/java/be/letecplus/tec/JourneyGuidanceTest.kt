package be.letecplus.tec

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class JourneyGuidanceTest {
    private val origin = TecPoint(50.46, 4.86)
    private val destination = TecPoint(50.46, 4.88)

    @Test fun inaccurateFixDoesNotAdvanceWalkingStep() {
        val walk = JourneyLeg.Walk("A", "B", 100, 500, 1500, origin, destination)
        assertFalse(walk.reachesEnd(destination, 100f, 500))
        assertFalse(walk.reachesEnd(origin, 10f, 500))
        assertTrue(walk.reachesEnd(destination, 10f, 500))
    }

    @Test fun beingNearTheAlightingStopBeforeBoardingDoesNotCompleteTheRide() {
        val board = JourneyCall(TecStop("a", "A", origin), 100, 100)
        val exit = JourneyCall(TecStop("b", "B", destination), 500, 500)
        val ride = JourneyLeg.Ride(JourneyTrip("27", TecMode.BUS, "B", listOf(board, exit)), board, exit)
        assertFalse(ride.reachesEnd(destination, 10f, 99))
        assertFalse(ride.reachesEnd(origin, 10f, 500))
        assertTrue(ride.reachesEnd(destination, 10f, 500))
    }
}
