package be.letecplus.tec

import java.time.Instant
import kotlin.math.ceil
import kotlin.math.floor

internal const val JOURNEY_HOURS = 4L
internal const val JOURNEY_MAX_RIDES = 3
private const val MAX_JOURNEY_OPTIONS = 4
private const val MIN_TRANSFER_SECONDS = 120L
private const val COMFORTABLE_TRANSFER_MARGIN = 180L

internal data class JourneyPlace(val name: String, val point: TecPoint, val stop: TecStop? = null)
internal data class JourneyCall(
    val stop: TecStop,
    val arrival: Long?,
    val departure: Long?,
    val board: Boolean = true,
    val alight: Boolean = true,
    val liveArrival: Boolean = false,
    val liveDeparture: Boolean = false,
    val gpsArrival: Boolean = false,
    val gpsDeparture: Boolean = false,
    val sequence: Int? = null,
    val scheduledArrival: Long? = null,
    val scheduledDeparture: Long? = null,
)
internal data class JourneyTrip(
    val line: String, val mode: TecMode, val headsign: String, val calls: List<JourneyCall>,
    val key: TecTripKey? = null,
    val routeId: String? = null,
)

internal sealed interface JourneyLeg {
    val from: String
    val to: String
    val departure: Long
    val arrival: Long

    data class Walk(
        override val from: String, override val to: String, override val departure: Long,
        override val arrival: Long, val metres: Int, val start: TecPoint, val end: TecPoint,
    ) : JourneyLeg

    data class Ride(val trip: JourneyTrip, val board: JourneyCall, val exit: JourneyCall) : JourneyLeg {
        override val from get() = board.stop.name
        override val to get() = exit.stop.name
        override val departure get() = requireNotNull(board.departure)
        override val arrival get() = requireNotNull(exit.arrival)
    }
}

internal data class TecJourney(val legs: List<JourneyLeg>, val rides: Int) {
    val arrival get() = legs.last().arrival
    val services = legs.filterIsInstance<JourneyLeg.Ride>()
    val departure = services.firstOrNull()?.let { ride ->
        ride.departure - (legs.first() as? JourneyLeg.Walk).let { if (it == null) 0L else it.arrival - it.departure }
    } ?: legs.first().departure
    val walkingMetres = legs.filterIsInstance<JourneyLeg.Walk>().sumOf { it.metres }
    val transferMargin = legs.fold(TransferProgress()) { progress, leg ->
        when (leg) {
            is JourneyLeg.Walk -> progress.copy(readyAt = leg.arrival)
            is JourneyLeg.Ride -> TransferProgress(
                readyAt = leg.arrival,
                margin = if (progress.hasRidden) {
                    minOf(progress.margin, leg.departure - progress.readyAt - MIN_TRANSFER_SECONDS)
                } else progress.margin,
                hasRidden = true,
            )
        }
    }.margin
}

private data class TransferProgress(
    val readyAt: Long = 0,
    val margin: Long = COMFORTABLE_TRANSFER_MARGIN,
    val hasRidden: Boolean = false,
)

private val journeyOrder = compareBy<TecJourney> { it.arrival }.thenBy { it.rides }
    .thenBy { it.walkingMetres }.thenByDescending { it.transferMargin }.thenByDescending { it.departure }

// Express the trade-offs in seconds so their effect on the recommendation is explicit.
private val recommendationOrder = compareBy<TecJourney> {
    it.arrival + (it.rides - 1).coerceAtLeast(0) * 240 + walkingSeconds(it.walkingMetres) / 2 +
        (COMFORTABLE_TRANSFER_MARGIN - it.transferMargin).coerceAtLeast(0)
}.then(journeyOrder)

internal fun TecJourney.liveVehicles(snapshot: TecSnapshot?, now: Instant): List<TecVehicle> {
    val vehicles = snapshot?.freshVehiclesByTrip(now).orEmpty()
    return services.mapNotNull { it.liveVehicle(vehicles) }.distinctBy { it.id }
}

internal fun JourneyLeg.Ride.liveVehicle(vehicles: Map<TecTripKey, TecVehicle>): TecVehicle? {
    val vehicle = vehicles[trip.key] ?: return null
    val currentSequence = vehicle.stopSequence
    val exitSequence = exit.sequence
    return vehicle.takeIf { currentSequence == null || exitSequence == null || currentSequence <= exitSequence }
}

internal val TecJourney.destinationPoint: TecPoint
    get() = when (val last = legs.last()) {
        is JourneyLeg.Walk -> last.end
        is JourneyLeg.Ride -> last.exit.stop.point
    }

