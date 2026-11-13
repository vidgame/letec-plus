package be.letecplus.tec

import java.time.Instant
import kotlin.math.ceil
import kotlin.math.floor

internal const val JOURNEY_HOURS = 4L
internal const val JOURNEY_MAX_RIDES = 3
private const val MAX_JOURNEY_OPTIONS = 4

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
)
internal data class JourneyTrip(
    val line: String, val mode: TecMode, val headsign: String, val calls: List<JourneyCall>,
    val key: TecTripKey? = null,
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
}

private val journeyOrder = compareBy<TecJourney> { it.arrival }.thenBy { it.rides }
    .thenBy { it.walkingMetres }.thenByDescending { it.departure }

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

internal fun journeyOptions(transit: List<TecJourney>?, walking: TecJourney?): List<TecJourney>? {
    if (walking == null) return transit
    return (transit.orEmpty() + walking)
        .sortedWith(journeyOrder)
        .take(MAX_JOURNEY_OPTIONS)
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
): List<TecJourney> {
    val start = departure.epochSecond
    val end = start + JOURNEY_HOURS * 3600
    var ready = stops.access(from).associate { (stop, distance) ->
        val walk = walkLeg(from.name, stop.name, from.point, stop.point, start, distance)
        stop to Arrival(walk.arrival, walk.takeIf { distance > 0 }, null, walk.metres)
    }
    val exits = stops.access(to).toMap()
    if (ready.isEmpty() || exits.isEmpty()) return emptyList()
    val candidates = mutableListOf<TecJourney>()
    val transferStops = mutableMapOf<TecStop, List<Pair<TecStop, Double>>>()
    for (rides in 1..JOURNEY_MAX_RIDES) {
        val reached = mutableMapOf<TecStop, Arrival>()
        for (trip in trips) {
            checkCancelled()
            var boarded: JourneyCall? = null
            var prior: Arrival? = null
            var bestExit: Arrival? = null
            var leastWalkingExit: Arrival? = null
            for (call in trip.calls) {
                val arrive = call.arrival
                if (call.alight && boarded != null && arrive != null && arrive in requireNotNull(boarded.departure)..end) {
                    val distance = exits[call.stop]
                    val walking = requireNotNull(prior).walkingMetres
                    val improvesStop = reached[call.stop].isImprovedBy(arrive, walking)
                    if (improvesStop || distance != null) {
                        val alighted = Arrival(arrive, JourneyLeg.Ride(trip, boarded, call), prior, walking)
                        if (improvesStop) reached[call.stop] = alighted
                        if (distance != null) {
                            val walk = walkLeg(call.stop.name, to.name, call.stop.point, to.point, arrive, distance)
                            val finish = if (distance == 0.0) alighted else Arrival(walk.arrival, walk, alighted, walking + walk.metres)
                            if (finish.time <= end) {
                                if (bestExit.isImprovedBy(finish.time, finish.walkingMetres)) bestExit = finish
                                val leastWalking = leastWalkingExit
                                if (leastWalking == null || finish.walkingMetres < leastWalking.walkingMetres ||
                                    (finish.walkingMetres == leastWalking.walkingMetres && finish.time < leastWalking.time)
                                ) leastWalkingExit = finish
                            }
                        }
                    }
                }
                if (call.board && call.departure != null && call.departure <= end) {
                    val atStop = ready[call.stop]
                    if (atStop != null && atStop.time <= call.departure &&
                        atStop.walkingMetres < (prior?.walkingMetres ?: Int.MAX_VALUE) && !atStop.hasRidden(trip)
                    ) {
                        boarded = call
                        prior = atStop
                    }
                }
            }
            val fastestExit = bestExit ?: continue
            fun addCandidate(finish: Arrival) {
                val legs = generateSequence(finish) { it.previous }.mapNotNull { it.leg }.toList().asReversed()
                candidates += TecJourney(legs, rides)
            }
            addCandidate(fastestExit)
            leastWalkingExit?.takeIf {
                it.walkingMetres + 50 <= fastestExit.walkingMetres && it.time <= fastestExit.time + 10 * 60
            }?.let(::addCandidate)
        }
        if (rides == JOURNEY_MAX_RIDES || reached.isEmpty()) break
        val next = mutableMapOf<TecStop, Arrival>()
        for ((stop, arrival) in reached) {
            checkCancelled()
            val nearby = transferStops.getOrPut(stop) { stops.near(stop.point, 0.25) }
            for ((other, distance) in nearby) {
                val metres = walkingMetres(distance)
                val walking = arrival.walkingMetres + metres
                val time = arrival.time + walkingSeconds(metres) + 120
                if (time <= end && next[other].isImprovedBy(time, walking)) {
                    val walk = if (stop == other) null else walkLeg(stop.name, other.name, stop.point, other.point, arrival.time, distance)
                    next[other] = Arrival(time, walk, arrival, walking)
                }
            }
        }
        ready = next
    }
    val ranked = candidates.sortedWith(journeyOrder)
        .distinctBy { it.services.map { ride -> ride.signature() } }
    val byLastService = ranked.groupBy { it.services.last().finalService() }
    val useful = ranked.filter { option ->
        byLastService.getValue(option.services.last().finalService()).none { other ->
            other !== option && other.rides < option.rides && other.departure >= option.departure &&
                other.arrival <= option.arrival && other.walkingMetres <= option.walkingMetres + 50
        }
    }
    val fastest = useful.firstOrNull() ?: return emptyList()
    val competitive = useful.takeWhile { it.arrival <= fastest.arrival + 10 * 60 }
    val simplest = useful.minBy { it.rides }
    val leastWalking = competitive.minBy { it.walkingMetres }
    return (sequenceOf(fastest, simplest, leastWalking) +
        competitive.asSequence().distinctBy { option -> option.services.map { it.trip.line to it.trip.headsign } } + useful)
        .distinctBy { it.services.map(JourneyLeg.Ride::signature) }.take(MAX_JOURNEY_OPTIONS).sortedWith(journeyOrder).toList()
}

private data class Arrival(val time: Long, val leg: JourneyLeg?, val previous: Arrival?, val walkingMetres: Int) {
    fun hasRidden(trip: JourneyTrip) =
        generateSequence(this) { it.previous }.any { (it.leg as? JourneyLeg.Ride)?.trip === trip }
}

private fun Arrival?.isImprovedBy(time: Long, walking: Int) =
    this == null || time < this.time || (time == this.time && walking < walkingMetres)

private data class RideSignature(
    val mode: TecMode, val line: String, val headsign: String, val minute: Long, val board: String, val exit: String,
)

private fun JourneyLeg.Ride.signature() = RideSignature(trip.mode, trip.line, trip.headsign, departure / 60, board.stop.id, exit.stop.id)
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
