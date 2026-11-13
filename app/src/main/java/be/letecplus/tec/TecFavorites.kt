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

internal data class FavoriteBus(
    val vehicleId: String,
    val routeId: String,
    val line: String,
    val headsign: String = "",
    val displayId: String = vehicleId,
)

internal class TecFavorites(context: Context) {
    private val preferences = context.getSharedPreferences("tec_favorites", Context.MODE_PRIVATE)

    val lines: List<FavoriteLine>
        get() = read(LINE) { routeId, data ->
            val directions = data.optJSONArray("directions")?.let { saved ->
                List(saved.length()) { saved.optString(it) }.filter(String::isNotBlank)
            }.orEmpty()
            FavoriteLine(routeId, data.getString("label"), TecMode.fromCache(data.getLong("mode")), directions)
        }.sortedWith(compareBy<FavoriteLine> { it.label }.thenBy { it.routeId })

    val buses: List<FavoriteBus>
        get() = read(BUS) { vehicleId, data ->
            FavoriteBus(vehicleId, data.getString("routeId"), data.getString("line"),
                data.optString("headsign"), data.optString("displayId", vehicleId))
        }.sortedWith(compareBy<FavoriteBus> { it.line }.thenBy { it.displayId }.thenBy { it.vehicleId })

    fun hasLine(routeId: String) = preferences.contains(LINE + routeId)

    fun hasBus(vehicleId: String) = preferences.contains(BUS + vehicleId)

    fun toggleLine(line: FavoriteLine): Boolean = toggle(LINE + line.routeId) {
        put("label", line.label)
        put("mode", line.mode.cacheCode)
        put("directions", JSONArray(line.directions))
    }

    fun toggleBus(bus: FavoriteBus): Boolean = toggle(BUS + bus.vehicleId) {
        put("routeId", bus.routeId)
        put("line", bus.line)
        put("headsign", bus.headsign)
        put("displayId", bus.displayId)
    }

    fun removeLine(routeId: String) = remove(LINE + routeId)

    fun removeBus(vehicleId: String) = remove(BUS + vehicleId)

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
        const val BUS = "bus:"
    }
}
