package be.letecplus.tec

import org.json.JSONException
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.time.Instant

class TecHttpHelpersTest {
    @Test fun retryAfterDatesFollowRfc1123() {
        assertEquals(Instant.parse("2026-12-12T08:30:00Z"), httpDate("Sat, 12 Dec 2026 08:30:00 GMT"))
        assertEquals(Instant.parse("2026-12-12T07:30:00Z"), httpDate("Sat, 12 Dec 2026 08:30:00 +0100"))
        assertNull(httpDate(null))
        assertNull(httpDate("120"))
        assertNull(httpDate(""))
        assertNull(httpDate("2026-12-12T08:30:00Z"))
    }

    @Test fun copiesUpToTheLimitThenRefuses() {
        val data = ByteArray(200_000) { (it % 256).toByte() }
        val output = ByteArrayOutputStream()
        ByteArrayInputStream(data).copyLimitedTo(output, data.size.toLong())
        assertArrayEquals(data, output.toByteArray())
        assertThrows(IOException::class.java) { ByteArrayInputStream(data).copyLimitedTo(ByteArrayOutputStream(), data.size - 1L) }
        val empty = ByteArrayOutputStream()
        ByteArrayInputStream(byteArrayOf()).copyLimitedTo(empty, 0)
        assertEquals(0, empty.size())
    }

    @Test fun favouritePlacesRoundTripThroughJson() {
        val stop = TecStop("Bcrgsud1", "Charleroi Gare du Sud", TecPoint(50.4041, 4.4385))
        val withStop = JourneyPlace(stop.name, stop.point, stop)
        assertEquals(withStop, JSONObject(withStop.toJson().toString()).journeyPlace())
        val point = JourneyPlace("Maison", TecPoint(50.5, 4.5))
        assertEquals(point, point.toJson().journeyPlace())
        val blankStop = point.toJson().put("stop", " ")
        assertNull(blankStop.journeyPlace().stop)
    }

    @Test fun invalidFavouritePlacesAreRejected() {
        val valid = JourneyPlace("Maison", TecPoint(50.5, 4.5)).toJson()
        assertThrows(JSONException::class.java) { JSONObject(valid.toString()).put("lat", 91.0).journeyPlace() }
        assertThrows(JSONException::class.java) { JSONObject(valid.toString()).put("lon", -181.0).journeyPlace() }
        assertThrows(JSONException::class.java) { JSONObject(valid.toString()).apply { remove("name") }.journeyPlace() }
        assertThrows(JSONException::class.java) { JSONObject(valid.toString()).put("lat", "nord").journeyPlace() }
    }

    @Test fun favouriteJourneyKeysDependOnStopsOrCoordinates() {
        val stop = TecStop("S1", "Arrêt", TecPoint(50.0, 4.0))
        val a = FavoriteJourney(JourneyPlace("A", stop.point, stop), JourneyPlace("B", TecPoint(50.1, 4.1)))
        assertEquals("A → B", a.title)
        assertEquals("""["stop:S1","point:50.1,4.1"]""", a.key)
        assertEquals(a.key, a.copy(from = a.from.copy(name = "Autre nom")).key, "renaming keeps the favourite")
        assertNotEquals(a.key, FavoriteJourney(a.to, a.from).key, "the direction matters")
    }

    private fun assertEquals(expected: Any?, actual: Any?, message: String) = org.junit.Assert.assertEquals(message, expected, actual)
    private fun assertNotEquals(unexpected: Any?, actual: Any?, message: String) = org.junit.Assert.assertNotEquals(message, unexpected, actual)
}
