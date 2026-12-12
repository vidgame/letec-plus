package be.letecplus.tec

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.net.Network
import android.util.Log
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.zip.ZipFile
import kotlin.math.roundToInt
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

private const val TRIP_CACHE_VERSION = 2
private const val JOURNEY_CACHE_VERSION = 4
private const val TRIP_TIME_BOUNDS_VERSION = 5
private const val TRIP_DIRECTION_VERSION = 6
// Trip patterns, numbered services, routes and shapes, simplified shapes.
private const val COMPACT_VERSION = 7
// TEC trip numbers ("voyage 22" in service alerts).
private const val SHORT_NAME_VERSION = 8
private const val SCHEDULE_CACHE_VERSION = SHORT_NAME_VERSION
private const val SHAPE_TOLERANCE_METRES = 1.0
private const val NO_PICKUP = 1
private const val NO_DROP_OFF = 2

internal data class TecSearchLine(val routeId: String, val label: String, val mode: TecMode, val directions: List<String>)
internal data class TecSearchCatalog(val lines: List<TecSearchLine>, val stops: List<TecStop>)
internal data class TecStopPassage(val direction: String, val time: Instant)
internal data class TecLineCourse(
    val key: TecTripKey,
    val routeId: String,
    val line: String,
    val mode: TecMode,
    val origin: String,
    val destination: String,
    val departure: Instant,
    val arrival: Instant,
    val directionId: Int? = null,
    /** TEC trip number of the day ("voyage" in service alerts), when published. */
    val shortName: String? = null,
)

internal data class TecLineDay(val firstDay: LocalDate, val lastDay: LocalDate, val courses: List<TecLineCourse>)

internal data class TecLineTrace(val points: List<TecPoint>, val mode: TecMode, val approximate: Boolean)
internal data class TecLineMap(val stops: List<TecStop>, val metroStopIds: Set<String>, val traces: List<TecLineTrace>)
internal enum class SchedulePreparation { IDLE, WAITING_FOR_WIFI, DOWNLOADING, IMPORTING }

// Catalogue checks are cheap; publication time drifts by hours, so look again several times a day.
private const val BLOCK_CHECK_SECONDS = 6 * 3_600L
private const val LATEST_PUBLISHED = "latest_published"
private const val LATEST_CHECKED = "latest_checked"
private const val VERIFY_BLOCKS = "blocks_verify"
/** Part of the progress bar given to downloading the whole-catalogue pack; the rest covers checking its blocks. */
private const val PACK_DOWNLOAD_SHARE = 0.3f
private const val STALE_PROMPT_AT = "stale_prompt_at"
internal const val SCHEDULE_STALE_DAYS = 7L
/** Margin for clocks and time zones: a publication dated further ahead than this is refused. */
internal const val SCHEDULE_FUTURE_DAYS = 2L

internal fun isTrustedPublication(published: LocalDate, today: LocalDate) =
    !published.isAfter(today.plusDays(SCHEDULE_FUTURE_DAYS))

/** The installed publication date, unless it lies in the future: such a date must not block later updates. */
internal fun TecScheduleInfo.trustedPublished(today: LocalDate) = published.takeIf { isTrustedPublication(it, today) }

internal fun isScheduleStale(installed: LocalDate, latest: LocalDate?, today: LocalDate) =
    !isTrustedPublication(installed, today) ||
        !installed.isAfter(today.minusDays(SCHEDULE_STALE_DAYS)) && (latest == null || latest.isAfter(installed))

/**
 * SQL pieces and stop decoding for the database at hand: the app keeps reading an older database until the new
 * one is installed. Columns `route`, `service` and `shape` of trips hold numbers from [COMPACT_VERSION] on and
 * texts before; comparisons work the same way in SQL.
 */
private class TripTables(db: SQLiteDatabase) {
    val compact = db.version >= COMPACT_VERSION
    val width = if (db.version >= JOURNEY_CACHE_VERSION) 5 else 4
    /** Routes column matched by `t.route`. */
    val route = if (compact) "r.number" else "r.id"
    /** Join clause giving `s.data` (and `s.part`) for trip `t`. */
    val stops = if (compact) "patterns s ON s.id = t.pattern" else "trip_stops s ON s.trip = t.number"
    /** Expression giving the start time `stops` are relative to. */
    val start = if (compact) "t.start" else "0"
    private val row = IntArray(5)

    /** Decodes stop rows (sequence, stop, arrival, departure[, access]) with absolute times, -1 when missing. */
    fun read(blob: ByteArray, start: Int, action: (IntArray) -> Unit) {
        if (!compact) return readGtfsChunk(blob, width, action)
        readGtfsChunk(blob, 5) { fields ->
            row[0] = fields[0]
            row[1] = fields[1]
            row[2] = if (fields[2] == NO_TIME) -1 else fields[2] + start
            row[3] = if (fields[3] == NO_TIME) -1 else fields[3] + start
            row[4] = fields[4]
            action(row)
        }
    }
}

/** Space taken by the offline schedule: its database, and the blocks kept so later updates only fetch patches. */
internal class ScheduleStorage(val database: Long, val updates: Long) {
    val total get() = database + updates

    companion object {
        fun measure(context: Context): ScheduleStorage {
            val directory = File(context.noBackupFilesDir, "tec")
            fun size(file: File): Long = if (file.isDirectory) file.listFiles()?.sumOf(::size) ?: 0L else file.length()
            // The database with its journal; everything else there is the block cache and update leftovers.
            val database = directory.listFiles()?.filter { it.name.startsWith("schedule-v1.db") }?.sumOf(::size) ?: 0L
            return ScheduleStorage(database, size(directory) - database)
        }
    }
}

internal class TecSchedule(context: Context) {
    private val preferences = context.getSharedPreferences("tec_schedule", Context.MODE_PRIVATE)
    private val directory = File(context.noBackupFilesDir, "tec")
    private val database = File(directory, "schedule-v1.db")
    private val updates = TecScheduleUpdates(directory)
    private val preparationState = MutableStateFlow(SchedulePreparation.IDLE)
    val preparation = preparationState.asStateFlow()
    private val progressState = MutableStateFlow<Float?>(null)
    /** Share of the current download or import done (0..1), or null when unknown. */
    val progress = progressState.asStateFlow()

    /** Maps [total] bytes of work onto [from]..[to] of the progress bar; emits at most every 0.5 %. */
    private fun progressStage(total: Long, from: Float = 0f, to: Float = 1f): (Long) -> Unit {
        var done = 0L
        var shown = -1
        progressState.value = from
        return { bytes ->
            done += bytes
            val step = (200 * (from + (to - from) * (done.toFloat() / total.coerceAtLeast(1)).coerceIn(0f, 1f))).toInt()
            if (step != shown) {
                shown = step
                progressState.value = step / 200f
            }
        }
    }

    /**
     * True when the installed schedule is at least [SCHEDULE_STALE_DAYS] old and a newer catalogue exists (or is
     * unknown), so the user should be asked to update. Asked at most once a day.
     */
    fun shouldPromptStale(current: TecScheduleInfo?, today: LocalDate = LocalDate.now(tecZone), now: Instant = Instant.now()): Boolean {
        if (current == null) return false
        return isScheduleStale(current.published, latestPublished(now), today) &&
            now.epochSecond - preferences.getLong(STALE_PROMPT_AT, 0) !in 0 until 86_400L
    }

    /** Publication date of the newest catalogue seen online in the last two days, if any. */
    fun latestPublished(now: Instant = Instant.now()): LocalDate? {
        if (now.epochSecond - preferences.getLong(LATEST_CHECKED, 0) !in 0 until 2 * 86_400L) return null
        return preferences.getLong(LATEST_PUBLISHED, Long.MIN_VALUE)
            .takeIf { it != Long.MIN_VALUE }?.let(LocalDate::ofEpochDay)
    }

    fun staleAsked(now: Instant = Instant.now()) {
        preferences.edit().putLong(STALE_PROMPT_AT, now.epochSecond).apply()
    }

    fun hasJourneyCache(): Boolean = read { it.version >= JOURNEY_CACHE_VERSION } == true

    fun info(): TecScheduleInfo? = read { db ->
        val routes = mutableMapOf<String, TecRoute>()
        db.rawQuery("SELECT id, label, bus FROM routes", null).use { cursor ->
            while (cursor.moveToNext()) routes[cursor.getString(0)] =
                TecRoute(cursor.getString(1), TecMode.fromCache(cursor.getLong(2)))
        }
        db.rawQuery("SELECT published, first_day, last_day FROM feed", null).use { cursor ->
            if (cursor.moveToFirst()) TecScheduleInfo(
                LocalDate.ofEpochDay(cursor.getLong(0)),
                LocalDate.ofEpochDay(cursor.getLong(1)),
                LocalDate.ofEpochDay(cursor.getLong(2)),
                routes,
            ) else null
        }
    }

