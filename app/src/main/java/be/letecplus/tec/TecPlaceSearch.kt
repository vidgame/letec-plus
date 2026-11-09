package be.letecplus.tec

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URLEncoder
import org.json.JSONException
import org.json.JSONObject

internal data class TecPlaceResult(val place: JourneyPlace, val address: String)

internal fun searchTecPlaces(query: String): List<TecPlaceResult> {
    val encoded = URLEncoder.encode(query, "UTF-8")
    val url = "https://photon.komoot.io/api/?q=$encoded&bbox=2.45,49.25,6.75,51.65&limit=20&lang=fr"
    return tecGet(url, "application/json", timeoutMillis = 5_000) { response, _ ->
        val bytes = ByteArrayOutputStream()
        response.inputStream.use { it.copyLimitedTo(bytes, 256 * 1024L) }
        try {
            val features = JSONObject(bytes.toString("UTF-8")).getJSONArray("features")
            (0 until features.length()).mapNotNull { index ->
                val feature = features.optJSONObject(index) ?: return@mapNotNull null
                val coordinates = feature.optJSONObject("geometry")?.optJSONArray("coordinates")
                    ?: return@mapNotNull null
                val point = TecPoint(coordinates.optDouble(1), coordinates.optDouble(0))
                if (point.latitude !in 49.25..51.65 || point.longitude !in 2.45..6.75) return@mapNotNull null
                val data = feature.optJSONObject("properties") ?: return@mapNotNull null
                fun property(key: String) = data.optString(key).trim().takeUnless { data.isNull(key) }.orEmpty()
                val street = listOf(property("street"), property("housenumber")).filter(String::isNotBlank).joinToString(" ")
                val city = listOf(property("city"), property("locality"), property("district"))
                    .firstOrNull(String::isNotBlank).orEmpty()
                val name = listOf(property("name"), street, city).firstOrNull(String::isNotBlank)
                    ?: return@mapNotNull null
                val locality = listOf(property("postcode"), city).filter(String::isNotBlank).joinToString(" ")
                val address = listOf(street, locality, property("country"))
                    .filter { it.isNotBlank() && !it.equals(name, ignoreCase = true) }.distinct().joinToString(" · ")
                TecPlaceResult(JourneyPlace(name, point), address)
            }.distinctBy { it.place.name to it.place.point }
        } catch (error: JSONException) {
            throw IOException("Réponse de recherche de lieux invalide", error)
        }
    }
}
