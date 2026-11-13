package be.letecplus.tec

import com.google.transit.realtime.GtfsRealtime.Alert
import com.google.transit.realtime.GtfsRealtime.EntitySelector
import com.google.transit.realtime.GtfsRealtime.FeedHeader
import com.google.transit.realtime.GtfsRealtime.FeedMessage
import com.google.transit.realtime.GtfsRealtime.TranslatedString
import java.io.IOException
import java.time.Instant

internal const val TEC_ALERT_CACHE_SECONDS = 600

internal data class TecAlerts(val published: Instant, private val alerts: List<Alert>) {
    fun messages(
        route: String?,
        stops: Set<String> = emptySet(),
        trip: TecTripKey? = null,
        from: Instant = Instant.now(),
        to: Instant = from,
        mode: TecMode? = null,
        lineOnly: Boolean = false,
    ): List<String> = alerts.asSequence()
        .filter { alert ->
            (alert.activePeriodCount == 0 || alert.activePeriodList.any { period ->
                (!period.hasStart() || period.start <= to.epochSecond) &&
                    (!period.hasEnd() || period.end > from.epochSecond)
            }) && alert.informedEntityList.any { it.matches(route, stops, trip, mode, lineOnly) }
        }
        .mapNotNull { alert ->
            listOfNotNull(alert.headerText.french(), alert.descriptionText.french())
                .distinct().joinToString("\n").takeIf(String::isNotBlank)
        }
        .distinct().toList()

    companion object {
        fun parse(bytes: ByteArray): TecAlerts {
            val feed = FeedMessage.parseFrom(bytes)
            if (feed.header.incrementality != FeedHeader.Incrementality.FULL_DATASET) {
                throw IOException("Flux d’alertes GTFS-RT incomplet")
            }
            val published = if (feed.header.hasTimestamp()) Instant.ofEpochSecond(feed.header.timestamp)
                else Instant.now()
            return TecAlerts(published, feed.entityList.filter { it.hasAlert() && !it.isDeleted }.map { it.alert })
        }
    }
}

private fun TranslatedString.french(): String? {
    val translations = translationList.filter { it.text.isNotBlank() }
    return (translations.firstOrNull { it.language.substringBefore('-').equals("fr", ignoreCase = true) }
        ?: translations.firstOrNull { !it.hasLanguage() }
        ?: translations.firstOrNull())?.text?.trim()
}

private fun EntitySelector.matches(
    route: String?, stops: Set<String>, tripKey: TecTripKey?, mode: TecMode?, lineOnly: Boolean,
): Boolean {
    if (hasRouteId() && routeId != route) return false
    // Une fiche de ligne couvre tous ses arrêts et tous ses sens, y compris les arrêts déviés.
    if (lineOnly && hasRouteId()) return true
    if (hasStopId() && stopId !in stops) return false
    if (hasRouteType() && (mode == null || TecMode.fromGtfs(routeType) != mode)) return false
    if (hasDirectionId()) return false
    if (hasTrip()) {
        if (tripKey == null || !trip.hasTripId() || trip.tripId != tripKey.id) return false
        if (trip.hasStartDate() && gtfsDate(trip.startDate) != tripKey.day) return false
        if (trip.hasRouteId() && trip.routeId != route) return false
    }
    return !lineOnly || hasRouteId() || hasAgencyId() || hasRouteType()
}
