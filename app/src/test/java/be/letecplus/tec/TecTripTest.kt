package be.letecplus.tec

import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TecTripTest {
    private val noon = Instant.parse("2026-11-08T11:00:00Z")

    @Test fun usesSignedTecDelayAndStopsPropagatingWhenNoDataIsPublished() {
        val stops = (1..7).map { sequence ->
            TecTripStop(sequence, "stop-$sequence", "Arrêt $sequence", noon.plusSeconds(sequence * 60L), true)
        }
        val update = TecTripUpdate(noon, false, 0, listOf(
            TecStopPrediction(1, "stop-1", false, false, null, TecTimePrediction(noon.plusSeconds(62), 120)),
            TecStopPrediction(2, "stop-2", true, false, null, null),
            TecStopPrediction(4, "stop-4", false, true, null, null),
            TecStopPrediction(6, "stop-6", false, false, null, TecTimePrediction(null, -30)),
        ))
        val times = tripTimes(stops, update)
        assertEquals(noon.plusSeconds(180), times[0].predicted)
        assertEquals(120L, times[0].difference)
        assertTrue(times[1].skipped)
        assertEquals(120L, times[2].difference)
        assertNull(times[3].predicted)
        assertNull(times[4].predicted)
        assertEquals(-30L, times[5].difference)
        assertEquals(-30L, times[6].difference)
    }

    @Test fun usesAbsoluteTimeWhenTheProviderDoesNotPublishAnOffset() {
        val stop = TecTripStop(1, "stop-1", "Arrêt", noon, false)
        val prediction = TecTimePrediction(noon.minusSeconds(15), null)
        val update = TecTripUpdate(noon, false, null, listOf(
            TecStopPrediction(null, "stop-1", false, false, prediction, null)
        ))
        assertEquals(-15L, tripTimes(listOf(stop), update).single().difference)
        assertNull(tripTimes(listOf(stop), update.copy(cancelled = true)).single().predicted)
    }

    @Test fun packedChunksRoundTripOutOfOrderGroupsAndNegativeDeltas() {
        val decoded = mutableListOf<Pair<String, List<Int>>>()
        val chunks = GtfsChunks<String>(3) { key, _, bytes ->
            readGtfsChunk(bytes, 3) { decoded += key to it.toList() }
        }
        chunks.add("A", 10007, 50_667_486, 4_613_790)
        chunks.add("A", 10006, 50_667_500, 4_613_779)
        chunks.add("B", 3, 600, -1)
        chunks.add("A", 10008, 50_667_523, 4_613_804)
        chunks.flush()
        assertEquals(listOf(
            "A" to listOf(10007, 50_667_486, 4_613_790),
            "A" to listOf(10006, 50_667_500, 4_613_779),
            "B" to listOf(3, 600, -1),
            "A" to listOf(10008, 50_667_523, 4_613_804),
        ), decoded)
    }
}
