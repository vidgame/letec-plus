package be.letecplus

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.util.Locale

class DestinationTest {
    @Test fun navigationCoordinatesStayValidInFrenchLocale() {
        val original = Locale.getDefault()
        try {
            Locale.setDefault(Locale.FRANCE)
            assertEquals("geo:0,0?q=50.466900,4.867500(Destination)", Destination(50.4669, 4.8675).navigationUri())
        } finally { Locale.setDefault(original) }
    }
    @Test fun invalidCoordinatesAreRejected() {
        listOf(91.0 to 0.0, 0.0 to -181.0, Double.NaN to 0.0, 0.0 to Double.POSITIVE_INFINITY).forEach { (lat, lon) ->
            assertThrows(IllegalArgumentException::class.java) { Destination(lat, lon) }
        }
    }
}
