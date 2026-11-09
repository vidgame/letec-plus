package be.letecplus.tec

internal data class JourneySegment(val points: List<TecPoint>, val mode: TecMode?, val approximate: Boolean)

internal fun TecJourney.geometry(shapeFor: (TecTripKey) -> List<TecPoint>): List<JourneySegment> =
    legs.mapNotNull { leg ->
        when (leg) {
            is JourneyLeg.Walk -> if (leg.start != leg.end) JourneySegment(listOf(leg.start, leg.end), null, true) else null
            is JourneyLeg.Ride -> {
                val from = leg.board.stop.point
                val to = leg.exit.stop.point
                val shape = leg.trip.key?.let(shapeFor).orEmpty()
                val clipped = clipJourneyShape(shape, from, to)
                val via = leg.trip.calls
                    .dropWhile { it !== leg.board }
                    .takeWhile { it !== leg.exit }
                    .map { it.stop.point } + to
                JourneySegment((clipped ?: (listOf(from) + via)).distinctAdjacent(), leg.trip.mode, approximate = clipped == null)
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

private fun List<TecPoint>.distinctAdjacent() = filterIndexed { index, point ->
    index == 0 || this[index - 1] != point
}
