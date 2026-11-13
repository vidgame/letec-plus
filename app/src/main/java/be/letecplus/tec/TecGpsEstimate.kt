package be.letecplus.tec

import java.time.Duration
import java.time.Instant
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.roundToLong

internal fun TecTripTime.gpsDepartureEstimate(): Long? {
    if (!estimatedFromGps || !stop.usesDeparture) return null
    val arrival = stop.plannedArrival ?: return null
    val departure = stop.scheduled ?: return null
    return predicted?.plusSeconds(Duration.between(arrival, departure).seconds.coerceAtLeast(0))?.epochSecond
}

internal fun List<TecTripTime>.withGpsEstimates(
    shape: List<TecPoint>,
    vehicle: TecVehicle,
    now: Instant,
): List<TecTripTime> {
    if (!tecFresh(vehicle.observed, now)) return this
    val nextIndex = indexOfFirst { it.stop.sequence == vehicle.stopSequence }
    if (nextIndex <= 0) return this
    val next = getOrNull(nextIndex)?.takeUnless { it.skipped }?.stop ?: return this
    val target = next.point ?: return this
    val planned = next.plannedArrival ?: return this
    val secondsRemaining = if (vehicle.point.distanceKm(target) <= 0.045) {
        0L
    } else {
        val previous = getOrNull(nextIndex - 1)?.stop ?: return this
        val previousPoint = previous.point ?: return this
        val previousDeparture = previous.scheduled ?: return this
        val segmentSeconds = Duration.between(previousDeparture, planned).seconds
        if (segmentSeconds !in 30..1800) return this
        val progress = progressAlongShape(shape, previousPoint, target, vehicle.point) ?: return this
        ((1 - progress) * segmentSeconds).roundToLong()
    }
    val arrival = vehicle.observed.plusSeconds(secondsRemaining).coerceAtLeast(now)
    val offset = Duration.between(planned, arrival)
    if (offset.seconds !in -2700..2700) return this
    return mapIndexed { index, row ->
        if (index < nextIndex || row.predicted != null || row.skipped) return@mapIndexed row
        val time = row.stop.plannedArrival ?: return@mapIndexed row
        val eta = time.plus(offset)
        if (eta < now || eta > now.plusSeconds(900)) return@mapIndexed row
        row.copy(predicted = eta, estimatedFromGps = true)
    }
}

private fun progressAlongShape(shape: List<TecPoint>, from: TecPoint, to: TecPoint, position: TecPoint): Double? {
    val start = shape.indices.minByOrNull { shape[it].distanceKm(from) } ?: return null
    val end = shape.indices.minByOrNull { shape[it].distanceKm(to) } ?: return null
    if (start >= end || shape[start].distanceKm(from) > 0.12 || shape[end].distanceKm(to) > 0.12) return null
    val longitudeScale = 111.2 * cos(Math.toRadians(position.latitude))
    var bestDistance = 0.10
    var progress: Double? = null
    var length = 0.0
    for (index in start until end) {
        val a = shape[index]
        val b = shape[index + 1]
        val x = (a.longitude - position.longitude) * longitudeScale
        val y = (a.latitude - position.latitude) * 111.2
        val dx = (b.longitude - a.longitude) * longitudeScale
        val dy = (b.latitude - a.latitude) * 111.2
        val squaredLength = dx * dx + dy * dy
        if (squaredLength == 0.0) continue
        val fraction = (-(x * dx + y * dy) / squaredLength).coerceIn(0.0, 1.0)
        val distance = hypot(x + fraction * dx, y + fraction * dy)
        val segment = hypot(dx, dy)
        if (distance < bestDistance) {
            bestDistance = distance
            progress = length + fraction * segment
        }
        length += segment
    }
    return progress?.takeIf { length >= 0.10 }?.let { it / length }
}
