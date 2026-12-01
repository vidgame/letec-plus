package be.letecplus.tec

import java.io.ByteArrayOutputStream
import kotlin.math.cos
import kotlin.math.hypot

/** Marks a missing arrival or departure in a pattern (pattern times are relative and may be negative). */
internal const val NO_TIME = Int.MIN_VALUE

/**
 * Groups trips by pattern: the same stops in the same order, the same time offsets from the trip's start and the
 * same pickup and drop-off rules. Each distinct pattern is saved once through [save] (as [GtfsChunks] of
 * sequence, stop, arrival, departure, access with times relative to the start); [patternOf] and [startOf] give
 * each trip its pattern and absolute start (seconds after the service day's noon minus 12 h).
 *
 * Rows of a trip must arrive together; when a trip comes back later, [interleaved] is set and the caller sorts
 * the rows and starts again after [reset].
 */
internal class TripPatterns(tripCount: Int, private val save: (Int, Int, ByteArray) -> Unit) {
    val patternOf = IntArray(tripCount + 1)
    val startOf = IntArray(tripCount + 1)
    var interleaved = false
        private set
    private val known = HashMap<String, Int>()
    private var chunks = GtfsChunks<Int>(5, save)
    private var trip = 0
    private var size = 0
    private var sequences = IntArray(64)
    private var stops = IntArray(64)
    private var arrivals = IntArray(64)
    private var departures = IntArray(64)
    private var access = IntArray(64)
    private var order = IntArray(64)
    private val key = ByteArrayOutputStream()

    val count get() = known.size

    fun add(trip: Int, sequence: Int, stop: Int, arrival: Int, departure: Int, access: Int) {
        if (trip != this.trip) {
            finishTrip()
            this.trip = trip
        }
        if (size == sequences.size) {
            val grown = size * 2
            sequences = sequences.copyOf(grown)
            stops = stops.copyOf(grown)
            arrivals = arrivals.copyOf(grown)
            departures = departures.copyOf(grown)
            this.access = this.access.copyOf(grown)
            order = order.copyOf(grown)
        }
        sequences[size] = sequence
        stops[size] = stop
        arrivals[size] = arrival
        departures[size] = departure
        this.access[size] = access
        size++
    }

    fun finish() {
        finishTrip()
        chunks.flush()
    }

    fun reset() {
        patternOf.fill(0)
        startOf.fill(0)
        interleaved = false
        known.clear()
        chunks = GtfsChunks(5, save)
        trip = 0
        size = 0
    }

    private fun finishTrip() {
        val current = trip
        val rows = size
        size = 0
        if (current <= 0 || rows == 0) return
        if (patternOf[current] != 0) {
            interleaved = true
            return
        }
        // Stable insertion sort by sequence: rows usually arrive ordered.
        for (index in 0 until rows) {
            var position = index
            while (position > 0 && sequences[order[position - 1]] > sequences[index]) {
                order[position] = order[position - 1]
                position--
            }
            order[position] = index
        }
        var start = 0
        for (position in 0 until rows) {
            val row = order[position]
            val time = if (departures[row] >= 0) departures[row] else arrivals[row]
            if (time >= 0) {
                start = time
                break
            }
        }
        key.reset()
        for (position in 0 until rows) {
            val row = order[position]
            writeKey(sequences[row])
            writeKey(stops[row])
            writeKey(relative(arrivals[row], start))
            writeKey(relative(departures[row], start))
            writeKey(access[row])
        }
        val signature = String(key.toByteArray(), Charsets.ISO_8859_1)
        val pattern = known.getOrPut(signature) {
            val id = known.size + 1
            for (position in 0 until rows) {
                val row = order[position]
                chunks.add(id, sequences[row], stops[row], relative(arrivals[row], start),
                    relative(departures[row], start), access[row])
            }
            id
        }
        patternOf[current] = pattern
        startOf[current] = start
    }

    private fun relative(time: Int, start: Int) = if (time < 0) NO_TIME else time - start

    private fun writeKey(value: Int) {
        var encoded = (value shl 1) xor (value shr 31)
        while (encoded and 127.inv() != 0) {
            key.write((encoded and 127) or 128)
            encoded = encoded ushr 7
        }
        key.write(encoded)
    }
}

/** Points of one shape, simplified (Douglas–Peucker) before they are stored. */
internal class ShapePoints {
    private var sequences = IntArray(256)
    private var latitudes = IntArray(256)
    private var longitudes = IntArray(256)
    private var size = 0

    fun add(sequence: Int, latitude: Int, longitude: Int) {
        if (size == sequences.size) {
            sequences = sequences.copyOf(size * 2)
            latitudes = latitudes.copyOf(size * 2)
            longitudes = longitudes.copyOf(size * 2)
        }
        sequences[size] = sequence
        latitudes[size] = latitude
        longitudes[size] = longitude
        size++
    }

    fun clear() {
        size = 0
    }

    /** Emits the points to keep, in sequence order, so no point is further than [tolerance] metres from the line. */
    fun simplified(tolerance: Double, emit: (Int, Int, Int) -> Unit) {
        if (size == 0) return
        // Ordered by sequence, first point kept for a repeated sequence (as the readers do).
        val ordered = (0 until size).sortedBy { sequences[it] }.distinctBy { sequences[it] }
        val count = ordered.size
        val keep = BooleanArray(count)
        keep[0] = true
        keep[count - 1] = true
        val metresPerMicro = 0.111195
        val meanLatitude = ordered.sumOf { latitudes[it].toLong() } / count / 1e6
        val xScale = metresPerMicro * cos(Math.toRadians(meanLatitude))
        fun x(position: Int) = longitudes[ordered[position]] * xScale
        fun y(position: Int) = latitudes[ordered[position]] * metresPerMicro
        val stack = ArrayDeque<Pair<Int, Int>>()
        if (count > 2) stack.addLast(0 to count - 1)
        while (stack.isNotEmpty()) {
            val (first, last) = stack.removeLast()
            val ax = x(first)
            val ay = y(first)
            val dx = x(last) - ax
            val dy = y(last) - ay
            val length = hypot(dx, dy)
            var farthest = -1
            var distance = tolerance
            for (position in first + 1 until last) {
                val px = x(position) - ax
                val py = y(position) - ay
                val gap = if (length == 0.0) hypot(px, py) else kotlin.math.abs(dx * py - dy * px) / length
                if (gap > distance) {
                    distance = gap
                    farthest = position
                }
            }
            if (farthest >= 0) {
                keep[farthest] = true
                stack.addLast(first to farthest)
                stack.addLast(farthest to last)
            }
        }
        for (position in 0 until count) {
            if (keep[position]) {
                val point = ordered[position]
                emit(sequences[point], latitudes[point], longitudes[point])
            }
        }
    }
}
