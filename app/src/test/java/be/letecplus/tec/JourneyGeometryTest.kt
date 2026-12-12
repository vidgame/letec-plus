package be.letecplus.tec

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class JourneyGeometryTest {
    // A straight east-west street in Charleroi, one point every ~70 m.
    private val street = List(11) { TecPoint(50.41, 4.44 + it * 0.001) }

    @Test fun shapeIsClippedBetweenTheTwoStops() {
        val from = TecPoint(50.4101, 4.4421)
        val to = TecPoint(50.4099, 4.4479)
        val clipped = clipJourneyShape(street, from, to)!!
        assertEquals(from, clipped.first())
        assertEquals(to, clipped.last())
        assertEquals(street.subList(2, 9), clipped.subList(1, clipped.size - 1))
    }

    @Test fun shapesThatDoNotFitAreRefused() {
        assertNull(clipJourneyShape(street, street[3], street[3]), "same stop")
        assertNull(clipJourneyShape(listOf(street[0]), street[0], street[1]), "a single point")
        assertNull(clipJourneyShape(street, street[8], street[2]), "the shape goes the other way")
        assertNull(clipJourneyShape(street, TecPoint(50.42, 4.442), street[8]), "stop 1 km off the shape")
    }

    @Test fun adjacentDuplicatesAreDroppedOthersKept() {
        val a = TecPoint(50.0, 4.0)
        val b = TecPoint(50.1, 4.1)
        assertEquals(listOf(a, b, a), listOf(a, a, b, b, a).filterAdjacentDuplicates())
        assertEquals(emptyList<TecPoint>(), emptyList<TecPoint>().filterAdjacentDuplicates())
    }

    @Test fun aStopIsCoveredWithin75Metres() {
        assertTrue(street.coversStop(TecPoint(50.4105, 4.445)), "about 55 m north of the street")
        assertFalse(street.coversStop(TecPoint(50.411, 4.445)), "about 110 m north")
        assertFalse(street.coversStop(TecPoint(50.41, 4.47)), "past the end of the street")
        assertFalse(listOf(street[0], street[0]).coversStop(street[0]), "degenerate segment")
        assertFalse(listOf(street[0]).coversStop(street[0]), "a single point has no segment")
    }

    @Test fun distancesAndServiceArea() {
        val charleroi = TecPoint(50.4108, 4.4446)
        val namur = TecPoint(50.4674, 4.8720)
        assertEquals(30.9, charleroi.distanceKm(namur), 0.6)
        assertEquals(0.0, charleroi.distanceKm(charleroi), 0.0)
        assertTrue(charleroi.inServiceArea)
        assertFalse(TecPoint(48.85, 2.35).inServiceArea, "Paris")
        assertTrue(TecPoint(50.85, 4.35).inServiceArea, "Brussels")
        assertTrue(TecPoint(49.2, 5.0).nearServiceArea, "just over the French border")
        assertFalse(TecPoint(48.85, 2.35).nearServiceArea)
    }

    private fun assertNull(value: Any?, message: String) = org.junit.Assert.assertNull(message, value)
    private fun assertTrue(value: Boolean, message: String) = org.junit.Assert.assertTrue(message, value)
    private fun assertFalse(value: Boolean, message: String) = org.junit.Assert.assertFalse(message, value)
}
