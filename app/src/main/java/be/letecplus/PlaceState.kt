package be.letecplus

import android.os.Bundle
import be.letecplus.tec.JourneyPlace
import be.letecplus.tec.TecPoint
import be.letecplus.tec.TecStop

internal fun JourneyPlace.toState() = Bundle().apply {
    putString("name", name)
    putDouble("lat", point.latitude)
    putDouble("lon", point.longitude)
    putString("stop", stop?.id)
}

internal fun Bundle.readPlace(key: String): JourneyPlace? {
    val data = getBundle(key) ?: return null
    val name = data.getString("name") ?: return null
    val point = TecPoint(data.getDouble("lat"), data.getDouble("lon"))
    val stop = data.getString("stop")?.let { TecStop(it, name, point) }
    return JourneyPlace(name, point, stop)
}