internal fun directWalkingJourney(from: JourneyPlace, to: JourneyPlace, departure: Instant): TecJourney? {
    val distance = from.point.distanceKm(to.point)
    if (distance <= 0.0 || distance > 3.0) return null
    val walk = walkLeg(from.name, to.name, from.point, to.point, departure.epochSecond, distance)
    return TecJourney(listOf(walk), rides = 0)
}

internal class JourneyStops(stops: Collection<TecStop>) {
    private val cells = stops.groupBy { it.point.cell() }

    fun near(point: TecPoint, km: Double): List<Pair<TecStop, Double>> {
        val (lat, lon) = point.cell()
        val nearby = mutableListOf<Pair<TecStop, Double>>()
        for (y in lat - 1..lat + 1) for (x in lon - 1..lon + 1) {
            for (stop in cells[y to x].orEmpty()) {
                val distance = point.distanceKm(stop.point)
                if (distance <= km) nearby += stop to distance
            }
        }
        return nearby
    }

    // A cell is wider than any walking radius used by the planner in the TEC service area.
    private fun TecPoint.cell() = floor(latitude * 50).toInt() to floor(longitude * 50).toInt()
}

internal fun planJourneys(
    from: JourneyPlace,
    to: JourneyPlace,
    departure: Instant,
    stops: JourneyStops,
    trips: List<JourneyTrip>,
    checkCancelled: () -> Unit = {},
    walking: TecJourney? = null,
): List<TecJourney> {
    val start = departure.epochSecond
    val end = start + JOURNEY_HOURS * 3600
    var ready = stops.access(from).associate { (stop, distance) ->
        val walk = walkLeg(from.name, stop.name, from.point, stop.point, start, distance)
        stop to listOf(Arrival(walk.arrival, walk.takeIf { distance > 0 }, null, walk.metres))
    }
    val exits = stops.access(to).toMap()
    if (ready.isEmpty() || exits.isEmpty()) return listOfNotNull(walking)
    val candidates = mutableListOf<TecJourney>()
    val transferStops = mutableMapOf<TecStop, List<Pair<TecStop, Double>>>()
    for (rides in 1..JOURNEY_MAX_RIDES) {
        val reached = mutableMapOf<TecStop, MutableList<Arrival>>()
        for (trip in trips) {
            checkCancelled()
            val boarded = mutableListOf<Boarding>()
            val finishes = mutableListOf<Arrival>()
            for (call in trip.calls) {
                val arrive = call.arrival
                if (call.alight && arrive != null && arrive <= end) {
                    val walk = if (boarded.isEmpty()) null else exits[call.stop]?.let { distance ->
                        walkLeg(call.stop.name, to.name, call.stop.point, to.point, arrive, distance)
                    }
                    for (boarding in boarded) {
                        if (arrive < requireNotNull(boarding.call.departure)) continue
                        val prior = boarding.prior
                        val alighted = Arrival(arrive, JourneyLeg.Ride(trip, boarding.call, call),
                            prior, prior.walkingMetres, boarding.margin)
                        if (rides < JOURNEY_MAX_RIDES) reached.getOrPut(call.stop, ::mutableListOf).offer(alighted)
                        if (walk != null) {
                            val finish = if (walk.metres == 0) alighted else
                                Arrival(walk.arrival, walk, alighted, prior.walkingMetres + walk.metres, boarding.margin)
                            if (finish.time <= end) finishes.offer(finish)
                        }
                    }
                }
                if (call.board && call.departure != null && call.departure <= end) {
                    for (prior in ready[call.stop].orEmpty()) {
                        if (prior.time > call.departure) continue
                        val margin = if (rides == 1) prior.margin else minOf(prior.margin, call.departure - prior.time)
                        val boarding = Boarding(call, prior, margin)
                        if (boarded.any { it.dominates(boarding) }) continue
                        boarded.removeAll { boarding.dominates(it) }
                        boarded += boarding
                    }
                }
            }
            for (finish in finishes) {
                val legs = generateSequence(finish) { it.previous }.mapNotNull { it.leg }.toList().asReversed()
                candidates += TecJourney(legs, rides)
            }
        }
        if (reached.isEmpty()) break
        val next = mutableMapOf<TecStop, MutableList<Arrival>>()
        for ((stop, arrivals) in reached) {
            checkCancelled()
            val nearby = transferStops.getOrPut(stop) { stops.near(stop.point, 0.25) }
            for ((other, distance) in nearby) {
                val metres = walkingMetres(distance)
                val duration = walkingSeconds(metres) + MIN_TRANSFER_SECONDS
                for (arrival in arrivals) {
                    val time = arrival.time + duration
                    if (time > end) continue
                    val walk = if (stop == other) null else walkLeg(stop.name, other.name, stop.point, other.point, arrival.time, distance)
                    next.getOrPut(other, ::mutableListOf).offer(
                        Arrival(time, walk, arrival, arrival.walkingMetres + metres, arrival.margin),
                    )
                }
            }
        }
        ready = next
    }
    return selectJourneyOptions(candidates + listOfNotNull(walking))
}

