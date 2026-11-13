package be.letecplus.tec

import java.time.Instant
import java.time.LocalDate
import org.junit.Assert.assertFalse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class JourneyGuidanceTest {
    private val origin = TecPoint(50.46, 4.86)
    private val destination = TecPoint(50.46, 4.88)

    @Test fun inaccurateFixDoesNotAdvanceWalkingStep() {
        val walk = JourneyLeg.Walk("A", "B", 100, 500, 1500, origin, destination)
        assertFalse(walk.reachesEnd(destination, 100f))
        assertFalse(walk.reachesEnd(origin, 10f))
        assertTrue(walk.reachesEnd(destination, 10f))
    }

    @Test fun alightingInstructionRequiresBoardingAndAnAccurateNearbyFix() {
        val board = JourneyCall(TecStop("a", "A", origin), 100, 100)
        val exit = JourneyCall(TecStop("b", "B", destination), 500, 500)
        val ride = JourneyLeg.Ride(JourneyTrip("27", TecMode.BUS, "B", listOf(board, exit)), board, exit)
        assertEquals(AlightingProximity.AHEAD, ride.alightingProximity(destination, 10f, boarded = false))
        assertEquals(AlightingProximity.AHEAD, ride.alightingProximity(null, 10f, boarded = true))
        assertEquals(AlightingProximity.AHEAD, ride.alightingProximity(destination, 90f, boarded = true))
        assertEquals(AlightingProximity.AHEAD, ride.alightingProximity(origin, 10f, boarded = true))
        assertEquals(AlightingProximity.APPROACHING,
            ride.alightingProximity(TecPoint(50.46, 4.877), 10f, boarded = true))
        assertEquals(AlightingProximity.APPROACHING, ride.alightingProximity(destination, 40f, boarded = true))
        assertEquals(AlightingProximity.HERE, ride.alightingProximity(destination, 10f, boarded = true))
    }

    @Test fun automaticBoardingRequiresAStopVisitAndSustainedMovementAlongTheTrip() {
        val ride = ride()
        val progress = JourneyRideProgress(ride)
        fun update(point: TecPoint, time: Long, speed: Float, accuracy: Float = 10f) =
            progress.update(point, accuracy, time, speed, boarded = false, vehicle = null)

        assertEquals(null, update(origin, 0, 0f, accuracy = 90f))
        assertEquals(null, update(destination, 5_000, 8f))
        assertEquals(null, update(origin, 10_000, 0f))
        assertEquals(null, update(TecPoint(50.46, 4.864), 15_000, 1.5f))
        assertEquals(null, update(TecPoint(50.46, 4.870), 20_000, 8f))
        assertEquals(null, update(TecPoint(50.46, 4.873), 25_000, 8f))
        assertEquals(RideProgressEvent.BOARD, update(TecPoint(50.46, 4.8795), 30_000, 8f))
    }

    @Test fun automaticAlightingWaitsForWalkingAfterReachingTheExit() {
        val progress = JourneyRideProgress(ride())
        fun update(point: TecPoint, time: Long, speed: Float) =
            progress.update(point, 10f, time, speed, boarded = true, vehicle = null)

        assertEquals(null, update(TecPoint(50.46, 4.878), 0, 8f))
        assertEquals(null, update(destination, 10_000, 0f))
        assertEquals(null, update(TecPoint(50.46, 4.881), 20_000, 8f))
        assertEquals(null, update(TecPoint(50.46, 4.8806), 25_000, 1.5f))
        assertEquals(null, update(TecPoint(50.46, 4.8808), 32_000, 1.5f))
        assertEquals(RideProgressEvent.ALIGHT, update(TecPoint(50.46, 4.881), 40_000, 1.5f))
    }

    @Test fun exactRouteShapeCanConfirmBoardingBetweenStops() {
        val progress = JourneyRideProgress(ride())
        val shape = listOf(origin, destination)
        fun update(point: TecPoint, time: Long, speed: Float) =
            progress.update(point, 10f, time, speed, boarded = false, vehicle = null, routeShape = shape)

        assertEquals(null, update(origin, 0, 0f))
        assertEquals(null, update(TecPoint(50.46, 4.861), 5_000, 8f))
        assertEquals(null, update(TecPoint(50.462, 4.863), 10_000, 8f))
        assertEquals(RideProgressEvent.BOARD, update(TecPoint(50.46, 4.864), 15_000, 8f))
    }

    @Test fun automaticAlightingDetectsTheVehicleLeavingTheRiderAtTheExit() {
        val ride = ride()
        val progress = JourneyRideProgress(ride)
        val vehicle = TecVehicle("v", "r", destination, Instant.EPOCH, ride.trip.key, null)
        assertEquals(null, progress.update(destination, 10f, 0, 0f, boarded = true, vehicle = vehicle))
        val gone = vehicle.copy(point = TecPoint(50.46, 4.884), observed = Instant.ofEpochSecond(10))
        assertEquals(RideProgressEvent.ALIGHT, progress.update(destination, 10f, 10_000, 0f, boarded = true, vehicle = gone))
    }

    private fun ride(): JourneyLeg.Ride {
        val board = JourneyCall(TecStop("a", "A", origin), 100, 100)
        val exit = JourneyCall(TecStop("b", "B", destination), 500, 500)
        val trip = JourneyTrip("27", TecMode.BUS, "B", listOf(board, exit), TecTripKey("t", LocalDate.EPOCH))
        return JourneyLeg.Ride(trip, board, exit)
    }
}
