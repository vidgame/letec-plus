package be.letecplus.tec

import java.time.Instant
import java.util.Locale

internal const val NEARBY_RADIUS_KM = 2.0
internal data class NearbyStop(val main: TecStop, val distanceKm: Double, val platforms: List<TecStop>)
internal data class StopDeparture(
    val key: TecTripKey,
    val routeId: String,
    val line: String,
    val mode: TecMode,
    val direction: String,
    val time: Instant,
)
internal data class StopBoard(val covered: Boolean, val departures: List<StopDeparture>)

internal fun nearestStopAreas(center: TecPoint, candidates: List<TecStop>): List<NearbyStop> {
    val sorted = candidates.map { it to center.distanceKm(it.point) }
        .sortedWith(compareBy<Pair<TecStop, Double>> { it.second }.thenBy { it.first.id })
    val groups = mutableMapOf<String, MutableList<MutableList<TecStop>>>()
    val ordered = mutableListOf<NearbyStop>()
    for ((stop, distance) in sorted) {
        val sameName = groups.getOrPut(stop.name.trim().lowercase(Locale.ROOT)) { mutableListOf() }
        val platforms = sameName.firstOrNull { it.first().point.distanceKm(stop.point) <= 0.22 }
        if (platforms != null) {
            platforms += stop
        } else if (distance <= NEARBY_RADIUS_KM && ordered.size < 12) {
            val group = mutableListOf(stop)
            sameName.add(group)
            ordered += NearbyStop(stop, distance, group)
        }
    }
    return ordered
}
