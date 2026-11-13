package be.letecplus.tec

import com.google.transit.realtime.GtfsRealtime.FeedHeader
import com.google.transit.realtime.GtfsRealtime.FeedMessage
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import kotlin.math.cos
import kotlin.math.hypot

internal val tecZone: ZoneId = ZoneId.of("Europe/Brussels")
internal const val TEC_LIVE_RADIUS_KM = 30.0
internal const val LATEST_EPOCH_SECOND = 253_402_300_799L

internal data class TecPoint(val latitude: Double, val longitude: Double) {
    // A coarse envelope includes Brussels and cross-border TEC stops without needing GPS.
    val inServiceArea get() = latitude in 49.3..51.1 && longitude in 2.6..6.65
    val nearServiceArea get() = distanceKm(TecPoint(latitude.coerceIn(49.3, 51.1), longitude.coerceIn(2.6, 6.65))) <= TEC_LIVE_RADIUS_KM

    fun distanceKm(other: TecPoint): Double = hypot(
        (other.latitude - latitude) * 111.2,
        (other.longitude - longitude) * 111.2 * cos(Math.toRadians(latitude)),
    )
}

internal data class TecStop(val id: String, val name: String, val point: TecPoint)
internal enum class TecMode(val cacheCode: Long) {
    OTHER(0), BUS(1), METRO(2);

    companion object {
        fun fromGtfs(routeType: Int?) = when (routeType) {
            1 -> METRO
            3, in 700..799 -> BUS
            else -> OTHER
        }

        fun fromCache(code: Long) = entries.firstOrNull { it.cacheCode == code } ?: OTHER
    }
}

internal data class TecRoute(val label: String, val mode: TecMode) {
    val isSupported get() = mode != TecMode.OTHER
}
internal data class TecScheduleInfo(
    val published: LocalDate,
    val validFrom: LocalDate,
    val validUntil: LocalDate,
    val routes: Map<String, TecRoute>,
)

internal data class TecVehicle(
    val id: String,
    val routeId: String,
    val point: TecPoint,
    val observed: Instant,
    val trip: TecTripKey?,
    val stopSequence: Int?,
    val estimatedFromSchedule: Boolean = false,
    val fleetId: String? = null,
) {
    val favoriteId: String get() = fleetId?.let { "fleet:$it" } ?: "entity:$id"
    val displayId: String get() = fleetId ?: id
}

internal data class TecTripKey(val id: String, val day: LocalDate)

internal data class TecSnapshot(val published: Instant, val vehicles: List<TecVehicle>) {
    fun isFresh(now: Instant) = tecFresh(published, now)

    fun freshFavoriteVehicles(ids: Set<String>, now: Instant): Map<String, TecVehicle> {
        if (ids.isEmpty() || !isFresh(now)) return emptyMap()
        return buildMap {
            for (vehicle in vehicles) {
                if (vehicle.estimatedFromSchedule || !tecFresh(vehicle.observed, now)) continue
                val id = vehicle.favoriteId
                if (id in ids && get(id)?.observed?.isAfter(vehicle.observed) != true) put(id, vehicle)
            }
        }
    }

    fun freshVehicleForTrip(key: TecTripKey, now: Instant): TecVehicle? {
        if (!isFresh(now)) return null
        var latest: TecVehicle? = null
        for (vehicle in vehicles) {
            if (vehicle.trip == key && !vehicle.estimatedFromSchedule && tecFresh(vehicle.observed, now) &&
                latest?.observed?.isAfter(vehicle.observed) != true
            ) latest = vehicle
        }
        return latest
    }

    fun freshVehiclesByTrip(now: Instant): Map<TecTripKey, TecVehicle> {
        if (!isFresh(now)) return emptyMap()
        return buildMap {
            for (vehicle in vehicles) {
                val key = vehicle.trip ?: continue
                if (!vehicle.estimatedFromSchedule && tecFresh(vehicle.observed, now) &&
                    get(key)?.observed?.isAfter(vehicle.observed) != true
                ) put(key, vehicle)
            }
        }
    }

    fun near(point: TecPoint, now: Instant) = vehicles.filter {
        tecFresh(it.observed, now) && point.distanceKm(it.point) <= TEC_LIVE_RADIUS_KM
    }

    companion object {
        fun parse(bytes: ByteArray): TecSnapshot {
            val feed = FeedMessage.parseFrom(bytes)
            val header = feed.header
            if (!header.hasTimestamp() || header.timestamp !in 1..LATEST_EPOCH_SECOND ||
                header.incrementality != FeedHeader.Incrementality.FULL_DATASET
            ) {
                throw IOException("Instantané GTFS-RT TEC invalide")
            }
            val published = Instant.ofEpochSecond(header.timestamp)
            val vehicles = feed.entityList.mapNotNull { entity ->
                val vehicle = entity.vehicle
                val position = vehicle.position
                val latitude = position.latitude.toDouble()
                val longitude = position.longitude.toDouble()
                if (!entity.hasVehicle() || entity.isDeleted || !vehicle.hasPosition() ||
                    latitude !in -90.0..90.0 || longitude !in -180.0..180.0 ||
                    (latitude == 0.0 && longitude == 0.0) || entity.id.isBlank()
                ) {
                    return@mapNotNull null
                }
                val timestamp = when {
                    !vehicle.hasTimestamp() || vehicle.timestamp == 0L -> published
                    vehicle.timestamp in 1..LATEST_EPOCH_SECOND -> Instant.ofEpochSecond(vehicle.timestamp)
                    else -> return@mapNotNull null
                }
                val trip = vehicle.trip
                val key = gtfsDate(trip.startDate)?.let { day ->
                    trip.tripId.takeIf(String::isNotBlank)?.let { TecTripKey(it, day) }
                }
                TecVehicle(entity.id, trip.routeId, TecPoint(latitude, longitude), timestamp, key,
                    vehicle.currentStopSequence.takeIf { vehicle.hasCurrentStopSequence() && it >= 0 },
                    fleetId = vehicle.vehicle.id.takeIf(String::isNotBlank))
            }
            return TecSnapshot(published, vehicles.distinctBy { it.id })
        }
    }
}

internal fun tecFresh(timestamp: Instant, now: Instant) =
    timestamp >= now.minusSeconds(90) && timestamp <= now.plusSeconds(30)

internal fun gtfsDate(value: String): LocalDate? = try {
    LocalDate.parse(value, DateTimeFormatter.BASIC_ISO_DATE)
} catch (_: DateTimeParseException) {
    null
}

internal fun gtfsSeconds(value: String): Int? {
    val parts = value.split(':')
    if (parts.size != 3) return null
    val hours = parts[0].toIntOrNull() ?: return null
    val minutes = parts[1].toIntOrNull() ?: return null
    val seconds = parts[2].toIntOrNull() ?: return null
    if (hours !in 0..(Int.MAX_VALUE / 3600 - 1) || minutes !in 0..59 || seconds !in 0..59) return null
    return hours * 3600 + minutes * 60 + seconds
}

internal fun gtfsInstant(day: LocalDate, seconds: Int): Instant =
    day.atTime(LocalTime.NOON).atZone(tecZone).toInstant().minusSeconds(12 * 3600).plusSeconds(seconds.toLong())
