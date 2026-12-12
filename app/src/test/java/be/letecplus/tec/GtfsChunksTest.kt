package be.letecplus.tec

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class GtfsChunksTest {
    private fun roundTrip(width: Int, rows: List<Pair<String, IntArray>>): Pair<List<Pair<String, List<Int>>>, List<Triple<String, Int, Int>>> {
        val decoded = mutableListOf<Pair<String, List<Int>>>()
        val parts = mutableListOf<Triple<String, Int, Int>>()
        val chunks = GtfsChunks<String>(width) { key, part, bytes ->
            parts += Triple(key, part, bytes.size)
            readGtfsChunk(bytes, width) { decoded += key to it.toList() }
        }
        rows.forEach { (key, values) -> chunks.add(key, *values) }
        chunks.flush()
        return decoded to parts
    }

    @Test fun extremeAndNegativeValuesSurviveDeltaEncoding() {
        val rows = listOf(
            "a" to intArrayOf(0, Int.MAX_VALUE), "a" to intArrayOf(-1, Int.MIN_VALUE),
            "a" to intArrayOf(Int.MIN_VALUE, 0), "a" to intArrayOf(123_456, -654_321),
        )
        val (decoded, _) = roundTrip(2, rows)
        assertEquals(rows.map { it.first to it.second.toList() }, decoded)
    }

    @Test fun eachKeyStartsANewChunkWithFreshDeltas() {
        val rows = listOf("a" to intArrayOf(100), "a" to intArrayOf(101), "b" to intArrayOf(5), "a" to intArrayOf(7))
        val (decoded, parts) = roundTrip(1, rows)
        assertEquals(listOf("a" to listOf(100), "a" to listOf(101), "b" to listOf(5), "a" to listOf(7)), decoded)
        assertEquals(listOf("a", "b", "a"), parts.map { it.first })
        assertEquals(listOf(0, 1, 2), parts.map { it.second })
    }

    @Test fun longRunsAreSplitEvery8192Rows() {
        val rows = List(8192 * 2 + 1) { "k" to intArrayOf(it, it * 3) }
        val (decoded, parts) = roundTrip(2, rows)
        assertEquals(3, parts.size)
        assertEquals(rows.size, decoded.size)
        assertEquals(listOf(16384, 49152), decoded.last().second)
    }

    @Test fun smallDeltasTakeOneBytePerValue() {
        val (_, parts) = roundTrip(3, List(100) { "k" to intArrayOf(it, 2 * it, 60 * it / 60) })
        assertTrue(parts.single().third <= 3 * 100 + 3)
    }

    @Test fun wrongWidthAndEmptyFlushes() {
        val chunks = GtfsChunks<String>(2) { _, _, _ -> error("nothing to save") }
        chunks.flush()
        assertThrows(IllegalStateException::class.java) { chunks.add("k", 1) }
    }

    @Test fun truncatedChunksAreRejected() {
        assertThrows(IOException::class.java) { readGtfsChunk(byteArrayOf(0x80.toByte()), 1) {} }
        assertThrows(IOException::class.java) { readGtfsChunk(byteArrayOf(-1, -1, -1, -1, -1, 1), 1) {} }
        val rows = mutableListOf<List<Int>>()
        readGtfsChunk(byteArrayOf(), 2) { rows += it.toList() }
        assertEquals(emptyList<List<Int>>(), rows)
    }
}
