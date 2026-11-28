package be.letecplus.tec

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NearbyStopsTest {
    private val center = TecPoint(50.46, 4.86)
    private fun stop(id: String, name: String, northKm: Double) =
        TecStop(id, name, center.copy(latitude = center.latitude + northKm / 111.2))

    @Test fun closestPlatformRepresentsBothDirectionsButDistantNamesakesStaySeparate() {
        val near = stop("A", "Gare", 0.07)
        val opposite = stop("B", "GARE", 0.12)
        val far = stop("C", "Gare", 0.8)
        val school = stop("D", "École", 0.25)
        val areas = nearestStopAreas(center, listOf(far, opposite, school, near))
        assertEquals(listOf(near, school, far), areas.map { it.main })
        assertEquals(listOf(near, opposite), areas.first().platforms)
        assertEquals(0.07, areas.first().distanceKm, 0.001)
    }

    @Test fun radiusLimitsTheListButKeepsBothPlatformsOfABorderStop() {
        val inside = stop("A", "Pont", 1.96)
        val otherSide = stop("B", "Pont", 2.04)
        val outside = stop("C", "Église", 2.01)
        val areas = nearestStopAreas(center, listOf(outside, otherSide, inside))
        assertEquals(listOf(inside, otherSide), areas.single().platforms)
        assertTrue(nearestStopAreas(center, listOf(outside)).isEmpty())
    }

    @Test fun listLimitCountsStopsAndStillIncludesTheLastStopsOppositePlatform() {
        val stops = (1..15).map { stop(it.toString(), "Arrêt $it", it / 20.0) }
        val opposite = stop("bis", "Arrêt 12", 0.79)
        val areas = nearestStopAreas(center, stops + opposite)
        assertEquals(12, areas.size)
        assertEquals(listOf(stops[11], opposite), areas.last().platforms)
    }
}
