package be.letecplus.tec

internal data class TecTimedStop(val point: TecPoint, val arrival: Long, val departure: Long)

internal data class TecScheduledVehicle(val key: TecTripKey, val routeId: String, val legs: List<TecScheduledLeg>) {
    fun positionAt(second: Long): TecPoint? =
        legs.firstOrNull { second >= it.start && second < it.end }?.positionAt(second)
}

internal fun List<TecScheduledVehicle>.withoutLivePositions(
    live: List<TecVehicle>, routes: Map<String, TecRoute>,
): List<TecScheduledVehicle> {
    val liveTrips = live.mapNotNullTo(hashSetOf(), TecVehicle::trip)
    val liveRoutes = live.mapTo(hashSetOf(), TecVehicle::routeId)
    val liveRoutesWithoutTrip = live.filter { it.trip == null }.mapTo(hashSetOf(), TecVehicle::routeId)
    return filter { vehicle ->
        // Buses retain their line-wide fallback. A metro fix with a trip ID only replaces that trip.
        val coveredRoutes = if (routes[vehicle.routeId]?.mode == TecMode.METRO) liveRoutesWithoutTrip else liveRoutes
        vehicle.key !in liveTrips && vehicle.routeId !in coveredRoutes
    }
}

internal data class TecScheduledLeg(val start: Long, val end: Long, val points: List<TecPoint>) {
    private val lengths = points.zipWithNext(TecPoint::distanceKm)
    private val totalLength = lengths.sum()

    fun positionAt(second: Long): TecPoint {
        var distance = totalLength * (second - start).toDouble() / (end - start)
        for ((index, length) in lengths.withIndex()) {
            if (length > 0 && distance <= length) {
                val from = points[index]
                val to = points[index + 1]
                val fraction = distance / length
                return TecPoint(
                    from.latitude + fraction * (to.latitude - from.latitude),
                    from.longitude + fraction * (to.longitude - from.longitude),
                )
            }
            distance -= length
        }
        return points.last()
    }
}

internal fun scheduledLegs(
    stops: List<TecTimedStop>, start: Long, end: Long, shape: () -> List<TecPoint>,
): List<TecScheduledLeg> = buildList {
    val geometry by lazy(shape)
    for (index in 0 until stops.lastIndex) {
        val from = stops[index]
        val to = stops[index + 1]
        if (index > 0 && from.arrival < from.departure && from.arrival < end && from.departure > start) {
            add(TecScheduledLeg(from.arrival, from.departure, listOf(from.point)))
        }
        if (from.departure < to.arrival && from.departure < end && to.arrival > start) {
            val path = clipJourneyShape(geometry, from.point, to.point) ?: listOf(from.point, to.point)
            add(TecScheduledLeg(from.departure, to.arrival, path))
        }
    }
}
