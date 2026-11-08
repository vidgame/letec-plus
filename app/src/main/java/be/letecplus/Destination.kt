package be.letecplus

import java.util.Locale

/** Coordinates only: a route is deliberately delegated to a navigation application. */
data class Destination(val latitude: Double, val longitude: Double) {
    init {
        require(latitude.isFinite() && latitude in -90.0..90.0)
        require(longitude.isFinite() && longitude in -180.0..180.0)
    }
    fun coordinates(): String = String.format(Locale.US, "%.6f,%.6f", latitude, longitude)
    fun navigationUri(): String = "geo:0,0?q=${coordinates()}(Destination)"
}