    fun searchCatalog(): TecSearchCatalog? = read { db ->
        val tables = TripTables(db)
        val directions = mutableMapOf<Triple<String, String, TecMode>, MutableList<String>>()
        db.rawQuery(
            """SELECT r.id, r.label, r.bus, t.headsign, COUNT(*) AS frequency
                FROM trips t JOIN routes r ON ${tables.route} = t.route
                WHERE r.bus <> 0 AND r.label <> ''
                GROUP BY r.id, r.label, r.bus, t.headsign ORDER BY frequency DESC, t.headsign""",
            null,
        ).use { cursor ->
            while (cursor.moveToNext()) {
                val line = Triple(cursor.getString(0), cursor.getString(1), TecMode.fromCache(cursor.getLong(2)))
                directions.getOrPut(line, ::mutableListOf).add(cursor.getString(3))
            }
        }
        TecSearchCatalog(
            directions.map { (line, names) -> TecSearchLine(line.first, line.second, line.third, names.filter(String::isNotBlank)) },
            readStops(db).values.toList(),
        )
    }

    fun nearbyStops(center: TecPoint): List<NearbyStop>? = read { db ->
        // Leave room for another platform just outside the two-kilometre circle.
        val latSpan = (NEARBY_RADIUS_KM + 0.23) / 111.2
        val lonSpan = latSpan / kotlin.math.cos(Math.toRadians(center.latitude)).coerceAtLeast(0.01)
        val stops = mutableListOf<TecStop>()
        val bounds = arrayOf(center.latitude - latSpan, center.latitude + latSpan,
            center.longitude - lonSpan, center.longitude + lonSpan).map(Double::toString).toTypedArray()
        db.rawQuery("SELECT id, name, lat, lon FROM stops WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?", bounds)
            .use { cursor ->
                while (cursor.moveToNext()) stops += TecStop(cursor.getString(0), cursor.getString(1),
                    TecPoint(cursor.getDouble(2), cursor.getDouble(3)))
            }
        nearestStopAreas(center, stops)
    }

    fun stopBoard(platforms: List<TecStop>, now: Instant, checkCancelled: () -> Unit): StopBoard? = read { db ->
        if (db.version < TRIP_CACHE_VERSION || platforms.isEmpty()) return@read null
        val today = now.atZone(tecZone).toLocalDate()
        val covered = db.rawQuery("SELECT first_day, last_day FROM feed", null).use {
            it.moveToFirst() && today.toEpochDay() in it.getLong(0)..it.getLong(1)
        }
        if (!covered) return@read StopBoard(false, emptyList())
        val numbers = mutableSetOf<Int>()
        for (batch in platforms.map(TecStop::id).distinct().chunked(300)) {
            val ids = batch.joinToString(",") { "?" }
            db.rawQuery("SELECT number FROM stops WHERE id IN ($ids)", batch.toTypedArray()).use {
                while (it.moveToNext()) numbers += it.getInt(0)
            }
        }
        if (numbers.isEmpty()) return@read null
        val end = now.plusSeconds(3 * 3600)
        val departures = mutableSetOf<StopDeparture>()
        val tables = TripTables(db)
        val width = tables.width
        val hasBounds = db.version >= TRIP_TIME_BOUNDS_VERSION
        val join = if (hasBounds) "JOIN trip_time_bounds b ON b.trip = t.number" else ""
        val timeFilter = if (hasBounds) "AND b.first_departure <= ? AND b.last_arrival >= ?" else ""
        var day = today.minusDays(1)
        while (day <= end.atZone(tecZone).toLocalDate()) {
            checkCancelled()
            val midnight = gtfsInstant(day, 0)
            val first = now.epochSecond - midnight.epochSecond
            val last = end.epochSecond - midnight.epochSecond
            val args = mutableListOf(day.toEpochDay().toString())
            if (hasBounds) args.addAll(listOf(last.toString(), first.toString()))
            db.rawQuery(
                """SELECT t.number, t.id, r.id, r.label, r.bus, t.headsign, s.data, ${tables.start}
                   FROM trips t $join JOIN routes r ON ${tables.route} = t.route CROSS JOIN ${tables.stops}
                   WHERE r.bus <> 0 AND EXISTS (SELECT 1 FROM service_days d WHERE d.day = ? AND d.service = t.service)
                   $timeFilter ORDER BY t.number, s.part""", args.toTypedArray(),
            ).use { cursor ->
                var tripNumber = -1L
                var lastSequence = -1
                val matches = mutableListOf<Pair<Int, StopDeparture>>()
                fun finishTrip() {
                    for ((sequence, entry) in matches) if (sequence < lastSequence) departures += entry
                    matches.clear()
                    lastSequence = -1
                }
                while (cursor.moveToNext()) {
                    checkCancelled()
                    val number = cursor.getLong(0)
                    if (number != tripNumber) {
                        finishTrip()
                        tripNumber = number
                    }
                    tables.read(cursor.getBlob(6), cursor.getInt(7)) { row ->
                        lastSequence = maxOf(lastSequence, row[0])
                        val seconds = row[3].toLong()
                        if (seconds >= 0 && seconds in first..last && row[1] in numbers &&
                            (width == 4 || row[4] and NO_PICKUP == 0)
                        ) {
                            matches += row[0] to StopDeparture(TecTripKey(cursor.getString(1), day),
                                cursor.getString(2), cursor.getString(3), TecMode.fromCache(cursor.getLong(4)),
                                cursor.getString(5), midnight.plusSeconds(seconds))
                        }
                    }
                }
                finishTrip()
            }
            day = day.plusDays(1)
        }
        StopBoard(true, departures.sortedWith(compareBy<StopDeparture> { it.time }.thenBy { it.line }
            .thenBy { it.direction }.thenBy { it.key.id }).take(12))
    }

    fun lineMap(line: String, checkCancelled: () -> Unit): TecLineMap? = read { db ->
        if (db.version < TRIP_CACHE_VERSION) return@read null
        val tables = TripTables(db)
        val numbers = mutableSetOf<Int>()
        val metroNumbers = mutableSetOf<Int>()
        val shapes = mutableMapOf<String, List<TecPoint>>()
        val seenShapes = mutableSetOf<Pair<TecMode, String>>()
        val traces = mutableSetOf<TecLineTrace>()
        val patterns = mutableSetOf<Triple<TecMode, String, List<Int>>>()
        val pattern = mutableListOf<Pair<Int, Int>>()
        var trip = -1L
        var mode = TecMode.OTHER
        var shapeId = ""
        fun finishPattern() {
            if (pattern.isNotEmpty()) {
                val ordered = pattern.sortedBy { it.first }.distinctBy { it.first }.map { it.second }
                patterns += Triple(mode, shapeId, ordered)
                pattern.clear()
            }
        }
        db.rawQuery(
            """SELECT t.number, s.data, r.bus, t.shape, ${tables.start}
                FROM routes r JOIN trips t ON t.route = ${tables.route} JOIN ${tables.stops}
                WHERE r.id = ? AND r.bus <> 0 ORDER BY t.number, s.part""",
            arrayOf(line),
        ).use { cursor ->
            while (cursor.moveToNext()) {
                checkCancelled()
                val number = cursor.getLong(0)
                if (number != trip) {
                    finishPattern()
                    trip = number
                    mode = TecMode.fromCache(cursor.getLong(2))
                    val id = cursor.getString(3)
                    shapeId = id
                    val shape = shapes.getOrPut(id) {
                        readShape(db, id).filterAdjacentDuplicates().takeIf { it.size >= 2 }.orEmpty()
                    }
                    if (shape.isNotEmpty() && seenShapes.add(mode to id)) {
                        traces += TecLineTrace(shape, mode, approximate = false)
                    }
                }
                tables.read(cursor.getBlob(1), cursor.getInt(4)) {
                    numbers += it[1]
                    if (mode == TecMode.METRO) metroNumbers += it[1]
                    pattern += it[0] to it[1]
                }
            }
        }
        finishPattern()
        val stops = readStops(db, numbers)
        for ((patternMode, id, stopNumbers) in patterns) {
            checkCancelled()
            val points = stopNumbers.mapNotNull { stops[it]?.point }.filterAdjacentDuplicates()
            val shape = shapes[id].orEmpty()
            if (shape.isEmpty()) {
                if (points.size >= 2) traces += TecLineTrace(points, patternMode, approximate = true)
            } else {
                val covered = points.map { stop -> shape.coversStop(stop) }
                for (index in 0 until points.lastIndex) {
                    if (!covered[index] || !covered[index + 1]) {
                        traces += TecLineTrace(points.subList(index, index + 2), patternMode, approximate = true)
                    }
                }
            }
        }
        TecLineMap(stops.values.toList(), metroNumbers.mapNotNull { stops[it]?.id }.toSet(), traces.toList())
    }

