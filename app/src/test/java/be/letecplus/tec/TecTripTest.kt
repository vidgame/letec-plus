package be.letecplus.tec

import java.time.Instant
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TecTripTest {
    private val noon = Instant.parse("2026-11-08T11:00:00Z")

    @Test fun usesStopCoordinatesWhenNoUsableOfficialTraceIsAvailable() {
        val start = TecPoint(50.4, 4.4)
        val end = TecPoint(50.41, 4.4)
        val stops = listOf(
            TecTripStop(1, "first", "Départ", noon, true, point = start),
            TecTripStop(2, "last", "Terminus", noon.plusSeconds(60), false, point = end),
        )
        val trip = TecTripSchedule("1", "Terminus", LocalDate.of(2026, 11, 8), stops, listOf(start, start))
        assertFalse(trip.hasOfficialTrace)
        assertEquals(listOf(start, end), trip.mapTrace)

        val official = trip.copy(shape = listOf(start, TecPoint(50.405, 4.41), end))
        assertTrue(official.hasOfficialTrace)
        assertEquals(official.shape, official.mapTrace)
    }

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

    @Test fun arrivalUsesItsOwnEventAndScheduledTimeWhenABusWaitsAtTheStop() {
        val stop = TecTripStop(2, "stop-2", "Arrêt", noon.plusSeconds(120), true, arrival = noon)
        val update = TecTripUpdate(noon, false, null, listOf(
            TecStopPrediction(2, stop.id, false, false, TecTimePrediction(null, 30), TecTimePrediction(null, 60))
        ))
        assertEquals(noon.plusSeconds(30), tripTimes(listOf(stop), update).single().predicted)
        assertEquals(noon.plusSeconds(180), tripTimes(listOf(stop), update, preferDeparture = true).single().predicted)
        val departureOnly = update.copy(stops = listOf(update.stops.single().copy(
            arrival = null, departure = TecTimePrediction(noon.plusSeconds(180), null)
        )))
        assertEquals(noon.plusSeconds(60), tripTimes(listOf(stop), departureOnly).single().predicted)
    }

    @Test fun fillsMissingArrivalsFromFreshGpsWithoutReplacingOfficialTimes() {
        val start = TecPoint(50.4, 4.4)
        val end = TecPoint(50.41, 4.4)
        val midway = TecPoint(50.405, 4.4)
        val first = TecTripStop(1, "first", "Départ", noon.minusSeconds(90), true, point = start)
        val next = TecTripStop(2, "next", "Arrêt", noon.plusSeconds(30), true, point = end)
        val last = TecTripStop(3, "last", "Terminus", noon.plusSeconds(120), false)
        val published = noon.plusSeconds(150)
        val times = listOf(TecTripTime(first, null, null), TecTripTime(next, null, null), TecTripTime(last, published, 30))
        val vehicle = TecVehicle("bus", "route", midway, noon, null, 2)
        val shape = listOf(start, end)
        val result = times.withGpsEstimates(shape, vehicle, noon)
        assertNull(result[0].predicted)
        assertEquals(noon.plusSeconds(60), result[1].predicted)
        assertTrue(result[1].estimatedFromGps)
        assertEquals(times[2], result[2])
        assertEquals(times, times.withGpsEstimates(shape, vehicle, noon.plusSeconds(91)))
        assertEquals(times, times.withGpsEstimates(shape, vehicle.copy(point = TecPoint(50.405, 4.41)), noon))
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
