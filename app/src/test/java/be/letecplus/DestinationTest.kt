package be.letecplus

import org.junit.Assert.assertThrows
import org.junit.Test

class DestinationTest {
    @Test fun invalidCoordinatesAreRejected() {
        listOf(91.0 to 0.0, 0.0 to -181.0, Double.NaN to 0.0, 0.0 to Double.POSITIVE_INFINITY).forEach { (lat, lon) ->
            assertThrows(IllegalArgumentException::class.java) { Destination(lat, lon) }
        }
    }
}
