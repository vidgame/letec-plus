package be.letecplus.tec

internal fun JourneyLeg.Walk.reachesEnd(point: TecPoint, accuracyMetres: Float): Boolean {
    if (accuracyMetres !in 0f..80f) return false
    val radiusKm = (35 + accuracyMetres.coerceAtMost(35f)) / 1000.0
    return point.distanceKm(end) <= radiusKm
}

internal enum class AlightingProximity { AHEAD, APPROACHING, HERE }

internal fun JourneyLeg.Ride.alightingProximity(
    point: TecPoint?, accuracyMetres: Float, boarded: Boolean,
): AlightingProximity {
    if (!boarded || point == null || accuracyMetres !in 0f..50f) return AlightingProximity.AHEAD
    val distance = point.distanceKm(exit.stop.point)
    return when {
        distance <= 0.065 && accuracyMetres <= 30f -> AlightingProximity.HERE
        distance <= 0.300 -> AlightingProximity.APPROACHING
        else -> AlightingProximity.AHEAD
    }
}

internal enum class RideProgressEvent { BOARD, ALIGHT }

internal class JourneyRideProgress(private val leg: JourneyLeg.Ride) {
    private val laterStops = leg.trip.calls.dropWhile { it != leg.board }.drop(1)
        .takeWhile { it != leg.exit }.plus(leg.exit).map { it.stop.point }
    private var lastFix: Fix? = null
    private var boardingVisit: Long? = null
    private var movingSince: Long? = null
    private var exitVisit: Long? = null
    private var walkingSince: Long? = null
    private var vehicleAtExit: TecVehicle? = null

    fun update(
        point: TecPoint,
        accuracyMetres: Float,
        elapsedMillis: Long,
        speedMetresPerSecond: Float?,
        boarded: Boolean,
        vehicle: TecVehicle?,
        routeShape: List<TecPoint> = emptyList(),
    ): RideProgressEvent? {
        if (accuracyMetres !in 0f..30f) return null
        val previous = lastFix
        if (previous != null && elapsedMillis <= previous.time) return null
        lastFix = Fix(point, elapsedMillis)
        val interval = previous?.let { elapsedMillis - it.time }
        if (interval == null || interval > 15_000) {
            movingSince = null
            walkingSince = null
        }
        val speed = speedMetresPerSecond?.takeIf { it.isFinite() && it >= 0f }
            ?: previous?.takeIf { interval != null && interval in 3_000..15_000 }?.let {
                (it.point.distanceKm(point) * 1_000_000 / (elapsedMillis - it.time)).toFloat()
            }
        val matchingVehicle = vehicle?.takeIf { leg.trip.key != null && it.trip == leg.trip.key && !it.estimatedFromSchedule }
        return if (boarded) alightingEvent(point, elapsedMillis, speed, matchingVehicle)
        else boardingEvent(point, elapsedMillis, speed, matchingVehicle, routeShape)
    }

    private fun boardingEvent(
        point: TecPoint, time: Long, speed: Float?, vehicle: TecVehicle?, routeShape: List<TecPoint>,
    ): RideProgressEvent? {
        val distance = point.distanceKm(leg.board.stop.point)
        if (distance <= 0.055) boardingVisit = time
        val visit = boardingVisit ?: return null
        if (time - visit > 180_000) return null

        if (speed != null && speed >= 4.5f) {
            if (movingSince == null) movingSince = time
        } else movingSince = null
        val started = movingSince ?: return null
        if (distance < 0.100 || time - started < 5_000) return null

        val nearVehicle = vehicle != null && point.distanceKm(vehicle.point) <= 0.080
        val nearLaterStop = laterStops.any { point.distanceKm(it) <= 0.075 }
        return RideProgressEvent.BOARD.takeIf { nearVehicle || nearLaterStop || routeShape.coversStop(point) }
    }

    private fun alightingEvent(point: TecPoint, time: Long, speed: Float?, vehicle: TecVehicle?): RideProgressEvent? {
        val exit = leg.exit.stop.point
        val distance = point.distanceKm(exit)
        if (distance <= 0.045) {
            exitVisit = time
            vehicle?.takeIf { it.point.distanceKm(exit) <= 0.100 }?.let { vehicleAtExit = it }
        }
        val visit = exitVisit ?: return null
        if (time - visit > 120_000) return null

        val departingVehicle = vehicle != null && vehicleAtExit?.let {
            vehicle.observed.isAfter(it.observed) && vehicle.point.distanceKm(exit) >= 0.160 &&
                point.distanceKm(vehicle.point) >= 0.130
        } == true
        if (distance <= 0.085 && departingVehicle) return RideProgressEvent.ALIGHT

        if (speed != null && speed in 0.4f..2.1f) {
            if (walkingSince == null) walkingSince = time
        } else walkingSince = null
        val started = walkingSince ?: return null
        val nearVehicle = vehicle != null && point.distanceKm(vehicle.point) <= 0.085
        return RideProgressEvent.ALIGHT.takeIf { !nearVehicle && distance in 0.065..0.160 && time - started >= 12_000 }
    }

    private data class Fix(val point: TecPoint, val time: Long)
}
