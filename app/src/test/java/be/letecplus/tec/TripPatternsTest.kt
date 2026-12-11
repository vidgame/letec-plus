package be.letecplus.tec

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TripPatternsTest {
    /** Saved pattern rows by id, decoded back. */
    private class Store {
        val rows = mutableMapOf<Int, MutableList<List<Int>>>()
        val save: (Int, Int, ByteArray) -> Unit = { id, _, bytes ->
            readGtfsChunk(bytes, 5) { rows.getOrPut(id, ::mutableListOf) += it.toList() }
        }
    }

    private fun rebuild(store: Store, patterns: TripPatterns, trip: Int): List<List<Int>> {
        val start = patterns.startOf[trip]
        return store.rows.getValue(patterns.patternOf[trip]).map { (sequence, stop, arrival, departure, access) ->
            listOf(sequence, stop, if (arrival == NO_TIME) -1 else arrival + start,
                if (departure == NO_TIME) -1 else departure + start, access)
        }
    }

    @Test fun tripsShiftedInTimeShareAPatternAndAreRebuiltExactly() {
        val store = Store()
        val patterns = TripPatterns(4, store.save)
        // Trips 1 and 2: same stops and running times, 1 h apart. Trip 3: slower at rush hour. Trip 4: other loop.
        val trips = mapOf(
            1 to listOf(listOf(1, 10, -1, 21600, 0), listOf(2, 11, 21720, 21780, 0), listOf(3, 12, 21900, -1, 2)),
            2 to listOf(listOf(1, 10, -1, 25200, 0), listOf(2, 11, 25320, 25380, 0), listOf(3, 12, 25500, -1, 2)),
            3 to listOf(listOf(1, 10, -1, 28800, 0), listOf(2, 11, 29040, 29100, 0), listOf(3, 12, 29400, -1, 2)),
            4 to listOf(listOf(1, 10, -1, 32400, 0), listOf(2, 20, 32700, 32700, 0), listOf(3, 21, 33000, -1, 2)),
        )
        for ((trip, rows) in trips) for (row in rows.reversed()) patterns.add(trip, row[0], row[1], row[2], row[3], row[4])
        patterns.finish()
        assertFalse(patterns.interleaved)
        assertEquals(patterns.patternOf[1], patterns.patternOf[2])
        assertTrue(patterns.patternOf[3] != patterns.patternOf[1])
        assertTrue(patterns.patternOf[4] != patterns.patternOf[1])
        assertEquals(3, patterns.count)
        for ((trip, rows) in trips) assertEquals(rows, rebuild(store, patterns, trip))
    }

    @Test fun arrivalBeforeTheFirstDepartureIsKept() {
        val store = Store()
        val patterns = TripPatterns(1, store.save)
        patterns.add(1, 1, 5, 3600, 3720, 0)
        patterns.add(1, 2, 6, 3900, -1, 0)
        patterns.finish()
        assertEquals(listOf(listOf(1, 5, 3600, 3720, 0), listOf(2, 6, 3900, -1, 0)), rebuild(store, patterns, 1))
    }

    @Test fun aTripComingBackLaterIsReported() {
        val patterns = TripPatterns(2, Store().save)
        patterns.add(1, 1, 5, -1, 100, 0)
        patterns.add(2, 1, 5, -1, 200, 0)
        patterns.add(1, 2, 6, 150, -1, 0)
        patterns.finish()
        assertTrue(patterns.interleaved)
        patterns.reset()
        assertFalse(patterns.interleaved)
        assertEquals(0, patterns.patternOf[1])
    }

    @Test fun shapeSimplificationKeepsEndsAndCornersWithinTolerance() {
        val points = ShapePoints()
        // A straight line along a meridian with a 30 m corner in the middle, points every ~1 m.
        for (index in 0..200) {
            val longitude = 4_000_000 + if (index == 100) 400 else 0
            points.add(index + 1, 50_000_000 + index * 9, longitude)
        }
        val kept = mutableListOf<Int>()
        points.simplified(1.0) { sequence, _, _ -> kept += sequence }
        assertEquals(listOf(1, 100, 101, 102, 201), kept)

        points.clear()
        points.add(3, 1, 1)
        points.add(1, 0, 0)
        points.add(1, 9, 9)
        val ordered = mutableListOf<Int>()
        points.simplified(1.0) { sequence, latitude, _ -> ordered += sequence * 100 + latitude }
        assertEquals(listOf(100, 301), ordered)
    }

    /** The publisher sends shapes already simplified (server/publish_schedule.py): simplifying them again keeps them. */
    @Test fun simplifyingASimplifiedShapeKeepsEveryPoint() {
        val random = java.util.Random(7)
        repeat(50) {
            val points = ShapePoints()
            var latitude = 50_400_000 + random.nextInt(200_000)
            var longitude = 4_400_000 + random.nextInt(200_000)
            var heading = random.nextDouble() * 2 * Math.PI
            // A winding road sampled every 2-6 m with GPS-like jitter, as in TEC's shapes.txt.
            for (sequence in 1..3_000) {
                heading += random.nextGaussian() * 0.08
                val step = 2 + random.nextDouble() * 4
                latitude += (step * kotlin.math.cos(heading) / 0.111195).toInt() + random.nextInt(5) - 2
                longitude += (step * kotlin.math.sin(heading) / 0.0709).toInt() + random.nextInt(7) - 3
                points.add(sequence, latitude, longitude)
            }
            val once = mutableListOf<Triple<Int, Int, Int>>()
            points.simplified(1.0) { sequence, lat, lon -> once += Triple(sequence, lat, lon) }
            points.clear()
            for ((sequence, lat, lon) in once) points.add(sequence, lat, lon)
            val twice = mutableListOf<Triple<Int, Int, Int>>()
            points.simplified(1.0) { sequence, lat, lon -> twice += Triple(sequence, lat, lon) }
            assertEquals(once, twice)
        }
    }
}
