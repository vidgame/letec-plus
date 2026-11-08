package be.letecplus.tec

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException

/** Small delta-encoded chunks keep the complete timetable and geometry off the SQLite row index. */
internal class GtfsChunks<Key : Any>(
    private val width: Int,
    private val save: (Key, Int, ByteArray) -> Unit,
) {
    private val bytes = ByteArrayOutputStream()
    private val previous = IntArray(width)
    private var current: Key? = null
    private var count = 0
    private var part = 0

    fun add(key: Key, vararg values: Int) {
        check(values.size == width)
        if (key != current || count == 8192) {
            flush()
            current = key
        }
        values.forEachIndexed { index, value ->
            val delta = value - previous[index]
            previous[index] = value
            var encoded = (delta shl 1) xor (delta shr 31)
            while (encoded and 127 != encoded) {
                bytes.write((encoded and 127) or 128)
                encoded = encoded ushr 7
            }
            bytes.write(encoded)
        }
        count++
    }

    fun flush() {
        val key = current ?: return
        if (count == 0) return
        save(key, part++, bytes.toByteArray())
        bytes.reset()
        previous.fill(0)
        count = 0
    }
}

internal fun readGtfsChunk(bytes: ByteArray, width: Int, row: (IntArray) -> Unit) {
    val input = ByteArrayInputStream(bytes)
    val values = IntArray(width)
    while (input.available() > 0) {
        for (index in values.indices) {
            val encoded = input.readGtfsInt()
            values[index] += (encoded ushr 1) xor -(encoded and 1)
        }
        row(values)
    }
}

private fun ByteArrayInputStream.readGtfsInt(): Int {
    var value = 0
    for (shift in 0..28 step 7) {
        val byte = read()
        if (byte == -1) break
        value = value or ((byte and 127) shl shift)
        if (byte < 128) return value
    }
    throw IOException("Bloc GTFS invalide")
}
