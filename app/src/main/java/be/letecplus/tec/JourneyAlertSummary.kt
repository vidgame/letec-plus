package be.letecplus.tec

/**
 * What a departure reminder tells the traveller about the first vehicle to catch.
 * Times are epoch seconds. Delays are signed seconds (negative = ahead of schedule) and null without live data.
 */
internal data class JourneyAlertSummary(
    val stop: String,
    val line: String,
    val mode: TecMode,
    val headsign: String,
    val tripKey: TecTripKey?,
    val scheduledDeparture: Long,
    val departure: Long,
    val departureDelay: Long?,
    val walkToStopSeconds: Long,
    val scheduledArrival: Long,
    val arrival: Long,
    val arrivalDelay: Long?,
    val transfers: Int,
)

/** Summarises the first ride of [journey]; null when the journey is walk-only. */
internal fun journeyAlertSummary(journey: TecJourney): JourneyAlertSummary? {
    val rides = journey.services
    val first = rides.firstOrNull() ?: return null
    val last = rides.last()
    val boarding = first.board
    val scheduledDeparture = boarding.scheduledDeparture ?: boarding.departure ?: return null
    val departureDelay = if (boarding.liveDeparture || boarding.gpsDeparture) {
        requireNotNull(boarding.departure) - scheduledDeparture
    } else null
    val exit = last.exit
    val exitScheduled = exit.scheduledArrival ?: exit.arrival ?: return null
    // Prefer the prediction published for the alighting stop; on a single ride, carry the boarding delay forward.
    val arrivalDelay = when {
        exit.liveArrival || exit.gpsArrival -> requireNotNull(exit.arrival) - exitScheduled
        last === first -> departureDelay
        else -> null
    }
    val lastRideIndex = journey.legs.indexOf(last)
    val walkAfter = journey.legs.drop(lastRideIndex + 1).sumOf { it.arrival - it.departure }
    val walkBefore = journey.legs.take(journey.legs.indexOf(first)).filterIsInstance<JourneyLeg.Walk>()
        .sumOf { it.arrival - it.departure }
    val scheduledArrival = exitScheduled + walkAfter
    return JourneyAlertSummary(
        stop = boarding.stop.name,
        line = first.trip.line,
        mode = first.trip.mode,
        headsign = first.trip.headsign,
        tripKey = first.trip.key,
        scheduledDeparture = scheduledDeparture,
        departure = scheduledDeparture + (departureDelay ?: 0),
        departureDelay = departureDelay,
        walkToStopSeconds = walkBefore,
        scheduledArrival = scheduledArrival,
        arrival = scheduledArrival + (arrivalDelay ?: 0),
        arrivalDelay = arrivalDelay,
        transfers = rides.size - 1,
    )
}

/** Picks the journey that keeps following [tripKey] when it is still reachable, else the recommended one. */
internal fun List<TecJourney>.forAlert(tripKey: TecTripKey?): TecJourney? =
    tripKey?.let { key -> firstOrNull { it.services.firstOrNull()?.trip?.key == key } }
        ?: firstOrNull { it.services.isNotEmpty() }