private fun selectJourneyOptions(candidates: List<TecJourney>): List<TecJourney> {
    val ranked = candidates.sortedWith(journeyOrder)
        .distinctBy { it.services.map { ride -> ride.signature() } }
    val byLastService = ranked.groupBy { it.services.lastOrNull()?.finalService() }
    val useful = ranked.filter { option ->
        byLastService.getValue(option.services.lastOrNull()?.finalService()).none { other ->
            other !== option && other.rides < option.rides && other.departure >= option.departure &&
                other.arrival <= option.arrival && other.walkingMetres <= option.walkingMetres &&
                other.transferMargin >= option.transferMargin
        }
    }
    val fastest = useful.firstOrNull() ?: return emptyList()
    val competitive = useful.takeWhile { it.arrival <= fastest.arrival + 30 * 60 }
    val recommended = competitive.minWith(recommendationOrder)
    val simpler = competitive.firstOrNull { it.rides in 1 until recommended.rides }
    val lessWalking = competitive.minBy { it.walkingMetres }.takeIf { it.walkingMetres + 100 <= recommended.walkingMetres }
    val safer = competitive.firstOrNull {
        recommended.rides > 1 && it.transferMargin >= recommended.transferMargin + 60 &&
            it.arrival <= recommended.arrival + 10 * 60
    }
    val preferred = listOfNotNull(recommended, fastest, simpler, lessWalking, safer).distinct()
    val seenPatterns = preferred.mapTo(mutableSetOf()) { it.pattern() }
    val alternatives = competitive.sortedWith(recommendationOrder).filter { seenPatterns.add(it.pattern()) }
    val backups = useful.takeWhile { it.arrival <= fastest.arrival + 60 * 60 }
    val selected = (preferred + alternatives + backups).distinct().take(MAX_JOURNEY_OPTIONS)
    return listOf(recommended) + selected.drop(1).sortedWith(journeyOrder)
}

private fun TecJourney.pattern() = services.map { Triple(it.trip.mode, it.trip.line, it.trip.headsign) }

private data class Arrival(
    val time: Long, val leg: JourneyLeg?, val previous: Arrival?, val walkingMetres: Int,
    val margin: Long = COMFORTABLE_TRANSFER_MARGIN,
) {
    fun dominates(other: Arrival) =
        time <= other.time && walkingMetres <= other.walkingMetres && margin >= other.margin
}

private fun MutableList<Arrival>.offer(candidate: Arrival) {
    if (any { it.dominates(candidate) }) return
    removeAll { candidate.dominates(it) }
    add(candidate)
}

private data class Boarding(val call: JourneyCall, val prior: Arrival, val margin: Long) {
    fun dominates(other: Boarding) =
        prior.walkingMetres <= other.prior.walkingMetres && margin >= other.margin &&
            requireNotNull(call.departure) <= requireNotNull(other.call.departure)
}

private data class RideSignature(
    val mode: TecMode, val line: String, val headsign: String, val departure: Long, val arrival: Long,
    val board: String, val exit: String,
)

private fun JourneyLeg.Ride.signature() =
    RideSignature(trip.mode, trip.line, trip.headsign, departure, arrival, board.stop.id, exit.stop.id)
private fun JourneyLeg.Ride.finalService() = trip.key ?: trip.calls.first().let {
    listOf(trip.mode.name, trip.line, trip.headsign, it.departure.toString())
}

private fun JourneyStops.access(place: JourneyPlace): List<Pair<TecStop, Double>> =
    near(place.point, if (place.stop == null) 0.9 else 0.25)

private fun walkLeg(from: String, to: String, start: TecPoint, end: TecPoint, departure: Long, km: Double): JourneyLeg.Walk {
    // Approximate the walk from straight-line distance with room for street detours.
    val metres = walkingMetres(km)
    return JourneyLeg.Walk(from, to, departure, departure + walkingSeconds(metres), metres, start, end)
}

private fun walkingMetres(km: Double) = ceil(km * 1250).toInt()
private fun walkingSeconds(metres: Int) = ceil(metres / 1.25).toLong()
