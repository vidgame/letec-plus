package be.letecplus.tec

import java.io.Closeable
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream

private const val MAX_LINE = 16 * 1024 * 1024

/**
 * Reads GTFS CSV rows straight from bytes. Fields are located in place and only converted when asked for, which
 * avoids a String per field on tables with millions of rows (stop_times, shapes).
 */
internal class GtfsCsvReader(private val input: InputStream, name: String) : Closeable {
    private var buffer = ByteArray(1 shl 20)
    private var length = 0
    private var position = 0
    private var eof = false
    val line = GtfsLine()
    val columns: Map<String, Int>

    init {
        if (!nextLine()) throw IOException("Table GTFS vide : $name")
        columns = List(line.count) { line.string(it).removePrefix("\uFEFF").trim() }
            .withIndex().associate { it.value to it.index }
    }

    fun column(name: String): Int = columns[name] ?: -1

    /** Moves to the next non-blank row. */
    fun next(): Boolean {
        while (nextLine()) {
            if (line.count > 1 || !line.isBlank(0)) return true
        }
        return false
    }

    private fun nextLine(): Boolean {
        while (true) {
            var end = position
            while (end < length && buffer[end] != '\n'.code.toByte()) end++
            if (end < length || (eof && end > position)) {
                var stop = end
                if (stop > position && buffer[stop - 1] == '\r'.code.toByte()) stop--
                line.parse(buffer, position, stop)
                position = if (end < length) end + 1 else end
                return true
            }
            if (eof) return false
            fill()
        }
    }

    private fun fill() {
        if (position > 0) {
            System.arraycopy(buffer, position, buffer, 0, length - position)
            length -= position
            position = 0
        }
        if (length == buffer.size) {
            if (buffer.size >= MAX_LINE) throw IOException("Ligne GTFS trop longue")
            buffer = buffer.copyOf(buffer.size * 2)
        }
        val read = input.read(buffer, length, buffer.size - length)
        if (read < 0) eof = true else length += read
    }

    override fun close() = input.close()
}

internal class GtfsLine {
    lateinit var data: ByteArray
        private set
    private var starts = IntArray(16)
    private var ends = IntArray(16)
    private var escaped = BooleanArray(16)
    var count = 0
        private set

    fun parse(bytes: ByteArray, from: Int, to: Int) {
        data = bytes
        count = 0
        var start = from
        var quoted = false
        for (index in from until to) {
            when (bytes[index]) {
                QUOTE -> quoted = !quoted
                COMMA -> if (!quoted) {
                    add(start, index)
                    start = index + 1
                }
            }
        }
        add(start, to)
    }

    private fun add(rawStart: Int, rawEnd: Int) {
        if (count == starts.size) {
            starts = starts.copyOf(count * 2)
            ends = ends.copyOf(count * 2)
            escaped = escaped.copyOf(count * 2)
        }
        var start = rawStart
        var end = rawEnd
        var hasEscapes = false
        if (end - start >= 2 && data[start] == QUOTE && data[end - 1] == QUOTE) {
            start++
            end--
            for (index in start until end) if (data[index] == QUOTE) hasEscapes = true
        }
        starts[count] = start
        ends[count] = end
        escaped[count] = hasEscapes
        count++
    }

    fun start(column: Int) = starts[column]
    fun end(column: Int) = ends[column]
    private fun present(column: Int) = column in 0 until count

    fun string(column: Int): String {
        if (!present(column)) return ""
        val value = String(data, starts[column], ends[column] - starts[column], Charsets.UTF_8)
        return if (escaped[column]) value.replace("\"\"", "\"") else value
    }

    fun isBlank(column: Int): Boolean {
        if (!present(column)) return true
        for (index in starts[column] until ends[column]) if (data[index] != SPACE) return false
        return true
    }

    /** True when the trimmed value is neither empty nor "0" (GTFS pickup and drop-off types). */
    fun isFlagSet(column: Int): Boolean {
        if (!present(column)) return false
        var start = starts[column]
        var end = ends[column]
        while (start < end && data[start] == SPACE) start++
        while (end > start && data[end - 1] == SPACE) end--
        return end > start && !(end - start == 1 && data[start] == '0'.code.toByte())
    }

    fun int(column: Int): Int? {
        if (!present(column)) return null
        return parseInt(starts[column], ends[column])
    }

    /** GTFS time "H:MM:SS" (hours may exceed 24) in seconds; null when empty or invalid. */
    fun seconds(column: Int): Int? {
        if (!present(column)) return null
        val start = starts[column]
        val end = ends[column]
        val first = indexOf(COLON, start, end)
        if (first < 0) return null
        val second = indexOf(COLON, first + 1, end)
        if (second < 0 || indexOf(COLON, second + 1, end) >= 0) return null
        val hours = parseInt(start, first) ?: return null
        val minutes = parseInt(first + 1, second) ?: return null
        val seconds = parseInt(second + 1, end) ?: return null
        if (hours !in 0..(Int.MAX_VALUE / 3600 - 1) || minutes !in 0..59 || seconds !in 0..59) return null
        return hours * 3600 + minutes * 60 + seconds
    }

