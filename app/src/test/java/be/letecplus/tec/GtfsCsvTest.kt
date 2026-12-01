package be.letecplus.tec

import kotlin.math.roundToInt
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GtfsCsvTest {
    private fun reader(text: String) = GtfsCsvReader(text.toByteArray().inputStream(), "test.txt")

    private fun rows(text: String): List<List<String>> = reader(text).use { csv ->
        buildList { while (csv.next()) add(List(csv.line.count) { csv.line.string(it) }) }
    }

    @Test fun fieldsMatchTheStringParser() {
        val lines = listOf(
            "id,\"NAMUR, \"\"Gare\"\"\",,\"\"", "a,b,c", ",,", "\"x\"", "é,ü,\"ç,ñ\"", "trailing,",
        )
        val parsed = rows("h\n" + lines.joinToString("\n") + "\n")
        assertEquals(lines.map(::csvFields), parsed)
    }

    @Test fun headerBomCrLfBlankLinesAndMissingLastNewline() {
        reader("\uFEFFstop_id,stop_name\r\nA,Gare\r\n\r\nB,Parc").use { csv ->
            assertEquals(mapOf("stop_id" to 0, "stop_name" to 1), csv.columns)
            assertTrue(csv.next())
            assertEquals("Gare", csv.line.string(1))
            assertTrue(csv.next())
            assertEquals("Parc", csv.line.string(csv.column("stop_name")))
            assertFalse(csv.next())
        }
    }

    @Test fun linesLongerThanTheBufferAreRead() {
        val long = "x".repeat(3_000_000)
        val parsed = rows("h\nshort\n$long,end\nlast\n")
        assertEquals(listOf(listOf("short"), listOf(long, "end"), listOf("last")), parsed)
    }

    @Test fun timesFlagsAndIntegers() = reader("t,p,n\n25:07:09,0,12\n,1,-3\n7:5:00, ,x\n08:00:60,2,\n").use { csv ->
        val seen = buildList {
            while (csv.next()) add(Triple(csv.line.seconds(0), csv.line.isFlagSet(1), csv.line.int(2)))
        }
        assertEquals(
            listOf(Triple(gtfsSeconds("25:07:09"), false, 12), Triple(null, true, -3),
                Triple(gtfsSeconds("7:5:00"), false, null), Triple(null, true, null)),
            seen,
        )
        assertEquals(90429, seen[0].first)
    }

    @Test fun microDegreesRoundLikeMathRound() {
        val random = Random(42)
        val samples = buildList {
            addAll(listOf("50.5844955", "-50.5844955", "4.1", "-0.0000005", "0.0000005", "180", "-90.0", "50.12345675"))
            repeat(200_000) {
                val whole = random.nextInt(-180, 181)
                val digits = random.nextInt(0, 10)
                val fraction = (1..digits).joinToString("") { random.nextInt(10).toString() }
                add(if (digits == 0) "$whole" else "$whole.$fraction")
            }
        }
        reader("v\n" + samples.joinToString("\n") + "\n").use { csv ->
            for (sample in samples) {
                assertTrue(csv.next())
                // Exact decimal rounding, halves towards +∞ like Math.round; a double can be off by one on halves.
                val exact = java.math.BigDecimal(sample).movePointRight(6)
                    .setScale(0, if (sample.startsWith("-")) java.math.RoundingMode.HALF_DOWN else java.math.RoundingMode.HALF_UP)
                    .toInt()
                val parsed = csv.line.microDegrees(0)
                assertEquals(sample, exact, parsed)
                assertTrue(sample, kotlin.math.abs(parsed!! - (sample.toDouble() * 1e6).roundToInt()) <= 1)
            }
        }
        reader("v\n1e5\nabc\n\n.\n").use { csv ->
            while (csv.next()) assertNull(csv.line.microDegrees(0))
        }
    }

    @Test fun byteKeyIndexFindsKeysAcrossGrowth() {
        val index = ByteKeyIndex()
        repeat(50_000) { index["gs:tec:$it".toByteArray()] = it + 1L }
        assertEquals(50_000, index.size)
        repeat(50_000) { assertEquals(it + 1L, index["gs:tec:$it".toByteArray()]) }
        assertEquals(-1L, index["absent".toByteArray()])
        reader("id\n\"gs:tec:7\"\ngs:tec:8\n").use { csv ->
            assertTrue(csv.next())
            assertEquals(8L, csv.line.lookup(0, index))
            assertTrue(csv.next())
            assertEquals(9L, csv.line.lookup(0, index))
        }
    }
}
