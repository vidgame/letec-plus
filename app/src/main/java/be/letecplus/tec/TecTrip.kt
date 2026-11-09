package be.letecplus.tec

import com.google.transit.realtime.GtfsRealtime.FeedHeader
import com.google.transit.realtime.GtfsRealtime.FeedMessage
import com.google.transit.realtime.GtfsRealtime.TripDescriptor
import com.google.transit.realtime.GtfsRealtime.TripUpdate.StopTimeEvent
import com.google.transit.realtime.GtfsRealtime.TripUpdate.StopTimeUpdate.ScheduleRelationship
import java.io.IOException
import java.time.Duration
import java.time.Instant
import java.time.LocalDate

internal data class TecTripSchedule(
    val line: String,
    val destination: String,
    val published: LocalDate,
    val stops: List<TecTripStop>,
    val shape: List<TecPoint>,
    val mode: TecMode = TecMode.OTHER,
) {
    val hasOfficialTrace = shape.size >= 2 && shape.any { it != shape.first() }
    val mapTrace = if (hasOfficialTrace) shape else stops.mapNotNull(TecTripStop::point)
}

internal data class TecTripStop(
    val sequence: Int,
    val id: String,
    val name: String,
    val scheduled: Instant?,
    val usesDeparture: Boolean,
    val arrival: Instant? = null,
    val point: TecPoint? = null,
) {
    val plannedArrival get() = arrival ?: scheduled
}

internal data class TecStopPrediction(
    val sequence: Int?,
    val stopId: String,
    val skipped: Boolean,
    val noData: Boolean,
    val arrival: TecTimePrediction?,
    val departure: TecTimePrediction?,
)

internal data class TecTimePrediction(val time: Instant?, val delay: Int?)
internal data class TecTripUpdate(
    val observed: Instant,
    val cancelled: Boolean,
    val delay: Int?,
    val stops: List<TecStopPrediction>,
)
internal data class TecTripUpdates(val published: Instant, val trips: Map<TecTripKey, TecTripUpdate>) {
    companion object {
        fun parse(bytes: ByteArray): TecTripUpdates {
            val feed = FeedMessage.parseFrom(bytes)
            if (feed.header.timestamp !in 1..LATEST_EPOCH_SECOND ||
                feed.header.incrementality != FeedHeader.Incrementality.FULL_DATASET
            ) throw IOException("Instantané de prévisions TEC invalide")

            val published = Instant.ofEpochSecond(feed.header.timestamp)
            val trips = feed.entityList.mapNotNull { entity ->
                if (entity.isDeleted || !entity.hasTripUpdate()) return@mapNotNull null
                val update = entity.tripUpdate
                val trip = update.trip
                val day = gtfsDate(trip.startDate) ?: return@mapNotNull null
                if (trip.tripId.isBlank()) return@mapNotNull null
                val observed = update.timestamp.takeIf { it in 1..LATEST_EPOCH_SECOND }
                    ?.let(Instant::ofEpochSecond) ?: published
                val cancelled = trip.scheduleRelationship == TripDescriptor.ScheduleRelationship.CANCELED
                TecTripKey(trip.tripId, day) to TecTripUpdate(
                    observed, cancelled, update.delay.takeIf { update.hasDelay() },
                    update.stopTimeUpdateList.map { stop ->
                        TecStopPrediction(
                            stop.stopSequence.takeIf { stop.hasStopSequence() && it >= 0 },
                            stop.stopId,
                            stop.scheduleRelationship == ScheduleRelationship.SKIPPED,
                            stop.scheduleRelationship == ScheduleRelationship.NO_DATA,
                            stop.arrival.takeIf { stop.hasArrival() }?.prediction(),
                            stop.departure.takeIf { stop.hasDeparture() }?.prediction(),
                        )
                    },
                )
            }.groupBy({ it.first }, { it.second }).mapValues { (_, updates) -> updates.maxBy { it.observed } }
            return TecTripUpdates(published, trips)
        }

        private fun StopTimeEvent.prediction() = TecTimePrediction(
            time.takeIf { it in 1..LATEST_EPOCH_SECOND }?.let(Instant::ofEpochSecond),
            delay.takeIf { hasDelay() },
        )
    }
}

internal data class TecTripTime(
    val stop: TecTripStop,
    val predicted: Instant?,
    val difference: Long?,
    val skipped: Boolean = false,
    val estimatedFromGps: Boolean = false,
)

internal fun tripTimes(
    stops: List<TecTripStop>, update: TecTripUpdate?, preferDeparture: Boolean = false,
): List<TecTripTime> {
    if (update == null || update.cancelled) return stops.map { TecTripTime(it, null, null) }
    val bySequence = update.stops.filter { it.sequence != null }.associateBy { it.sequence }
    // A stop ID alone is ambiguous on a loop, so use it only for stops visited once.
    val uniqueStops = stops.groupingBy { it.id }.eachCount()
    val byId = update.stops.filter { it.sequence == null && uniqueStops[it.stopId] == 1 }.associateBy { it.stopId }
    var delay = update.delay?.toLong()
    return stops.map { stop ->
        val prediction = bySequence[stop.sequence]?.takeIf { it.stopId.isBlank() || it.stopId == stop.id } ?: byId[stop.id]
        if (prediction?.skipped == true) return@map TecTripTime(stop, null, null, skipped = true)
        if (prediction?.noData == true) {
            delay = null
            return@map TecTripTime(stop, null, null)
        }
        val scheduled = if (preferDeparture && stop.usesDeparture) stop.scheduled else stop.plannedArrival
        val arrival = prediction?.arrival?.takeIf { it.time != null || it.delay != null }
        val departure = prediction?.departure
        val event = if (stop.usesDeparture && (preferDeparture || stop.arrival == null)) departure ?: arrival
            else arrival ?: departure
        val eventBaseline = if (event === departure && stop.usesDeparture) stop.scheduled else stop.plannedArrival
        // On the TEC feed, time can still be the planned time when a signed delay is supplied.
        val offset = event?.delay?.toLong()
            ?: event?.time?.let { time -> eventBaseline?.let { Duration.between(it, time).seconds } }
        val predicted = scheduled?.let { time -> offset?.let(time::plusSeconds) }
            ?: event?.time ?: scheduled?.let { time -> delay?.let(time::plusSeconds) }
        val difference = if (scheduled != null && predicted != null) Duration.between(scheduled, predicted).seconds else null
        delay = difference ?: event?.delay?.toLong() ?: delay
        TecTripTime(stop, predicted, difference)
    }
}