    /** Decimal degrees as rounded millionths, or null when the value is not a plain decimal number. */
    fun microDegrees(column: Int): Int? {
        if (!present(column)) return null
        var index = starts[column]
        val end = ends[column]
        if (index == end) return null
        val negative = data[index] == MINUS
        if (negative || data[index] == PLUS) index++
        var whole = 0L
        var digits = 0
        while (index < end && data[index] in ZERO..NINE) {
            whole = whole * 10 + (data[index] - ZERO)
            if (whole > 1_000_000) return null
            index++
            digits++
        }
        var fraction = 0L
        var scale = 0
        var seventh = 0
        var beyond = false
        if (index < end && data[index] == DOT) {
            index++
            while (index < end && data[index] in ZERO..NINE) {
                val digit = data[index] - ZERO
                when {
                    scale < 6 -> fraction = fraction * 10 + digit
                    scale == 6 -> seventh = digit
                    digit != 0 -> beyond = true
                }
                scale++
                index++
                digits++
            }
        }
        if (index != end || digits == 0) return null
        repeat((6 - scale).coerceAtLeast(0)) { fraction *= 10 }
        var micros = whole * 1_000_000 + fraction
        // Same as Math.round: an exact half goes towards positive infinity.
        val roundMagnitude = if (negative) seventh > 5 || (seventh == 5 && beyond) else seventh >= 5
        if (roundMagnitude) micros++
        if (negative) micros = -micros
        return micros.toInt()
    }

    fun sameBytes(column: Int, other: ByteArray, otherLength: Int): Boolean {
        if (!present(column)) return otherLength == 0
        val start = starts[column]
        val size = ends[column] - start
        if (size != otherLength) return false
        for (index in 0 until size) if (data[start + index] != other[index]) return false
        return true
    }

    /** Copies the field's bytes into [target] (grown when needed) and returns it with the length. */
    fun copyBytes(column: Int, target: ByteArray): Pair<ByteArray, Int> {
        if (!present(column)) return target to 0
        val size = ends[column] - starts[column]
        val out = if (target.size >= size) target else ByteArray(size * 2)
        System.arraycopy(data, starts[column], out, 0, size)
        return out to size
    }

    fun lookup(column: Int, index: ByteKeyIndex): Long {
        if (!present(column)) return -1
        if (escaped[column]) return index[string(column).toByteArray(Charsets.UTF_8)]
        return index.get(data, starts[column], ends[column])
    }

    private fun indexOf(byte: Byte, from: Int, to: Int): Int {
        for (index in from until to) if (data[index] == byte) return index
        return -1
    }

    private fun parseInt(from: Int, to: Int): Int? {
        var index = from
        if (index == to) return null
        val negative = data[index] == MINUS
        if (negative || data[index] == PLUS) index++
        if (index == to) return null
        var value = 0L
        while (index < to) {
            val byte = data[index]
            if (byte !in ZERO..NINE) return null
            value = value * 10 + (byte - ZERO)
            if (value > Int.MAX_VALUE) return null
            index++
        }
        return (if (negative) -value else value).toInt()
    }

    private companion object {
        const val QUOTE = '"'.code.toByte()
        const val COMMA = ','.code.toByte()
        const val SPACE = ' '.code.toByte()
        const val COLON = ':'.code.toByte()
        const val MINUS = '-'.code.toByte()
        const val PLUS = '+'.code.toByte()
        const val DOT = '.'.code.toByte()
        const val ZERO = '0'.code.toByte()
        const val NINE = '9'.code.toByte()
    }
}

/** Byte string → number map, so a row's identifier is found without building a String. */
internal class ByteKeyIndex {
    private var keys = arrayOfNulls<ByteArray>(1024)
    private var values = LongArray(1024)
    var size = 0
        private set

    operator fun set(key: ByteArray, value: Long) {
        if ((size + 1) * 2 > keys.size) grow()
        var slot = slot(key, 0, key.size)
        while (true) {
            val existing = keys[slot]
            if (existing == null) {
                keys[slot] = key
                values[slot] = value
                size++
                return
            }
            if (existing.contentEquals(key)) {
                values[slot] = value
                return
            }
            slot = (slot + 1) and (keys.size - 1)
        }
    }

    operator fun get(key: ByteArray): Long = get(key, 0, key.size)

    fun get(data: ByteArray, start: Int, end: Int): Long {
        var slot = slot(data, start, end)
        while (true) {
            val existing = keys[slot] ?: return -1
            if (matches(existing, data, start, end)) return values[slot]
            slot = (slot + 1) and (keys.size - 1)
        }
    }

    private fun matches(key: ByteArray, data: ByteArray, start: Int, end: Int): Boolean {
        if (key.size != end - start) return false
        for (index in key.indices) if (key[index] != data[start + index]) return false
        return true
    }

    private fun slot(data: ByteArray, start: Int, end: Int): Int {
        var hash = -0x7ee3623b // FNV-1a offset basis
        for (index in start until end) {
            hash = (hash xor (data[index].toInt() and 0xff)) * 0x01000193
        }
        hash = hash xor (hash ushr 16)
        return hash and (keys.size - 1)
    }

    private fun grow() {
        val oldKeys = keys
        val oldValues = values
        keys = arrayOfNulls(oldKeys.size * 2)
        values = LongArray(oldKeys.size * 2)
        size = 0
        for (index in oldKeys.indices) oldKeys[index]?.let { set(it, oldValues[index]) }
    }
}

/** Reports how many bytes have been read, to drive a progress bar. */
internal class CountingInputStream(input: InputStream, private val counted: (Long) -> Unit) : FilterInputStream(input) {
    override fun read(): Int = super.read().also { if (it >= 0) counted(1) }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int =
        super.read(buffer, offset, length).also { if (it > 0) counted(it.toLong()) }
}
