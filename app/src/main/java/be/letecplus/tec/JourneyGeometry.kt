package be.letecplus.tec

internal data class JourneySegment(
    val points: List<TecPoint>,
    val mode: TecMode?,
    val approximate: Boolean,
    val legIndex: Int = 0,
)

internal fun TecJourney.geometry(shapeFor: (TecTripKey) -> List<TecPoint>): List<JourneySegment> =
    legs.mapIndexedNotNull { index, leg ->
        when (leg) {
            is JourneyLeg.Walk -> if (leg.start != leg.end) {
                JourneySegment(listOf(leg.start, leg.end), null, approximate = true, legIndex = index)
            } else null
            is JourneyLeg.Ride -> {
                val from = leg.board.stop.point
                val to = leg.exit.stop.point
                val shape = leg.trip.key?.let(shapeFor).orEmpty()
                val clipped = clipJourneyShape(shape, from, to)
                val via = leg.trip.calls
                    .dropWhile { it !== leg.board }
                    .takeWhile { it !== leg.exit }
                    .map { it.stop.point } + to
                JourneySegment((clipped ?: (listOf(from) + via)).filterAdjacentDuplicates(), leg.trip.mode,
                    approximate = clipped == null, legIndex = index)
            }
        }
    }.filter { it.points.size >= 2 }

internal fun clipJourneyShape(shape: List<TecPoint>, from: TecPoint, to: TecPoint): List<TecPoint>? {
    if (from == to || shape.size < 2) return null
    val start = shape.indices.minByOrNull { shape[it].distanceKm(from) } ?: return null
    val end = shape.indices.minByOrNull { shape[it].distanceKm(to) } ?: return null
    if (start >= end || shape[start].distanceKm(from) > 0.15 || shape[end].distanceKm(to) > 0.15) return null
    return listOf(from) + shape.subList(start, end + 1) + to
}

internal fun List<TecPoint>.filterAdjacentDuplicates() = filterIndexed { index, point ->
    index == 0 || this[index - 1] != point
}

internal fun List<TecPoint>.coversStop(stop: TecPoint): Boolean {
    val scale = kotlin.math.cos(Math.toRadians(stop.latitude))
    for (index in 0 until lastIndex) {
        val a = this[index]
        val b = this[index + 1]
        val dx = (b.longitude - a.longitude) * scale
        val dy = b.latitude - a.latitude
        val lengthSquared = dx * dx + dy * dy
        if (lengthSquared == 0.0) continue
        val x = (stop.longitude - a.longitude) * scale
        val y = stop.latitude - a.latitude
        val fraction = ((x * dx + y * dy) / lengthSquared).coerceIn(0.0, 1.0)
        if (kotlin.math.hypot(x - fraction * dx, y - fraction * dy) * 111.2 <= 0.075) return true
    }
    return false
}
