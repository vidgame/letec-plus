package be.letecplus.tec

import android.content.Context
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

internal data class FavoriteLine(
    val routeId: String,
    val label: String,
    val mode: TecMode,
    val directions: List<String> = emptyList(),
)

internal data class FavoriteJourney(val from: JourneyPlace, val to: JourneyPlace) {
    val title get() = "${from.name} → ${to.name}"
    val key get() = JSONArray(listOf(from.identity(), to.identity())).toString()

    private fun JourneyPlace.identity() = stop?.id?.let { "stop:$it" }
        ?: "point:${point.latitude},${point.longitude}"
}

internal class TecFavorites(context: Context) {
    private val preferences = context.getSharedPreferences("tec_favorites", Context.MODE_PRIVATE)

    val lines: List<FavoriteLine>
        get() = read(LINE) { routeId, data ->
            val directions = data.optJSONArray("directions")?.let { saved ->
                List(saved.length()) { saved.optString(it) }.filter(String::isNotBlank)
            }.orEmpty()
            FavoriteLine(routeId, data.getString("label"), TecMode.fromCache(data.getLong("mode")), directions)
        }.sortedWith(compareBy<FavoriteLine> { it.label }.thenBy { it.routeId })

    val journeys: List<FavoriteJourney>
        get() = read(JOURNEY) { _, data ->
            FavoriteJourney(data.getJSONObject("from").journeyPlace(), data.getJSONObject("to").journeyPlace())
        }.sortedBy(FavoriteJourney::title)

    val stops: List<TecStop>
        get() = read(STOP) { id, data ->
            val place = data.journeyPlace()
            TecStop(id, place.name, place.point)
        }.sortedWith(compareBy<TecStop> { it.name }.thenBy { it.id })

    fun hasStop(area: NearbyStop) = area.platforms.any { preferences.contains(STOP + it.id) }

    fun toggleStop(area: NearbyStop): Boolean = synchronized(lock) {
        if (hasStop(area)) {
            preferences.edit().apply { area.platforms.forEach { remove(STOP + it.id) } }.apply()
            false
        } else {
            val stop = area.main
            preferences.edit().putString(STOP + stop.id, JourneyPlace(stop.name, stop.point, stop).toJson().toString()).apply()
            true
        }
    }

    fun removeStop(stop: TecStop) = remove(STOP + stop.id)

    fun hasLine(routeId: String) = preferences.contains(LINE + routeId)

    fun hasJourney(journey: FavoriteJourney) = preferences.contains(JOURNEY + journey.key)

    fun toggleLine(line: FavoriteLine): Boolean = toggle(LINE + line.routeId) {
        put("label", line.label)
        put("mode", line.mode.cacheCode)
        put("directions", JSONArray(line.directions))
    }

    fun toggleJourney(journey: FavoriteJourney): Boolean = toggle(JOURNEY + journey.key) {
        put("from", journey.from.toJson())
        put("to", journey.to.toJson())
    }

    fun removeLine(routeId: String) = remove(LINE + routeId)

    fun removeJourney(journey: FavoriteJourney) = remove(JOURNEY + journey.key)

    private fun remove(key: String) = synchronized(lock) {
        preferences.edit().remove(key).apply()
    }

    private fun toggle(key: String, encode: JSONObject.() -> Unit): Boolean = synchronized(lock) {
        val added = !preferences.contains(key)
        val edit = preferences.edit()
        if (added) edit.putString(key, JSONObject().apply(encode).toString()) else edit.remove(key)
        edit.apply()
        added
    }

    private fun <T> read(prefix: String, decode: (String, JSONObject) -> T): List<T> =
        preferences.all.mapNotNull { (key, value) ->
            if (!key.startsWith(prefix) || value !is String) return@mapNotNull null
            try {
                decode(key.removePrefix(prefix), JSONObject(value))
            } catch (_: JSONException) {
                null
            }
        }

    private companion object {
        val lock = Any()
        const val LINE = "line:"
        const val JOURNEY = "journey:"
        const val STOP = "stop:"
    }
}

internal fun JourneyPlace.toJson() = JSONObject().apply {
    put("name", name)
    put("lat", point.latitude)
    put("lon", point.longitude)
    stop?.let { put("stop", it.id) }
}

internal fun JSONObject.journeyPlace(): JourneyPlace {
    val point = TecPoint(getDouble("lat"), getDouble("lon"))
    if (point.latitude !in -90.0..90.0 || point.longitude !in -180.0..180.0) {
        throw JSONException("Coordonnées du favori invalides")
    }
    val name = getString("name")
    val stop = optString("stop").takeIf(String::isNotBlank)?.let { TecStop(it, name, point) }
    return JourneyPlace(name, point, stop)
}