    fun stopPassages(
        line: String, stopId: String, now: Instant, checkCancelled: () -> Unit,
    ): List<TecStopPassage> = read { db ->
        if (db.version < TRIP_CACHE_VERSION) return@read emptyList()
        val stop = db.rawQuery("SELECT number FROM stops WHERE id = ?", arrayOf(stopId)).use { cursor ->
            if (!cursor.moveToFirst()) return@read emptyList()
            cursor.getInt(0)
        }
        val tables = TripTables(db)
        val passages = mutableSetOf<TecStopPassage>()
        val today = now.atZone(tecZone).toLocalDate()
        var day = today.minusDays(1)
        while (day <= today.plusDays(7)) {
            val midnight = gtfsInstant(day, 0)
            db.rawQuery(
                """SELECT t.headsign, s.data, ${tables.start}
                    FROM routes r JOIN trips t ON t.route = ${tables.route} JOIN ${tables.stops}
                    WHERE r.id = ? AND r.bus <> 0 AND
                        EXISTS (SELECT 1 FROM service_days d WHERE d.day = ? AND d.service = t.service)""",
                arrayOf(line, day.toEpochDay().toString()),
            ).use { cursor ->
                while (cursor.moveToNext()) {
                    checkCancelled()
                    val direction = cursor.getString(0)
                    tables.read(cursor.getBlob(1), cursor.getInt(2)) { fields ->
                        val seconds = fields[3].takeIf { it >= 0 } ?: fields[2]
                        if (fields[1] == stop && seconds >= 0) {
                            val time = midnight.plusSeconds(seconds.toLong())
                            if (time >= now) passages += TecStopPassage(direction, time)
                        }
                    }
                }
            }
            // Hours after 24:00 are part of the previous service day.
            val eighth = passages.map { it.time }.sorted().getOrNull(7)
            day = day.plusDays(1)
            if (eighth != null && eighth < gtfsInstant(day, 0)) break
        }
        passages.sortedBy(TecStopPassage::time).take(8)
    }.orEmpty()

    fun scheduledVehicles(
        center: TecPoint, start: Instant, end: Instant, checkCancelled: () -> Unit,
    ): List<TecScheduledVehicle> = read { db ->
        if (db.version < TRIP_CACHE_VERSION) return@read emptyList()
        val stops = readStops(db)
        val nearby = stops.filterValues { center.distanceKm(it.point) <= TEC_LIVE_RADIUS_KM * 2 }.keys
        if (nearby.isEmpty()) return@read emptyList()
        val tables = TripTables(db)
        val shapes = mutableMapOf<String, List<TecPoint>>()
        buildList {
            var day = start.atZone(tecZone).toLocalDate().minusDays(1)
            val lastDay = end.atZone(tecZone).toLocalDate()
            while (day <= lastDay) {
                val midnight = gtfsInstant(day, 0).epochSecond
                val hasTimeBounds = db.version >= TRIP_TIME_BOUNDS_VERSION
                val trips = if (hasTimeBounds) {
                    "trip_time_bounds b CROSS JOIN trips t ON t.number = b.trip"
                } else "trips t"
                val timeFilter = if (hasTimeBounds) "AND b.first_departure < ? AND b.last_arrival > ?" else ""
                val args = mutableListOf(TecMode.BUS.cacheCode.toString(), TecMode.METRO.cacheCode.toString(),
                    day.toEpochDay().toString())
                if (hasTimeBounds) {
                    args += (end.epochSecond - midnight).toString()
                    args += (start.epochSecond - midnight).toString()
                }
                // Read the stop blobs after checking a course's service day and time range.
                val stopJoin = if (hasTimeBounds) "CROSS JOIN" else "JOIN"
                val rows = mutableListOf<CourseStop>()
                var id = ""
                var route = ""
                var shape = ""
                fun finishTrip() {
                    if (rows.size < 2 || rows.none { it.number in nearby } ||
                        rows.none { row ->
                            val departure = row.departure.takeIf { it >= 0 } ?: row.arrival
                            departure >= 0 && midnight + departure < end.epochSecond
                        } ||
                        rows.none { row ->
                            val arrival = row.arrival.takeIf { it >= 0 } ?: row.departure
                            arrival >= 0 && midnight + arrival > start.epochSecond
                        }
                    ) return
                    val timed = rows.sortedBy { it.sequence }.distinctBy { it.sequence }.mapNotNull { row ->
                        val point = stops[row.number]?.point ?: return@mapNotNull null
                        val arrival = row.arrival.takeIf { it >= 0 } ?: row.departure
                        val departure = row.departure.takeIf { it >= 0 } ?: row.arrival
                        if (arrival < 0 || departure < arrival) return@mapNotNull null
                        TecTimedStop(point, midnight + arrival, midnight + departure)
                    }
                    val legs = scheduledLegs(timed, start.epochSecond, end.epochSecond) {
                        shapes.getOrPut(shape) { readShape(db, shape) }
                    }
                    if (legs.isNotEmpty()) add(TecScheduledVehicle(TecTripKey(id, day), route, legs))
                }
                db.rawQuery(
                    """SELECT t.id, r.id, t.shape, s.data, ${tables.start}
                        FROM $trips JOIN routes r ON ${tables.route} = t.route $stopJoin ${tables.stops}
                        WHERE r.bus IN (?, ?) AND EXISTS (SELECT 1 FROM service_days d WHERE d.day = ? AND d.service = t.service)
                        $timeFilter
                        ORDER BY t.number, s.part""",
                    args.toTypedArray(),
                ).use { cursor ->
                    while (cursor.moveToNext()) {
                        checkCancelled()
                        val next = cursor.getString(0)
                        if (next != id) {
                            finishTrip()
                            rows.clear()
                            id = next
                            route = cursor.getString(1)
                            shape = cursor.getString(2)
                        }
                        tables.read(cursor.getBlob(3), cursor.getInt(4)) { rows += CourseStop(it[0], it[1], it[2], it[3]) }
                    }
                    finishTrip()
                }
                day = day.plusDays(1)
            }
        }
    }.orEmpty()

    fun journeys(
        from: JourneyPlace,
        to: JourneyPlace,
        departure: Instant,
        realtime: TecTripUpdates?,
        positions: TecSnapshot?,
        checkCancelled: () -> Unit,
    ): List<TecJourney>? = read { db ->
        if (db.version < JOURNEY_CACHE_VERSION) return@read null
        val day = departure.atZone(tecZone).toLocalDate()
        val covered = db.rawQuery("SELECT first_day, last_day FROM feed", null).use { cursor ->
            cursor.moveToFirst() && day.toEpochDay() in cursor.getLong(0)..cursor.getLong(1)
        }
        if (!covered) return@read null
        val stops = readStops(db)
        val end = departure.plusSeconds(JOURNEY_HOURS * 3600)
        val lastDay = end.atZone(tecZone).toLocalDate()
        val now = Instant.now()
        val live = realtime?.takeIf { tecFresh(it.published, now) }?.trips.orEmpty()
        val vehicles = positions?.freshVehiclesByTrip(now).orEmpty()
        val shapes = mutableMapOf<String, List<TecPoint>>()
        val trips = mutableListOf<JourneyTrip>()
        var serviceDay = day.minusDays(1)
        while (serviceDay <= lastDay) {
            readJourneyTrips(db, serviceDay, stops, departure, end, live, vehicles, shapes, now, trips, checkCancelled)
            serviceDay = serviceDay.plusDays(1)
        }
        planJourneys(from, to, departure, JourneyStops(stops.values), trips, checkCancelled,
            walking = directWalkingJourney(from, to, departure))
    }

    private fun readStops(db: SQLiteDatabase, numbers: Collection<Int>? = null): Map<Int, TecStop> = buildMap {
        val batches = numbers?.chunked(300) ?: listOf(null)
        for (batch in batches) {
            val where = batch?.joinToString(",", " WHERE number IN (", ")") { "?" }.orEmpty()
            db.rawQuery("SELECT number, id, name, lat, lon FROM stops$where", batch?.map(Int::toString)?.toTypedArray())
                .use { cursor ->
                    while (cursor.moveToNext()) put(
                        cursor.getInt(0), TecStop(cursor.getString(1), cursor.getString(2),
                            TecPoint(cursor.getDouble(3), cursor.getDouble(4))),
                    )
                }
        }
    }

