package be.letecplus.tec

internal fun JourneyLeg.reachesEnd(point: TecPoint, accuracyMetres: Float, now: Long): Boolean {
    if (accuracyMetres !in 0f..80f) return false
    val radiusKm = (35 + accuracyMetres.coerceAtMost(35f)) / 1000.0
    return when (this) {
        is JourneyLeg.Walk -> point.distanceKm(end) <= radiusKm
        is JourneyLeg.Ride -> {
            val exitPoint = exit.stop.point
            val earliest = maxOf(departure + minOf(120, (arrival - departure) / 2), arrival - 120)
            now >= earliest && point.distanceKm(exitPoint) <= radiusKm &&
                point.distanceKm(board.stop.point) > radiusKm
        }
    }
}
