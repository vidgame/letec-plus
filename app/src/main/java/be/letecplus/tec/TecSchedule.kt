package be.letecplus.tec

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.util.Log
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.zip.ZipFile
import kotlin.math.roundToInt

private const val TRIP_CACHE_VERSION = 2

internal class TecSchedule(context: Context) {
    private val preferences = context.getSharedPreferences("tec_schedule", Context.MODE_PRIVATE)
    private val directory = File(context.noBackupFilesDir, "tec")
    private val database = File(directory, "schedule-v1.db")

    fun info(): TecScheduleInfo? = read { db ->
        val routes = mutableMapOf<String, TecRoute>()
        db.rawQuery("SELECT id, label, bus FROM routes", null).use { cursor ->
            while (cursor.moveToNext()) routes[cursor.getString(0)] = TecRoute(cursor.getString(1), cursor.getInt(2) == 1)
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

    @Synchronized
    fun refreshIfDue(online: () -> Boolean): TecScheduleInfo? {
        val cached = info()
        val hasTripCache = read { it.version >= TRIP_CACHE_VERSION } == true
        val now = Instant.now()
        val today = now.atZone(tecZone).toLocalDate()
        val nearExpiry = cached != null && (today < cached.validFrom || today.plusDays(7) >= cached.validUntil)
        val checkInterval = if (nearExpiry) 86_400L else 14 * 86_400L
        if (!online() || now.epochSecond < preferences.getLong("retry_after", 0) ||
            (hasTripCache && cached != null && now.epochSecond - preferences.getLong("checked", 0) < checkInterval)
        ) return cached

        preferences.edit().putLong("retry_after", now.plusSeconds(3600).epochSecond).apply()
        directory.mkdirs()
        val zip = File(directory, "download.zip")
        val staging = File(directory, "schedule-staging.db")
        return try {
            tecGet(
                TEC_STATIC_URL, "application/zip",
                etag = preferences.getString("etag", null).takeIf { hasTripCache && cached != null },
                lastModified = preferences.getString("modified", null).takeIf { hasTripCache && cached != null },
            ) { response, unchanged ->
                val edit = preferences.edit().putLong("checked", Instant.now().epochSecond).remove("retry_after")
                if (!unchanged) {
                    response.inputStream.use { source ->
                        zip.outputStream().use { target -> source.copyLimitedTo(target, 256L * 1024 * 1024) }
                    }
                    SQLiteDatabase.deleteDatabase(staging)
                    val modified = response.getHeaderField("Last-Modified")
                    val published = httpDate(modified)?.atZone(tecZone)?.toLocalDate() ?: today
                    importSchedule(zip, staging, published)
                    Files.move(staging.toPath(), database.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
                    edit.putString("etag", response.getHeaderField("ETag")).putString("modified", modified)
                }
                edit.apply()
                info()
            }
        } catch (error: Exception) {
            if (error is TecHttpException && error.retryAt != null) {
                preferences.edit().putLong("retry_after", maxOf(now.plusSeconds(3600), error.retryAt).epochSecond).apply()
            }
            Log.w("TecSchedule", "Actualisation GTFS indisponible", error)
            cached
        } finally {
            zip.delete()
            SQLiteDatabase.deleteDatabase(staging)
        }
    }

    fun nearbyStops(center: TecPoint): List<TecStop> = read { db ->
        val stops = mutableListOf<TecStop>()
        val args = arrayOf(
            (center.latitude - 0.03).toString(), (center.latitude + 0.03).toString(),
            (center.longitude - 0.05).toString(), (center.longitude + 0.05).toString(),
        )
        db.rawQuery(
            """SELECT id, name, lat, lon FROM stops
                WHERE lat BETWEEN CAST(? AS REAL) AND CAST(? AS REAL)
                AND lon BETWEEN CAST(? AS REAL) AND CAST(? AS REAL)
                AND EXISTS (SELECT 1 FROM departures WHERE departures.stop = stops.number)""",
            args,
        ).use { cursor ->
            while (cursor.moveToNext()) {
                val point = TecPoint(cursor.getDouble(2), cursor.getDouble(3))
                if (center.distanceKm(point) <= 3) stops += TecStop(cursor.getString(0), cursor.getString(1), point)
            }
        }
        stops.sortedBy { center.distanceKm(it.point) }.take(12)
    } ?: emptyList()

    fun upcoming(stops: List<TecStop>, now: Instant): TecDepartures? = read { db ->
        val published = db.rawQuery("SELECT published FROM feed", null).use { cursor ->
            if (cursor.moveToFirst()) LocalDate.ofEpochDay(cursor.getLong(0)) else return@read null
        }
        val today = now.atZone(tecZone).toLocalDate()
        val trips = mutableListOf<ScheduledTrip>()
        db.rawQuery(
            """SELECT d.seconds, t.service, r.label, t.headsign FROM stops s
                JOIN departures d ON d.stop = s.number JOIN trips t ON t.number = d.trip
                JOIN routes r ON r.id = t.route WHERE s.id IN (${stops.joinToString(",") { "?" }})""",
            stops.map(TecStop::id).toTypedArray(),
        ).use { cursor ->
            while (cursor.moveToNext()) trips += ScheduledTrip(
                cursor.getInt(0), cursor.getString(1), cursor.getString(2), cursor.getString(3)
            )
        }
        val lookBehind = (trips.maxOfOrNull { it.seconds } ?: 0) / 86_400 + 1L
        val days = mutableMapOf<String, MutableList<LocalDate>>()
        db.rawQuery(
            "SELECT service, day FROM service_days WHERE day BETWEEN ? AND ?",
            arrayOf(today.minusDays(lookBehind).toEpochDay().toString(), today.plusDays(6).toEpochDay().toString()),
        ).use { cursor ->
            while (cursor.moveToNext()) days.getOrPut(cursor.getString(0)) { mutableListOf() }
                .add(LocalDate.ofEpochDay(cursor.getLong(1)))
        }
        val times = trips.asSequence().flatMap { trip ->
            days[trip.service].orEmpty().asSequence()
                .map { TecDeparture(gtfsInstant(it, trip.seconds), trip.line, trip.headsign) }
        }.filter { it.time >= now }.sortedBy { it.time }.distinct().take(12).toList()
        TecDepartures(published, times)
    }

    fun trip(key: TecTripKey): TecTripSchedule? = read { db ->
        if (db.version < TRIP_CACHE_VERSION) return@read null
        val trip = db.rawQuery(
            """SELECT t.number, r.label, t.headsign, t.shape, f.published
                FROM trips t JOIN routes r ON r.id = t.route CROSS JOIN feed f
                WHERE t.id = ? AND EXISTS (SELECT 1 FROM service_days d WHERE d.day = ? AND d.service = t.service)""",
            arrayOf(key.id, key.day.toEpochDay().toString()),
        ).use { cursor ->
            if (!cursor.moveToFirst()) return@read null
            Course(cursor.getLong(0), cursor.getString(1), cursor.getString(2), cursor.getString(3),
                LocalDate.ofEpochDay(cursor.getLong(4)))
        }
        val schedule = mutableListOf<CourseStop>()
        db.rawQuery("SELECT data FROM trip_stops WHERE trip = ?", arrayOf(trip.number.toString())).use { cursor ->
            while (cursor.moveToNext()) readGtfsChunk(cursor.getBlob(0), 4) { fields ->
                schedule += CourseStop(fields[0], fields[1], fields[2], fields[3])
            }
        }
        val names = mutableMapOf<Int, Pair<String, String>>()
        schedule.map { it.number }.distinct().chunked(300).forEach { numbers ->
            db.rawQuery(
                "SELECT number, id, name FROM stops WHERE number IN (${numbers.joinToString(",") { "?" }})",
                numbers.map(Int::toString).toTypedArray(),
            ).use { cursor ->
                while (cursor.moveToNext()) names[cursor.getInt(0)] = cursor.getString(1) to cursor.getString(2)
            }
        }
        val ordered = schedule.sortedBy { it.sequence }.distinctBy { it.sequence }
        val stops = ordered.mapIndexedNotNull { index, stop ->
            val (id, name) = names[stop.number] ?: return@mapIndexedNotNull null
            val departure = stop.departure >= 0 && (index < ordered.lastIndex || stop.arrival < 0)
            val seconds = if (departure) stop.departure else stop.arrival
            TecTripStop(stop.sequence, id, name, seconds.takeIf { it >= 0 }?.let { gtfsInstant(key.day, it) }, departure)
        }
        if (stops.isEmpty()) return@read null
        val geometry = mutableListOf<Pair<Int, TecPoint>>()
        db.rawQuery("SELECT data FROM shapes WHERE id = ?", arrayOf(trip.shape)).use { cursor ->
            while (cursor.moveToNext()) readGtfsChunk(cursor.getBlob(0), 3) { fields ->
                geometry += fields[0] to TecPoint(fields[1] / 1e6, fields[2] / 1e6)
            }
        }
        TecTripSchedule(trip.line, trip.destination, trip.published, stops,
            geometry.sortedBy { it.first }.distinctBy { it.first }.map { it.second })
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

    private data class ScheduledTrip(val seconds: Int, val service: String, val line: String, val headsign: String)
    private data class Course(val number: Long, val line: String, val destination: String, val shape: String, val published: LocalDate)
    private data class CourseStop(val sequence: Int, val number: Int, val arrival: Int, val departure: Int)
}

private fun importSchedule(archive: File, target: File, published: LocalDate) {
    ZipFile(archive).use { zip ->
        SQLiteDatabase.openOrCreateDatabase(target, null).use { db ->
            db.beginTransaction()
            try {
                db.execSQL("CREATE TABLE feed (published INTEGER, first_day INTEGER, last_day INTEGER)")
                db.execSQL("CREATE TABLE routes (id TEXT PRIMARY KEY, label TEXT, bus INTEGER) WITHOUT ROWID")
                db.execSQL("CREATE TABLE stops (number INTEGER PRIMARY KEY, id TEXT UNIQUE, name TEXT, lat REAL, lon REAL)")
                db.execSQL("CREATE TABLE trips (number INTEGER PRIMARY KEY, route TEXT, service TEXT, headsign TEXT, id TEXT UNIQUE, shape TEXT)")
                db.execSQL("CREATE TABLE trip_stops (trip INTEGER, part INTEGER, data BLOB, PRIMARY KEY (trip, part)) WITHOUT ROWID")
                db.execSQL("CREATE TABLE shapes (id TEXT, part INTEGER, data BLOB, PRIMARY KEY (id, part)) WITHOUT ROWID")
                db.execSQL(
                    """CREATE TABLE departures (stop INTEGER, seconds INTEGER, trip INTEGER,
                        PRIMARY KEY (stop, seconds, trip)) WITHOUT ROWID"""
                )
                db.execSQL(
                    """CREATE TABLE service_days (day INTEGER, service TEXT,
                        PRIMARY KEY (day, service)) WITHOUT ROWID"""
                )
                val days = serviceDays(zip)
                val dates = days.values.flatten()
                val first = dates.minOrNull() ?: throw IOException("Calendrier TEC vide")
                val last = dates.maxOrNull() ?: throw IOException("Calendrier TEC vide")
                db.execSQL("INSERT INTO feed VALUES (?, ?, ?)", arrayOf(published.toEpochDay(), first.toEpochDay(), last.toEpochDay()))
                db.compileStatement("INSERT INTO service_days VALUES (?, ?)").use { insert ->
                    days.forEach { (service, datesForService) ->
                        insert.bindString(2, service)
                        datesForService.forEach { date ->
                            insert.bindLong(1, date.toEpochDay())
                            insert.execute()
                        }
                    }
                }
                val busRoutes = mutableMapOf<String, String>()
                db.compileStatement("INSERT INTO routes VALUES (?, ?, ?)").use { insert ->
                    zip.rows("routes.txt") { row ->
                        val id = row["route_id"]
                        val label = row["route_short_name"].ifBlank { row["route_long_name"] }
                        val isBus = row["route_type"].toIntOrNull()?.let { it == 3 || it in 700..799 } == true
                        if (isBus) busRoutes[id] = row["route_long_name"]
                        insert.bindString(1, id)
                        insert.bindString(2, label)
                        insert.bindLong(3, if (isBus) 1 else 0)
                        insert.execute()
                    }
                }
                val stops = mutableMapOf<String, Long>()
                db.compileStatement("INSERT INTO stops VALUES (?, ?, ?, ?, ?)").use { insert ->
                    zip.rows("stops.txt") { row ->
                        val type = row["location_type"]
                        if (type.isNotEmpty() && type != "0") return@rows
                        val latitude = row["stop_lat"].toDoubleOrNull() ?: return@rows
                        val longitude = row["stop_lon"].toDoubleOrNull() ?: return@rows
                        val id = row["stop_id"]
                        val number = stops.size + 1L
                        stops[id] = number
                        insert.bindLong(1, number)
                        insert.bindString(2, id)
                        insert.bindString(3, row["stop_name"])
                        insert.bindDouble(4, latitude)
                        insert.bindDouble(5, longitude)
                        insert.execute()
                    }
                }
                val trips = mutableMapOf<String, Long>()
                val shapes = mutableSetOf<String>()
                db.compileStatement("INSERT INTO trips VALUES (?, ?, ?, ?, ?, ?)").use { insert ->
                    zip.rows("trips.txt") { row ->
                        val route = row["route_id"]
                        val service = row["service_id"]
                        val longName = busRoutes[route] ?: return@rows
                        if (days[service].isNullOrEmpty()) return@rows
                        val number = trips.size + 1L
                        val id = row["trip_id"]
                        val shape = row["shape_id"]
                        trips[id] = number
                        if (shape.isNotBlank()) shapes += shape
                        insert.bindLong(1, number)
                        insert.bindString(2, route)
                        insert.bindString(3, service)
                        insert.bindString(4, row["trip_headsign"].ifBlank { longName })
                        insert.bindString(5, id)
                        insert.bindString(6, shape)
                        insert.execute()
                    }
                }
                var departureCount = 0
                db.compileStatement("INSERT INTO trip_stops VALUES (?, ?, ?)").use { insertChunk ->
                    val chunks = GtfsChunks<Long>(4) { trip, part, bytes ->
                        insertChunk.bindLong(1, trip)
                        insertChunk.bindLong(2, part.toLong())
                        insertChunk.bindBlob(3, bytes)
                        insertChunk.execute()
                    }
                    db.compileStatement("INSERT OR IGNORE INTO departures VALUES (?, ?, ?)").use { insert ->
                        zip.rows("stop_times.txt") { row ->
                            val trip = trips[row["trip_id"]] ?: return@rows
                            val stop = stops[row["stop_id"]] ?: return@rows
                            val departure = gtfsSeconds(row["departure_time"])
                            val sequence = row["stop_sequence"].toIntOrNull()
                            if (sequence != null) {
                                val arrival = gtfsSeconds(row["arrival_time"])
                                chunks.add(trip, sequence, stop.toInt(), arrival ?: -1, departure ?: -1)
                            }
                            val pickup = row["pickup_type"]
                            if (departure == null || (pickup.isNotEmpty() && pickup != "0")) return@rows
                            insert.bindLong(1, stop)
                            insert.bindLong(2, departure.toLong())
                            insert.bindLong(3, trip)
                            insert.execute()
                            departureCount++
                        }
                    }
                    chunks.flush()
                }
                db.compileStatement("INSERT INTO shapes VALUES (?, ?, ?)").use { insert ->
                    val chunks = GtfsChunks<String>(3) { id, part, bytes ->
                        insert.bindString(1, id)
                        insert.bindLong(2, part.toLong())
                        insert.bindBlob(3, bytes)
                        insert.execute()
                    }
                    zip.rows("shapes.txt", optional = true) { row ->
                        val id = row["shape_id"]
                        if (id !in shapes) return@rows
                        val sequence = row["shape_pt_sequence"].toIntOrNull() ?: return@rows
                        val latitude = row["shape_pt_lat"].toDoubleOrNull() ?: return@rows
                        val longitude = row["shape_pt_lon"].toDoubleOrNull() ?: return@rows
                        if (latitude !in -90.0..90.0 || longitude !in -180.0..180.0) return@rows
                        chunks.add(id, sequence, (latitude * 1e6).roundToInt(), (longitude * 1e6).roundToInt())
                    }
                    chunks.flush()
                }
                if (departureCount == 0) throw IOException("Aucun départ TEC trouvé")
                db.version = TRIP_CACHE_VERSION
                db.setTransactionSuccessful()
            } finally {
                db.endTransaction()
            }
        }
    }
}

private fun serviceDays(zip: ZipFile): Map<String, Set<LocalDate>> {
    val services = mutableMapOf<String, MutableSet<LocalDate>>()
    val weekdays = DayOfWeek.entries
    zip.rows("calendar.txt", optional = true) { row ->
        val start = LocalDate.parse(row["start_date"].trim(), DateTimeFormatter.BASIC_ISO_DATE)
        val end = LocalDate.parse(row["end_date"].trim(), DateTimeFormatter.BASIC_ISO_DATE)
        if (end < start || end > start.plusYears(2)) throw IOException("Période GTFS invalide")
        val active = weekdays.filter { row[it.name.lowercase()] == "1" }.toSet()
        val dates = services.getOrPut(row["service_id"]) { mutableSetOf() }
        var day = start
        while (day <= end) {
            if (day.dayOfWeek in active) dates.add(day)
            day = day.plusDays(1)
        }
    }
    zip.rows("calendar_dates.txt", optional = true) { row ->
        val date = LocalDate.parse(row["date"].trim(), DateTimeFormatter.BASIC_ISO_DATE)
        val dates = services.getOrPut(row["service_id"]) { mutableSetOf() }
        when (row["exception_type"]) {
            "1" -> dates.add(date)
            "2" -> dates.remove(date)
        }
    }
    return services
}

private class GtfsRow(private val columns: Map<String, Int>, private val values: List<String>) {
    operator fun get(name: String) = columns[name]?.let(values::getOrNull).orEmpty()
}

private fun ZipFile.rows(name: String, optional: Boolean = false, row: (GtfsRow) -> Unit) {
    val entry = getEntry(name)
    if (entry == null) {
        if (optional) return
        throw IOException("Table GTFS absente : $name")
    }
    getInputStream(entry).reader(Charsets.UTF_8).buffered(64 * 1024).use { reader ->
        val header = reader.readLine()?.removePrefix("\uFEFF") ?: throw IOException("Table GTFS vide : $name")
        val columns = csvFields(header).withIndex().associate { it.value to it.index }
        reader.forEachLine { if (it.isNotBlank()) row(GtfsRow(columns, csvFields(it))) }
    }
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