    private fun readJourneyTrips(
        db: SQLiteDatabase, day: LocalDate, stops: Map<Int, TecStop>, start: Instant, end: Instant,
        live: Map<TecTripKey, TecTripUpdate>, vehicles: Map<TecTripKey, TecVehicle>,
        shapes: MutableMap<String, List<TecPoint>>, now: Instant, trips: MutableList<JourneyTrip>, checkCancelled: () -> Unit,
    ) {
        val midnight = gtfsInstant(day, 0).epochSecond
        val liveTripIds = buildSet {
            for ((key, update) in live) {
                if (key.day == day && !update.cancelled && tecFresh(update.observed, now)) add(key.id)
            }
            for (key in vehicles.keys) {
                if (key.day == day) add(key.id)
            }
        }
        // Live predictions can bring a trip into the search window outside its scheduled bounds.
        val filterByTime = db.version >= TRIP_TIME_BOUNDS_VERSION && liveTripIds.size <= 900
        val args = mutableListOf(day.toEpochDay().toString())
        val timeFilter = if (filterByTime) {
            args += (end.epochSecond - midnight).toString()
            args += (start.epochSecond - midnight).toString()
            val liveFilter = if (liveTripIds.isEmpty()) "" else {
                args.addAll(liveTripIds)
                liveTripIds.joinToString(",", " OR t.id IN (", ")") { "?" }
            }
            "AND ((b.first_departure <= ? AND b.last_arrival >= ?)$liveFilter)"
        } else ""
        val boundsJoin = if (filterByTime) "LEFT JOIN trip_time_bounds b ON b.trip = t.number" else ""
        val tables = TripTables(db)
        val rows = mutableListOf<CourseStop>()
        var id = ""
        var line = ""
        var routeId = ""
        var headsign = ""
        var mode = TecMode.OTHER
        var shape = ""
        fun finishTrip() {
            val key = TecTripKey(id, day)
            val update = live[key]?.takeIf { tecFresh(it.observed, now) }
            val vehicle = vehicles[key]
            if (update?.cancelled == true || rows.size < 2) return
            if (update == null && vehicle == null && rows.none {
                    it.departure >= 0 && midnight + it.departure in start.epochSecond..end.epochSecond
                }
            ) return
            val ordered = rows.sortedBy { it.sequence }.distinctBy { it.sequence }.mapNotNull { row ->
                stops[row.number]?.let { row to it }
            }
            val planned = if (update == null && vehicle == null) emptyList() else ordered.map { (row, stop) ->
                val arrival = row.arrival.takeIf { it >= 0 }?.let { Instant.ofEpochSecond(midnight + it) }
                val departure = row.departure.takeIf { it >= 0 }?.let { Instant.ofEpochSecond(midnight + it) }
                TecTripStop(row.sequence, stop.id, stop.name, departure ?: arrival, departure != null, arrival, stop.point)
            }
            val officialArrivals = tripTimes(planned, update)
            val arrivals = if (vehicle?.stopSequence != null && planned.any { it.sequence == vehicle.stopSequence }) {
                officialArrivals.withGpsEstimates(shapes.getOrPut(shape) { readShape(db, shape) }, vehicle, now)
            } else officialArrivals
            val departures = tripTimes(planned, update, preferDeparture = true)
            val currentSequence = vehicle?.stopSequence?.takeIf { sequence -> ordered.any { it.first.sequence == sequence } }
            val calls = ordered.mapIndexed { index, (row, stop) ->
                val arrival = arrivals.getOrNull(index)
                val departure = departures.getOrNull(index)
                val gpsDeparture = arrival?.gpsDepartureEstimate().takeIf { departure?.predicted == null }
                JourneyCall(
                    stop,
                    arrival?.predicted?.epochSecond ?: row.arrival.takeIf { it >= 0 }?.let { midnight + it },
                    departure?.predicted?.epochSecond ?: gpsDeparture ?: row.departure.takeIf { it >= 0 }?.let { midnight + it },
                    row.access and NO_PICKUP == 0 && departure?.skipped != true && row.departure >= 0 &&
                        (currentSequence == null || row.sequence >= currentSequence),
                    row.access and NO_DROP_OFF == 0 && arrival?.skipped != true && row.arrival >= 0,
                    arrival?.predicted != null && !arrival.estimatedFromGps,
                    departure?.predicted != null,
                    gpsArrival = arrival?.estimatedFromGps == true,
                    gpsDeparture = gpsDeparture != null,
                    sequence = row.sequence,
                    scheduledArrival = row.arrival.takeIf { it >= 0 }?.let { midnight + it },
                    scheduledDeparture = row.departure.takeIf { it >= 0 }?.let { midnight + it },
                )
            }
            if (calls.any { it.board && it.departure != null && it.departure in start.epochSecond..end.epochSecond }) {
                trips += JourneyTrip(line, mode, headsign, calls, key, routeId)
            }
        }
        db.rawQuery(
            """SELECT t.id, r.label, t.headsign, r.bus, s.data, t.shape, r.id, ${tables.start}
                FROM trips t $boundsJoin JOIN routes r ON ${tables.route} = t.route
                CROSS JOIN ${tables.stops}
                WHERE EXISTS (SELECT 1 FROM service_days d WHERE d.day = ? AND d.service = t.service)
                $timeFilter
                ORDER BY t.number, s.part""",
            args.toTypedArray(),
        ).use { cursor ->
            while (cursor.moveToNext()) {
                checkCancelled()
                val next = cursor.getString(0)
                if (next != id) {
                    finishTrip()
                    rows.clear()
                    id = next
                    line = cursor.getString(1)
                    headsign = cursor.getString(2)
                    mode = TecMode.fromCache(cursor.getLong(3))
                    shape = cursor.getString(5)
                    routeId = cursor.getString(6)
                }
                tables.read(cursor.getBlob(4), cursor.getInt(7)) { rows += CourseStop(it[0], it[1], it[2], it[3], it[4]) }
            }
            finishTrip()
        }
    }

    @Synchronized
    fun refreshIfDue(
        downloadNetwork: () -> Network?,
        validatedNetwork: () -> Network?,
        force: Boolean = false,
    ): TecScheduleInfo? {
        val cached = info()
        val hasCurrentCache = read { it.version >= SCHEDULE_CACHE_VERSION } == true
        val now = Instant.now()
        val base = tecScheduleUpdateUrl
        if (!force && hasCurrentCache && cached != null &&
            now.epochSecond - preferences.getLong("blocks_checked", 0) in 0 until BLOCK_CHECK_SECONDS
        ) {
            preparationState.value = SchedulePreparation.IDLE
            return cached
        }
        // A forced update was confirmed by the user, so any working connection may download it in full.
        val unmetered = if (force) validatedNetwork else downloadNetwork
        val mobileLimit = { if (force) Long.MAX_VALUE else ScheduleMobileData.limitBytes(preferences) }
        val wifi = unmetered()
        val deltaNetwork = wifi ?: validatedNetwork().takeIf { mobileLimit() > 0 }
        val blockResult = if (deltaNetwork != null && (force || now.epochSecond >= preferences.getLong("blocks_retry", 0))) {
            tryBlockUpdate(base, deltaNetwork, cached, hasCurrentCache, unmetered, mobileLimit)
        } else null
        if (blockResult == BlockResult.CURRENT) return info()
        if (blockResult == BlockResult.WAIT_FOR_WIFI) {
            preparationState.value = SchedulePreparation.WAITING_FOR_WIFI
            return cached
        }

        val legacyBootstrap = blockResult == BlockResult.LEGACY_BOOTSTRAP
        val refreshed = refreshArchive(now, cached, hasCurrentCache, unmetered, legacyBootstrap, force)
        if (legacyBootstrap && deltaNetwork != null && unmetered() == deltaNetwork &&
            Instant.now().epochSecond < preferences.getLong("retry_after_failure", 0)
        ) {
            if (tryBlockUpdate(base, deltaNetwork, cached, hasCurrentCache, unmetered, mobileLimit,
                    allowLegacyBootstrap = true) == BlockResult.CURRENT
            ) return info()
        }
        return refreshed
    }

