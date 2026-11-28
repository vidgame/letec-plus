package be.letecplus.tec

import android.content.Context
import java.time.DayOfWeek
import java.time.LocalTime
import java.time.ZonedDateTime
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** Daily departure reminder attached to a favourite journey. An empty [days] set means "next occurrence only". */
internal data class JourneyAlert(
    val journey: FavoriteJourney,
    val time: LocalTime,
    val days: Set<DayOfWeek> = DayOfWeek.entries.toSet(),
    val enabled: Boolean = true,
    /** Start from the phone's live location when the reminder fires instead of the saved departure. */
    val fromCurrentLocation: Boolean = false,
) {
    val key get() = journey.key
    val repeats get() = days.isNotEmpty()
}

/** Next moment, strictly after [now], at which [alert] should fire, or null when it is disabled. */
internal fun JourneyAlert.nextTrigger(now: ZonedDateTime): ZonedDateTime? {
    if (!enabled) return null
    val today = now.toLocalDate()
    for (offset in 0L..7L) {
        val day = today.plusDays(offset)
        if (repeats && day.dayOfWeek !in days) continue
        val candidate = day.atTime(time).atZone(now.zone)
        if (candidate.isAfter(now)) return candidate
    }
    return null
}

internal enum class JourneyAlertStatus { WAITING, SHOWN, NO_SERVICE, NO_SCHEDULE, BLOCKED, TOO_LATE, FAILED }

internal class JourneyAlerts(context: Context) {
    private val preferences = context.getSharedPreferences("journey_alerts", Context.MODE_PRIVATE)

    val all: List<JourneyAlert>
        get() = preferences.all.mapNotNull { (key, value) ->
            if (!key.startsWith(ALERT) || value !is String) null else decode(value)
        }

    operator fun get(journeyKey: String): JourneyAlert? =
        preferences.getString(ALERT + journeyKey, null)?.let(::decode)

    fun save(alert: JourneyAlert) = synchronized(lock) {
        preferences.edit().putString(ALERT + alert.key, encode(alert).toString()).apply()
    }

    fun remove(journeyKey: String) = synchronized(lock) {
        preferences.edit().remove(ALERT + journeyKey).remove(TRIGGERED + journeyKey).remove(STATUS + journeyKey).apply()
    }

    /** When the alarm last went off, so a run delayed by a missing connection can tell how late it is. */
    fun markTriggered(journeyKey: String, epochSecond: Long) =
        preferences.edit().putLong(TRIGGERED + journeyKey, epochSecond).commit()

    /** What happened the last time this reminder ran, shown on the reminder page to explain a missing notification. */
    fun setStatus(journeyKey: String, status: JourneyAlertStatus, epochSecond: Long) =
        preferences.edit().putString(STATUS + journeyKey, "$epochSecond|${status.name}").commit()

    fun status(journeyKey: String): Pair<Long, JourneyAlertStatus>? =
        preferences.getString(STATUS + journeyKey, null)?.split('|')?.takeIf { it.size == 2 }?.let { (time, name) ->
            val status = JourneyAlertStatus.entries.firstOrNull { it.name == name } ?: return null
            time.toLongOrNull()?.let { it to status }
        }

    fun triggeredAt(journeyKey: String): Long? =
        preferences.getLong(TRIGGERED + journeyKey, -1).takeIf { it >= 0 }

    private fun encode(alert: JourneyAlert) = JSONObject().apply {
        put("from", alert.journey.from.toJson())
        put("to", alert.journey.to.toJson())
        put("minute", alert.time.hour * 60 + alert.time.minute)
        put("days", JSONArray(alert.days.sorted().map(DayOfWeek::getValue)))
        put("enabled", alert.enabled)
        put("here", alert.fromCurrentLocation)
    }

    private fun decode(value: String): JourneyAlert? = try {
        val data = JSONObject(value)
        val minute = data.getInt("minute")
        if (minute !in 0 until 24 * 60) throw JSONException("Heure invalide")
        val days = data.optJSONArray("days")?.let { saved ->
            List(saved.length()) { saved.optInt(it) }.filter { it in 1..7 }.map(DayOfWeek::of).toSet()
        }.orEmpty()
        JourneyAlert(
            FavoriteJourney(data.getJSONObject("from").journeyPlace(), data.getJSONObject("to").journeyPlace()),
            LocalTime.of(minute / 60, minute % 60), days, data.optBoolean("enabled", true), data.optBoolean("here"),
        )
    } catch (_: JSONException) {
        null
    }

    private companion object {
        val lock = Any()
        const val ALERT = "alert:"
        const val TRIGGERED = "triggered:"
        const val STATUS = "status:"
    }
}