    private fun refreshArchive(
        now: Instant,
        cached: TecScheduleInfo?,
        hasCurrentCache: Boolean,
        downloadNetwork: () -> Network?,
        legacyBootstrap: Boolean,
        force: Boolean = false,
    ): TecScheduleInfo? {
        val today = now.atZone(tecZone).toLocalDate()
        val nearExpiry = cached != null && (today < cached.validFrom || today.plusDays(7) >= cached.validUntil)
        val checkInterval = if (nearExpiry || legacyBootstrap) 86_400L else 14 * 86_400L
        if (!force && (now.epochSecond < preferences.getLong("retry_after_failure", 0) ||
                (hasCurrentCache && cached != null && now.epochSecond - preferences.getLong("checked", 0) < checkInterval))
        ) {
            preparationState.value = SchedulePreparation.IDLE
            return cached
        }

        val zip = File(directory, "download.zip")
        val resumable = zip.isFile && now.toEpochMilli() - zip.lastModified() in 0..86_400_000 &&
            try {
                ZipFile(zip).use { it.getEntry("stop_times.txt") != null }
            } catch (_: IOException) {
                false
            }
        val network = if (resumable) null else downloadNetwork()
        if (!resumable && network == null) {
            preparationState.value = SchedulePreparation.WAITING_FOR_WIFI
            return cached
        }
        directory.mkdirs()
        val staging = File(directory, "schedule-staging.db")
        var nextPreparation = SchedulePreparation.IDLE
        return try {
            var modified: String? = null
            var etag: String? = null
            if (!resumable) {
                zip.delete()
                preparationState.value = SchedulePreparation.DOWNLOADING
                tecGet(
                    TEC_STATIC_URL, "application/zip",
                    etag = preferences.getString("etag", null).takeIf { hasCurrentCache && cached != null },
                    lastModified = preferences.getString("modified", null).takeIf { hasCurrentCache && cached != null },
                    network = checkNotNull(network),
                ) { response, unchanged ->
                    if (!unchanged) {
                        val length = response.getHeaderFieldLong("Content-Length", -1)
                        val counted = if (length > 0) progressStage(length) else { _: Long -> }
                        CountingInputStream(response.inputStream, counted).use { source ->
                            zip.outputStream().use { target -> source.copyLimitedTo(target, 256L * 1024 * 1024) }
                        }
                        modified = response.getHeaderField("Last-Modified")
                        etag = response.getHeaderField("ETag")
                    }
                }
            }
            val edit = preferences.edit().remove("retry_after_failure")
            if (zip.isFile) {
                SQLiteDatabase.deleteDatabase(staging)
                val downloaded = Instant.ofEpochMilli(zip.lastModified())
                val sourceDate = httpDate(modified)?.atZone(tecZone)?.toLocalDate()?.takeIf { isTrustedPublication(it, today) }
                val installed = cached?.trustedPublished(today)
                if (sourceDate == null || installed == null || sourceDate >= installed) {
                    preparationState.value = SchedulePreparation.IMPORTING
                    val tables = ZipFile(zip).use { archive -> archive.entries().asSequence().sumOf { it.size.coerceAtLeast(0) } }
                    importSchedule(zip, staging, sourceDate ?: downloaded.atZone(tecZone).toLocalDate(), progressStage(tables))
                    Files.move(staging.toPath(), database.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
                    edit.putString("etag", etag).putString("modified", modified).remove("blocks_version")
                }
            }
            val checkedAt = Instant.now().epochSecond
            edit.putLong("checked", checkedAt)
            if (legacyBootstrap) edit.putLong("blocks_checked", checkedAt)
            edit.apply()
            info()
        } catch (error: Exception) {
            if (error.isInterruption()) throw error
            if (network != null) {
                val currentNetwork = downloadNetwork()
                if (currentNetwork == null) nextPreparation = SchedulePreparation.WAITING_FOR_WIFI
                if (currentNetwork != network) return cached
            }
            val retryAt = maxOf(Instant.now().plusSeconds(3600), (error as? TecHttpException)?.retryAt ?: Instant.EPOCH)
            preferences.edit().putLong("retry_after_failure", retryAt.epochSecond).apply()
            Log.w("TecSchedule", "Actualisation GTFS indisponible", error)
            cached
        } finally {
            zip.delete()
            SQLiteDatabase.deleteDatabase(staging)
            preparationState.value = nextPreparation
            progressState.value = null
        }
    }

    private enum class BlockResult { CURRENT, WAIT_FOR_WIFI, FALLBACK, LEGACY_BOOTSTRAP }

    private fun tryBlockUpdate(
        base: String,
        network: Network,
        cached: TecScheduleInfo?,
        hasCurrentCache: Boolean,
        downloadNetwork: () -> Network?,
        mobileLimit: () -> Long,
        allowLegacyBootstrap: Boolean = false,
    ): BlockResult {
        val archive = File(directory, "schedule-block-update.zip")
        val snapshotFile = File(directory, "schedule-snapshot.xz")
        val packFile = File(directory, "schedule-pack.xz")
        val staging = File(directory, "schedule-block-staging.db")
        return try {
            val startedOnMobile = downloadNetwork() != network
            if (startedOnMobile && mobileLimit() <= 0) return BlockResult.WAIT_FOR_WIFI
            val manifest = updates.manifest(base, network)
            preferences.edit()
                .putLong(LATEST_PUBLISHED, manifest.published.toEpochDay())
                .putLong(LATEST_CHECKED, Instant.now().epochSecond)
                .apply()
            val today = LocalDate.now(tecZone)
            val installed = cached?.trustedPublished(today)
            if (manifest.published < today.minusDays(7) || (installed != null && manifest.published < installed)) {
                preferences.edit().putLong("blocks_retry", Instant.now().epochSecond + 3_600).apply()
                return BlockResult.FALLBACK
            }
            val alreadyImported = hasCurrentCache && manifest.version == preferences.getString("blocks_version", null)
            if (!alreadyImported) {
                val started = System.nanoTime()
                fun elapsed() = "%.1f s".format(java.util.Locale.ROOT, (System.nanoTime() - started) / 1e9)
                // After a failed import, decode every cached block again so a damaged one is downloaded anew.
                val plan = updates.plan(manifest, verify = preferences.getBoolean(VERIFY_BLOCKS, false))
                val chains = plan.steps.count { it is TecScheduleUpdates.Step.Chain }
                Log.i("TecSchedule", "Plan ${manifest.published}: $chains correctifs, ${plan.steps.size - chains} blocs, " +
                    "${plan.bytes} octets (${elapsed()})")
                var mobileBytes = preferences.getLong("blocks_mobile_bytes", 0).takeIf {
                    preferences.getString("blocks_mobile_version", null) == manifest.version
                } ?: 0L
                if (plan.steps.isNotEmpty()) {
                    var remaining = plan.bytes
                    var catalogueAllowance = manifest.size.toLong()
                    if (downloadNetwork() != network &&
                        !canDownloadScheduleOnMobile(mobileLimit(), mobileBytes + catalogueAllowance + remaining)
                    ) {
                        return BlockResult.WAIT_FOR_WIFI
                    }

                    fun reserveOnMobile(size: Long): Boolean {
                        if (downloadNetwork() == network) return true
                        if (!canDownloadScheduleOnMobile(mobileLimit(), mobileBytes + catalogueAllowance + remaining)) return false
                        // A failed transfer still consumes part of the reserved data allowance.
                        mobileBytes += catalogueAllowance + size
                        catalogueAllowance = 0
                        val reserved = preferences.edit()
                            .putString("blocks_mobile_version", manifest.version)
                            .putLong("blocks_mobile_bytes", mobileBytes)
                            .commit()
                        if (!reserved) throw IOException("Budget réseau GTFS indisponible")
                        return true
                    }

                    directory.mkdirs()
                    preparationState.value = SchedulePreparation.DOWNLOADING
                    // Most of the catalogue missing (first install, long absence): one request for everything.
                    val fullBytes = plan.steps.sumOf { if (it is TecScheduleUpdates.Step.Full) it.bytes else 0L }
                    val pack = manifest.pack?.takeIf { fullBytes * 2 > it.size }
                    var todo = plan
                    if (pack != null) {
                        remaining = pack.size.toLong()
                        if (!reserveOnMobile(pack.size.toLong())) return BlockResult.WAIT_FOR_WIFI
                        // Decoding and checking every block takes longer than fetching the pack on a fast
                        // network: give it most of the bar instead of sitting at 100 % meanwhile.
                        updates.transferred = progressStage(pack.size.toLong(), 0f, PACK_DOWNLOAD_SHARE)
                        try {
                            updates.downloadPack(base, network, pack, packFile)
                            val checkedBytes = plan.blocks.distinctBy { it.raw.hash }.sumOf { it.raw.size.toLong() }
                            updates.installPack(packFile, manifest, plan.blocks,
                                progressStage(checkedBytes, PACK_DOWNLOAD_SHARE, 1f))
                        } finally {
                            packFile.delete()
                        }
                        Log.i("TecSchedule", "Paquet installé (${elapsed()})")
                        todo = updates.plan(manifest)
                        remaining = todo.bytes
                    }
                    updates.transferred = progressStage(todo.bytes)
                    for (step in todo.steps) {
                        if (!reserveOnMobile(step.bytes)) return BlockResult.WAIT_FOR_WIFI
                        remaining -= step.bytes
                        if (!updates.fetch(base, network, step)) {
                            // The patch chain could not be applied: fetch the whole block instead.
                            val full = TecScheduleUpdates.Step.Full(step.block)
                            remaining += full.bytes
                            if (!reserveOnMobile(full.bytes)) return BlockResult.WAIT_FOR_WIFI
                            remaining -= full.bytes
                            updates.fetch(base, network, full)
                        }
                    }
                }
                Log.i("TecSchedule", "Blocs prêts (${elapsed()})")
                preparationState.value = SchedulePreparation.IMPORTING
                directory.mkdirs()
                SQLiteDatabase.deleteDatabase(staging)
                val imported = progressStage(manifest.blocks.sumOf { it.raw.size.toLong() })
                try {
                    importSchedule({ name -> updates.openTable(manifest, name) }, staging, manifest.published, imported)
                } catch (error: Exception) {
                    preferences.edit().putBoolean(VERIFY_BLOCKS, true).apply()
                    throw error
                }
                Log.i("TecSchedule", "Horaires importés (${elapsed()})")
                Files.move(staging.toPath(), database.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
                updates.prune(manifest)
                // Leftovers of an interrupted fallback to the official archive.
                File(directory, "download.zip").delete()
                SQLiteDatabase.deleteDatabase(File(directory, "schedule-staging.db"))
                preferences.edit()
                    .putString("blocks_version", manifest.version)
                    .remove(VERIFY_BLOCKS)
                    .remove("etag")
                    .remove("modified")
                    .remove("blocks_mobile_version")
                    .remove("blocks_mobile_bytes")
                    .apply()
            }
            preferences.edit().putLong("blocks_checked", Instant.now().epochSecond).remove("blocks_retry").apply()
            BlockResult.CURRENT
        } catch (error: Exception) {
            if (error.isInterruption()) throw error
            val retryAt = maxOf(Instant.now().plusSeconds(3_600), (error as? TecHttpException)?.retryAt ?: Instant.EPOCH)
            preferences.edit().putLong("blocks_retry", retryAt.epochSecond).apply()
            Log.w("TecSchedule", "Mise à jour par blocs indisponible", error)
            BlockResult.FALLBACK
        } finally {
            archive.delete()
            snapshotFile.delete()
            packFile.delete()
            SQLiteDatabase.deleteDatabase(staging)
            preparationState.value = SchedulePreparation.IDLE
            progressState.value = null
        }
    }

    fun lineCourses(routeId: String, line: String, day: LocalDate, checkCancelled: () -> Unit): TecLineDay? = read { db ->
        if (db.version < TRIP_CACHE_VERSION) return@read null
        val (firstDay, lastDay) = db.rawQuery("SELECT first_day, last_day FROM feed", null).use { cursor ->
            if (!cursor.moveToFirst()) return@read null
            LocalDate.ofEpochDay(cursor.getLong(0)) to LocalDate.ofEpochDay(cursor.getLong(1)).plusDays(1)
        }
        if (day < firstDay || day > lastDay) return@read TecLineDay(firstDay, lastDay, emptyList())
        val from = day.atStartOfDay(tecZone).toInstant()
        val until = day.plusDays(1).atStartOfDay(tecZone).toInstant()
        val tables = TripTables(db)
        val endpoints = mutableListOf<LineCourseEndpoints>()
        var key: TecTripKey? = null
        var route = ""
        var mode = TecMode.OTHER
        var headsign = ""
        var directionId: Int? = null
        var shortName: String? = null
        var first: CourseStop? = null
        var last: CourseStop? = null

        fun finishCourse() {
            val currentKey = key ?: return
            val start = first ?: return
            val end = last ?: return
            val departure = gtfsInstant(currentKey.day, start.departure.takeIf { it >= 0 } ?: start.arrival)
            val arrival = gtfsInstant(currentKey.day, end.arrival.takeIf { it >= 0 } ?: end.departure)
            if (departure >= from && departure < until && arrival >= departure) {
                endpoints += LineCourseEndpoints(currentKey, route, mode, headsign, directionId,
                    start.number, end.number, departure, arrival, shortName)
            }
        }

        val directionColumn = if (db.version >= TRIP_DIRECTION_VERSION) "t.direction_id" else "NULL"
        val shortNameColumn = if (db.version >= SHORT_NAME_VERSION) "t.short_name" else "NULL"
        db.rawQuery(
            """SELECT d.day, t.id, r.id, r.bus, t.headsign, s.data, $directionColumn, ${tables.start}, $shortNameColumn
                FROM routes r JOIN trips t ON t.route = ${tables.route}
                JOIN service_days d ON d.service = t.service
                JOIN ${tables.stops}
                WHERE r.id = ? AND r.bus <> 0 AND d.day BETWEEN ? AND ?
                ORDER BY d.day, t.number, s.part""",
            arrayOf(routeId, day.minusDays(1).toEpochDay().toString(), day.plusDays(1).toEpochDay().toString()),
        ).use { cursor ->
            while (cursor.moveToNext()) {
                checkCancelled()
                val next = TecTripKey(cursor.getString(1), LocalDate.ofEpochDay(cursor.getLong(0)))
                if (next != key) {
                    finishCourse()
                    key = next
                    route = cursor.getString(2)
                    mode = TecMode.fromCache(cursor.getLong(3))
                    headsign = cursor.getString(4)
                    directionId = if (cursor.isNull(6)) null else cursor.getInt(6)
                    shortName = if (cursor.isNull(8)) null else cursor.getString(8).takeIf(String::isNotBlank)
                    first = null
                    last = null
                }
                tables.read(cursor.getBlob(5), cursor.getInt(7)) { fields ->
                    if (fields[2] >= 0 || fields[3] >= 0) {
                        if (fields[0] < (first?.sequence ?: Int.MAX_VALUE)) {
                            first = CourseStop(fields[0], fields[1], fields[2], fields[3])
                        }
                        if (fields[0] > (last?.sequence ?: Int.MIN_VALUE)) {
                            last = CourseStop(fields[0], fields[1], fields[2], fields[3])
                        }
                    }
                }
            }
        }
        finishCourse()
        val stopNames = readStops(db, endpoints.flatMap { listOf(it.firstStop, it.lastStop) }.toSet())
        val courses = endpoints.sortedBy { it.departure }.map {
            TecLineCourse(it.key, it.route, line, it.mode, stopNames[it.firstStop]?.name.orEmpty(),
                it.headsign.ifBlank { stopNames[it.lastStop]?.name.orEmpty() }, it.departure, it.arrival, it.directionId,
                it.shortName)
        }
        TecLineDay(firstDay, lastDay, courses)
    }

    private data class LineCourseEndpoints(
        val key: TecTripKey, val route: String, val mode: TecMode, val headsign: String, val directionId: Int?,
        val firstStop: Int, val lastStop: Int, val departure: Instant, val arrival: Instant,
        val shortName: String?,
    )

    fun trip(key: TecTripKey): TecTripSchedule? = read { db ->
        if (db.version < TRIP_CACHE_VERSION) return@read null
        val tables = TripTables(db)
        val pattern = if (tables.compact) "t.pattern" else "t.number"
        var start = 0
        var stopsKey = 0L
        val trip = db.rawQuery(
            """SELECT t.number, r.label, t.headsign, t.shape, f.published, r.bus, $pattern, ${tables.start}
                FROM trips t JOIN routes r ON ${tables.route} = t.route CROSS JOIN feed f
                WHERE t.id = ? AND EXISTS (SELECT 1 FROM service_days d WHERE d.day = ? AND d.service = t.service)""",
            arrayOf(key.id, key.day.toEpochDay().toString()),
        ).use { cursor ->
            if (!cursor.moveToFirst()) return@read null
            stopsKey = cursor.getLong(6)
            start = cursor.getInt(7)
            Course(cursor.getLong(0), cursor.getString(1), cursor.getString(2), cursor.getString(3),
                LocalDate.ofEpochDay(cursor.getLong(4)), TecMode.fromCache(cursor.getLong(5)))
        }
        val schedule = mutableListOf<CourseStop>()
        val stopsQuery = if (tables.compact) "SELECT data FROM patterns WHERE id = ? ORDER BY part"
            else "SELECT data FROM trip_stops WHERE trip = ? ORDER BY part"
        db.rawQuery(stopsQuery, arrayOf(stopsKey.toString())).use { cursor ->
            while (cursor.moveToNext()) tables.read(cursor.getBlob(0), start) { fields ->
                schedule += CourseStop(fields[0], fields[1], fields[2], fields[3])
            }
        }
        val stopInfo = readStops(db, schedule.map { it.number }.toSet())
        val ordered = schedule.sortedBy { it.sequence }.distinctBy { it.sequence }
        val stops = ordered.mapIndexedNotNull { index, stop ->
            val (id, name, point) = stopInfo[stop.number] ?: return@mapIndexedNotNull null
            val departure = stop.departure >= 0 && (index < ordered.lastIndex || stop.arrival < 0)
            val seconds = if (departure) stop.departure else stop.arrival
            TecTripStop(
                stop.sequence, id, name, seconds.takeIf { it >= 0 }?.let { gtfsInstant(key.day, it) }, departure,
                stop.arrival.takeIf { it >= 0 }?.let { gtfsInstant(key.day, it) }, point,
            )
        }
        if (stops.isEmpty()) return@read null
        TecTripSchedule(trip.line, trip.destination, trip.published, stops, readShape(db, trip.shape), trip.mode)
    }

    private fun readShape(db: SQLiteDatabase, id: String): List<TecPoint> {
        if (id.isBlank()) return emptyList()
        val geometry = mutableListOf<Pair<Int, TecPoint>>()
        db.rawQuery("SELECT data FROM shapes WHERE id = ?", arrayOf(id)).use { cursor ->
            while (cursor.moveToNext()) readGtfsChunk(cursor.getBlob(0), 3) { fields ->
                geometry += fields[0] to TecPoint(fields[1] / 1e6, fields[2] / 1e6)
            }
        }
        return geometry.sortedBy { it.first }.distinctBy { it.first }.map { it.second }
    }

    private fun <T> read(query: (SQLiteDatabase) -> T): T? {
        if (!database.isFile) return null
        return try {
            SQLiteDatabase.openDatabase(database.path, null, SQLiteDatabase.OPEN_READONLY).use(query)
        } catch (error: Exception) {
            if (error !is android.database.sqlite.SQLiteException && error !is IOException) throw error
            Log.w("TecSchedule", "Cache GTFS illisible", error)
            null
        }
    }

    private data class Course(
        val number: Long, val line: String, val destination: String, val shape: String,
        val published: LocalDate, val mode: TecMode,
    )
    private data class CourseStop(val sequence: Int, val number: Int, val arrival: Int, val departure: Int, val access: Int = 0)
}

private fun importSchedule(archive: File, target: File, published: LocalDate, progress: (Long) -> Unit) =
    ZipFile(archive).use { zip ->
        importSchedule({ name -> zip.getEntry(name)?.let(zip::getInputStream) }, target, published, progress)
    }

/**
 * Builds the schedule database from GTFS tables. [open] returns a table's CSV stream, or null when it is absent.
 * Rows are read as bytes (see [GtfsCsvReader]): stop_times and shapes hold millions of rows.
 *
 * Storage (version [COMPACT_VERSION]): trips sharing the same stops, time offsets and access rules share one
 * pattern, and keep their own start time; services, routes and shapes are referred to by number; shapes are
 * simplified to [SHAPE_TOLERANCE_METRES].
 */
internal fun importSchedule(
    open: (String) -> InputStream?, target: File, published: LocalDate, progress: (Long) -> Unit = {},
) {
    fun table(name: String, optional: Boolean = false, read: (GtfsCsvReader) -> Unit) {
        val input = open(name) ?: if (optional) return else throw IOException("Table GTFS absente : $name")
        GtfsCsvReader(CountingInputStream(input, progress), name).use(read)
    }
    SQLiteDatabase.openOrCreateDatabase(target, null).use { db ->
        db.beginTransaction()
        try {
            db.execSQL("CREATE TABLE feed (published INTEGER, first_day INTEGER, last_day INTEGER)")
            db.execSQL("CREATE TABLE routes (id TEXT PRIMARY KEY, label TEXT, bus INTEGER, number INTEGER UNIQUE) WITHOUT ROWID")
            db.execSQL("CREATE TABLE stops (number INTEGER PRIMARY KEY, id TEXT UNIQUE, name TEXT, lat REAL, lon REAL)")
            db.execSQL(
                """CREATE TABLE trips (number INTEGER PRIMARY KEY, route INTEGER, service INTEGER,
                    headsign TEXT, id TEXT UNIQUE, shape INTEGER, direction_id INTEGER CHECK(direction_id IN (0, 1)),
                    pattern INTEGER, start INTEGER, short_name TEXT)"""
            )
            db.execSQL("CREATE TABLE patterns (id INTEGER, part INTEGER, data BLOB, PRIMARY KEY (id, part)) WITHOUT ROWID")
            db.execSQL(
                """CREATE TABLE trip_time_bounds (
                    trip INTEGER PRIMARY KEY, first_departure INTEGER, last_arrival INTEGER)"""
            )
            db.execSQL("CREATE TABLE shapes (id INTEGER, part INTEGER, data BLOB, PRIMARY KEY (id, part)) WITHOUT ROWID")
            db.execSQL(
                """CREATE TABLE service_days (day INTEGER, service INTEGER,
                    PRIMARY KEY (day, service)) WITHOUT ROWID"""
            )
            val days = serviceDays(::table)
            val dates = days.values.flatten()
            val first = dates.minOrNull() ?: throw IOException("Calendrier TEC vide")
            val last = dates.maxOrNull() ?: throw IOException("Calendrier TEC vide")
            db.execSQL("INSERT INTO feed VALUES (?, ?, ?)", arrayOf(published.toEpochDay(), first.toEpochDay(), last.toEpochDay()))
            val services = mutableMapOf<String, Long>()
            db.compileStatement("INSERT INTO service_days VALUES (?, ?)").use { insert ->
                days.forEach { (service, datesForService) ->
                    val number = services.size + 1L
                    services[service] = number
                    insert.bindLong(2, number)
                    datesForService.forEach { date ->
                        insert.bindLong(1, date.toEpochDay())
                        insert.execute()
                    }
                }
            }
            val supportedRoutes = mutableMapOf<String, String>()
            val routeNumbers = mutableMapOf<String, Long>()
            db.compileStatement("INSERT INTO routes VALUES (?, ?, ?, ?)").use { insert ->
                table("routes.txt") { csv ->
                    val id = csv.column("route_id")
                    val short = csv.column("route_short_name")
                    val long = csv.column("route_long_name")
                    val type = csv.column("route_type")
                    while (csv.next()) {
                        val row = csv.line
                        val routeId = row.string(id)
                        if (routeId in routeNumbers) continue
                        val longName = row.string(long)
                        val label = row.string(short).ifBlank { longName }
                        val mode = TecMode.fromGtfs(row.string(type).toIntOrNull())
                        if (mode != TecMode.OTHER) supportedRoutes[routeId] = longName
                        val number = routeNumbers.size + 1L
                        routeNumbers[routeId] = number
                        insert.bindString(1, routeId)
                        insert.bindString(2, label)
                        insert.bindLong(3, mode.cacheCode)
                        insert.bindLong(4, number)
                        insert.execute()
                    }
                }
            }
            val stops = ByteKeyIndex()
            db.compileStatement("INSERT INTO stops VALUES (?, ?, ?, ?, ?)").use { insert ->
                table("stops.txt") { csv ->
                    val type = csv.column("location_type")
                    val lat = csv.column("stop_lat")
                    val lon = csv.column("stop_lon")
                    val id = csv.column("stop_id")
                    val name = csv.column("stop_name")
                    while (csv.next()) {
                        val row = csv.line
                        val locationType = row.string(type)
                        if (locationType.isNotEmpty() && locationType != "0") continue
                        val latitude = row.string(lat).toDoubleOrNull() ?: continue
                        val longitude = row.string(lon).toDoubleOrNull() ?: continue
                        val stopId = row.string(id)
                        val number = stops.size + 1L
                        stops[stopId.toByteArray(Charsets.UTF_8)] = number
                        insert.bindLong(1, number)
                        insert.bindString(2, stopId)
                        insert.bindString(3, row.string(name))
                        insert.bindDouble(4, latitude)
                        insert.bindDouble(5, longitude)
                        insert.execute()
                    }
                }
            }
            val trips = ByteKeyIndex()
            // Shape numbers start at 1; 0 means "no shape".
            val shapeNumbers = mutableMapOf<String, Int>()
            db.compileStatement("INSERT INTO trips VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)").use { insert ->
                table("trips.txt") { csv ->
                    val routeColumn = csv.column("route_id")
                    val serviceColumn = csv.column("service_id")
                    val idColumn = csv.column("trip_id")
                    val shapeColumn = csv.column("shape_id")
                    val headsignColumn = csv.column("trip_headsign")
                    val directionColumn = csv.column("direction_id")
                    val shortNameColumn = csv.column("trip_short_name")
                    while (csv.next()) {
                        val row = csv.line
                        val route = row.string(routeColumn)
                        val service = row.string(serviceColumn)
                        val longName = supportedRoutes[route] ?: continue
                        if (days[service].isNullOrEmpty()) continue
                        val number = trips.size + 1L
                        val id = row.string(idColumn)
                        val shape = row.string(shapeColumn)
                        trips[id.toByteArray(Charsets.UTF_8)] = number
                        insert.bindLong(1, number)
                        insert.bindLong(2, routeNumbers.getValue(route))
                        insert.bindLong(3, services.getValue(service))
                        insert.bindString(4, row.string(headsignColumn).ifBlank { longName })
                        insert.bindString(5, id)
                        insert.bindLong(6, if (shape.isBlank()) 0L else shapeNumbers.getOrPut(shape) { shapeNumbers.size + 1 }.toLong())
                        when (row.string(directionColumn).trim()) {
                            "0" -> insert.bindLong(7, 0)
                            "1" -> insert.bindLong(7, 1)
                            else -> insert.bindNull(7)
                        }
                        row.string(shortNameColumn).trim().let { if (it.isEmpty()) insert.bindNull(8) else insert.bindString(8, it) }
                        insert.execute()
                    }
                }
            }
            var stopTimeCount = 0
            // Trip numbers are dense (1..size): plain arrays instead of a map of boxed bounds.
            val firstDeparture = IntArray(trips.size + 1) { Int.MAX_VALUE }
            val lastArrival = IntArray(trips.size + 1) { Int.MIN_VALUE }
            db.compileStatement("INSERT INTO patterns VALUES (?, ?, ?)").use { insertPattern ->
                val patterns = TripPatterns(trips.size) { id, part, bytes ->
                    insertPattern.bindLong(1, id.toLong())
                    insertPattern.bindLong(2, part.toLong())
                    insertPattern.bindBlob(3, bytes)
                    insertPattern.execute()
                }
                table("stop_times.txt") { csv ->
                    val tripColumn = csv.column("trip_id")
                    val stopColumn = csv.column("stop_id")
                    val sequenceColumn = csv.column("stop_sequence")
                    val arrivalColumn = csv.column("arrival_time")
                    val departureColumn = csv.column("departure_time")
                    val pickupColumn = csv.column("pickup_type")
                    val dropOffColumn = csv.column("drop_off_type")
                    // Rows of a trip are usually consecutive: keep the last trip instead of looking it up each time.
                    var lastTripId = ByteArray(64)
                    var lastTripLength = -1
                    var lastTrip = -1L
                    while (csv.next()) {
                        val row = csv.line
                        if (lastTripLength < 0 || !row.sameBytes(tripColumn, lastTripId, lastTripLength)) {
                            val (bytes, length) = row.copyBytes(tripColumn, lastTripId)
                            lastTripId = bytes
                            lastTripLength = length
                            lastTrip = row.lookup(tripColumn, trips)
                        }
                        val trip = lastTrip.takeIf { it > 0 } ?: continue
                        val stop = row.lookup(stopColumn, stops).takeIf { it > 0 } ?: continue
                        val sequence = row.int(sequenceColumn) ?: continue
                        val arrival = row.seconds(arrivalColumn)
                        val departure = row.seconds(departureColumn)
                        val start = departure ?: arrival
                        val end = arrival ?: departure
                        if (start != null && end != null) {
                            val index = trip.toInt()
                            if (start < firstDeparture[index]) firstDeparture[index] = start
                            if (end > lastArrival[index]) lastArrival[index] = end
                        }
                        val access = (if (row.isFlagSet(pickupColumn)) NO_PICKUP else 0) or
                            (if (row.isFlagSet(dropOffColumn)) NO_DROP_OFF else 0)
                        patterns.add(trip.toInt(), sequence, stop.toInt(), arrival ?: -1, departure ?: -1, access)
                        stopTimeCount++
                    }
                }
                patterns.finish()
                if (patterns.interleaved) {
                    // Rows of some trip were not consecutive (official archive): sort them through SQLite.
                    db.execSQL("DELETE FROM patterns")
                    db.execSQL(
                        "CREATE TEMP TABLE stop_rows (trip INTEGER, sequence INTEGER, stop INTEGER, arrival INTEGER, " +
                            "departure INTEGER, access INTEGER)"
                    )
                    db.compileStatement("INSERT INTO stop_rows VALUES (?, ?, ?, ?, ?, ?)").use { insert ->
                        table("stop_times.txt") { csv ->
                            val tripColumn = csv.column("trip_id")
                            val stopColumn = csv.column("stop_id")
                            val sequenceColumn = csv.column("stop_sequence")
                            val arrivalColumn = csv.column("arrival_time")
                            val departureColumn = csv.column("departure_time")
                            val pickupColumn = csv.column("pickup_type")
                            val dropOffColumn = csv.column("drop_off_type")
                            while (csv.next()) {
                                val row = csv.line
                                val trip = row.lookup(tripColumn, trips).takeIf { it > 0 } ?: continue
                                val stop = row.lookup(stopColumn, stops).takeIf { it > 0 } ?: continue
                                val sequence = row.int(sequenceColumn) ?: continue
                                val access = (if (row.isFlagSet(pickupColumn)) NO_PICKUP else 0) or
                                    (if (row.isFlagSet(dropOffColumn)) NO_DROP_OFF else 0)
                                insert.bindLong(1, trip)
                                insert.bindLong(2, sequence.toLong())
                                insert.bindLong(3, stop)
                                insert.bindLong(4, (row.seconds(arrivalColumn) ?: -1).toLong())
                                insert.bindLong(5, (row.seconds(departureColumn) ?: -1).toLong())
                                insert.bindLong(6, access.toLong())
                                insert.execute()
                            }
                        }
                    }
                    patterns.reset()
                    db.rawQuery("SELECT * FROM stop_rows ORDER BY trip, sequence", null).use { cursor ->
                        while (cursor.moveToNext()) {
                            patterns.add(cursor.getInt(0), cursor.getInt(1), cursor.getInt(2), cursor.getInt(3),
                                cursor.getInt(4), cursor.getInt(5))
                        }
                    }
                    patterns.finish()
                    db.execSQL("DROP TABLE stop_rows")
                }
                db.compileStatement("UPDATE trips SET pattern = ?, start = ? WHERE number = ?").use { update ->
                    for (trip in 1..trips.size) {
                        val pattern = patterns.patternOf[trip]
                        if (pattern == 0) continue
                        update.bindLong(1, pattern.toLong())
                        update.bindLong(2, patterns.startOf[trip].toLong())
                        update.bindLong(3, trip.toLong())
                        update.execute()
                    }
                }
            }
            db.compileStatement("INSERT INTO trip_time_bounds VALUES (?, ?, ?)").use { insert ->
                for (trip in 1 until firstDeparture.size) {
                    if (firstDeparture[trip] == Int.MAX_VALUE) continue
                    insert.bindLong(1, trip.toLong())
                    insert.bindLong(2, firstDeparture[trip].toLong())
                    insert.bindLong(3, lastArrival[trip].toLong())
                    insert.execute()
                }
            }
            db.compileStatement("INSERT INTO shapes VALUES (?, ?, ?)").use { insert ->
                val chunks = GtfsChunks<Int>(3) { id, part, bytes ->
                    insert.bindLong(1, id.toLong())
                    insert.bindLong(2, part.toLong())
                    insert.bindBlob(3, bytes)
                    insert.execute()
                }
                val points = ShapePoints()
                var shape = 0
                fun finishShape() {
                    if (shape != 0) points.simplified(SHAPE_TOLERANCE_METRES) { sequence, latitude, longitude ->
                        chunks.add(shape, sequence, latitude, longitude)
                    }
                    points.clear()
                }
                table("shapes.txt", optional = true) { csv ->
                    val idColumn = csv.column("shape_id")
                    val sequenceColumn = csv.column("shape_pt_sequence")
                    val latColumn = csv.column("shape_pt_lat")
                    val lonColumn = csv.column("shape_pt_lon")
                    var lastId = ByteArray(64)
                    var lastLength = -1
                    while (csv.next()) {
                        val row = csv.line
                        if (lastLength < 0 || !row.sameBytes(idColumn, lastId, lastLength)) {
                            finishShape()
                            val (bytes, length) = row.copyBytes(idColumn, lastId)
                            lastId = bytes
                            lastLength = length
                            shape = shapeNumbers[row.string(idColumn)] ?: 0
                        }
                        if (shape == 0) continue
                        val sequence = row.int(sequenceColumn) ?: continue
                        val latitude = row.microDegrees(latColumn) ?: continue
                        val longitude = row.microDegrees(lonColumn) ?: continue
                        if (latitude !in -90_000_000..90_000_000 || longitude !in -180_000_000..180_000_000) continue
                        points.add(sequence, latitude, longitude)
                    }
                }
                finishShape()
                chunks.flush()
            }
            if (stopTimeCount == 0) throw IOException("Aucun départ TEC trouvé")
            db.version = SCHEDULE_CACHE_VERSION
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }
}

private fun serviceDays(
    table: (String, Boolean, (GtfsCsvReader) -> Unit) -> Unit,
): Map<String, Set<LocalDate>> {
    val services = mutableMapOf<String, MutableSet<LocalDate>>()
    val weekdays = DayOfWeek.entries
    table("calendar.txt", true) { csv ->
        val dayColumns = weekdays.associateWith { csv.column(it.name.lowercase()) }
        val service = csv.column("service_id")
        val startColumn = csv.column("start_date")
        val endColumn = csv.column("end_date")
        while (csv.next()) {
            val row = csv.line
            val start = LocalDate.parse(row.string(startColumn).trim(), DateTimeFormatter.BASIC_ISO_DATE)
            val end = LocalDate.parse(row.string(endColumn).trim(), DateTimeFormatter.BASIC_ISO_DATE)
            if (end < start || end > start.plusYears(2)) throw IOException("Période GTFS invalide")
            val active = weekdays.filter { row.string(dayColumns.getValue(it)) == "1" }.toSet()
            val dates = services.getOrPut(row.string(service)) { mutableSetOf() }
            var day = start
            while (day <= end) {
                if (day.dayOfWeek in active) dates.add(day)
                day = day.plusDays(1)
            }
        }
    }
    table("calendar_dates.txt", true) { csv ->
        val service = csv.column("service_id")
        val dateColumn = csv.column("date")
        val type = csv.column("exception_type")
        while (csv.next()) {
            val row = csv.line
            val date = LocalDate.parse(row.string(dateColumn).trim(), DateTimeFormatter.BASIC_ISO_DATE)
            val dates = services.getOrPut(row.string(service)) { mutableSetOf() }
            when (row.string(type)) {
                "1" -> dates.add(date)
                "2" -> dates.remove(date)
            }
        }
    }
    return services
}

internal fun csvFields(line: String): List<String> {
    val fields = ArrayList<String>()
    var start = 0
    var quoted = false
    for (index in line.indices) {
        when (line[index]) {
            '"' -> quoted = !quoted
            ',' -> if (!quoted) {
                fields += csvField(line, start, index)
                start = index + 1
            }
        }
    }
    fields += csvField(line, start, line.length)
    return fields
}

private fun csvField(line: String, start: Int, end: Int): String =
    if (end - start >= 2 && line[start] == '"' && line[end - 1] == '"') {
        line.substring(start + 1, end - 1).replace("\"\"", "\"")
    } else line.substring(start, end)
