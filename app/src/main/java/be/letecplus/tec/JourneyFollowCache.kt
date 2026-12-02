package be.letecplus.tec

import android.content.Context
import android.util.AtomicFile
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDate

internal data class JourneyFollowSnapshot(
    val journey: TecJourney,
    val geometry: List<JourneySegment>,
    val activeLegIndex: Int,
    val boarded: Boolean = false,
    val alightingAlertSent: Boolean = false,
)

/** Stores the active route with its rendered geometry so resuming does not depend on the schedule cache. */
internal class JourneyFollowCache(context: Context, name: String = "journey-follow.bin") {
    private val file = AtomicFile(File(context.noBackupFilesDir, name))

    fun load(now: Instant = Instant.now()): JourneyFollowSnapshot? = synchronized(lock) {
        val snapshot = try {
            DataInputStream(file.openRead().buffered()).use { it.readJourneyFollowSnapshot() }
        } catch (_: FileNotFoundException) {
            return@synchronized null
        } catch (_: IOException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: DateTimeException) {
            null
        }
        if (snapshot == null || snapshot.journey.arrival < now.epochSecond - EXPIRY_GRACE_SECONDS) {
            file.delete()
            null
        } else {
            snapshot
        }
    }

    fun save(snapshot: JourneyFollowSnapshot): Boolean = synchronized(lock) {
        val stream = try {
            file.startWrite()
        } catch (_: IOException) {
            return@synchronized false
        }
        try {
            DataOutputStream(stream.buffered()).apply {
                writeJourneyFollowSnapshot(snapshot)
                flush()
            }
            file.finishWrite(stream)
            true
        } catch (_: IOException) {
            file.failWrite(stream)
            false
        } catch (_: IllegalArgumentException) {
            file.failWrite(stream)
            false
        }
    }

    fun clear() = synchronized(lock) { file.delete() }

    private companion object {
        val lock = Any()
        const val EXPIRY_GRACE_SECONDS = 4 * 3600L
    }
}

// Version 4 keeps each ride's route, its stops from boarding to alighting and the scheduled times: service alerts,
// the map trace and boarding detection need them when a followed journey or a reminder's journey is reopened.
private const val FORMAT_VERSION = 4
private const val WALK = 0
private const val RIDE = 1
private const val MAX_LEGS = JOURNEY_MAX_RIDES * 2 + 1
private const val MAX_SEGMENT_POINTS = 50_000
private const val MAX_RIDE_CALLS = 2_000

internal fun DataOutputStream.writeJourneyFollowSnapshot(snapshot: JourneyFollowSnapshot) {
    val legs = snapshot.journey.legs
    require(legs.size in 1..MAX_LEGS && snapshot.activeLegIndex in legs.indices)
    require(snapshot.geometry.size <= legs.size)
    writeInt(FORMAT_VERSION)
    writeInt(snapshot.activeLegIndex)
    writeBoolean(snapshot.boarded)
    writeBoolean(snapshot.alightingAlertSent)
    writeInt(legs.size)
    legs.forEach { writeLeg(it) }
    writeInt(snapshot.geometry.size)
    for (segment in snapshot.geometry) {
        require(segment.legIndex in legs.indices && segment.points.size in 2..MAX_SEGMENT_POINTS)
        writeInt(segment.legIndex)
        writeInt(segment.mode?.cacheCode?.toInt() ?: -1)
        writeBoolean(segment.approximate)
        writeInt(segment.points.size)
        segment.points.forEach { writePoint(it) }
    }
}

internal fun DataInputStream.readJourneyFollowSnapshot(): JourneyFollowSnapshot {
    val version = readInt()
    require(version in 1..FORMAT_VERSION)
    val active = readInt()
    val boarded = version >= 2 && readBoolean()
    val alightingAlertSent = version >= 3 && readBoolean()
    val legCount = readInt()
    require(legCount in 1..MAX_LEGS && active in 0 until legCount)
    val legs = List(legCount) { readLeg(version) }
    val rides = legs.count { it is JourneyLeg.Ride }
    require(rides <= JOURNEY_MAX_RIDES)
    val segmentCount = readInt()
    require(segmentCount in 0..legCount)
    val geometry = List(segmentCount) {
        val legIndex = readInt()
        require(legIndex in legs.indices)
        val modeCode = readInt()
        val mode = if (modeCode == -1) null else TecMode.fromCache(modeCode.toLong())
        val approximate = readBoolean()
        val pointCount = readInt()
        require(pointCount in 2..MAX_SEGMENT_POINTS)
        JourneySegment(List(pointCount) { readPoint() }, mode, approximate, legIndex)
    }
    require(read() == -1)
    return JourneyFollowSnapshot(TecJourney(legs, rides), geometry, active, boarded, alightingAlertSent)
}

private fun DataOutputStream.writeLeg(leg: JourneyLeg) {
    when (leg) {
        is JourneyLeg.Walk -> {
            writeByte(WALK)
            writeUTF(leg.from)
            writeUTF(leg.to)
            writeLong(leg.departure)
            writeLong(leg.arrival)
            writeInt(leg.metres)
            writePoint(leg.start)
            writePoint(leg.end)
        }
        is JourneyLeg.Ride -> {
            writeByte(RIDE)
            writeUTF(leg.trip.line)
            writeInt(leg.trip.mode.cacheCode.toInt())
            writeUTF(leg.trip.headsign)
            val key = leg.trip.key
            writeBoolean(key != null)
            if (key != null) {
                writeUTF(key.id)
                writeLong(key.day.toEpochDay())
            }
            val routeId = leg.trip.routeId
            writeBoolean(routeId != null)
            if (routeId != null) writeUTF(routeId)
            // Everything that reads a ride's calls only looks from boarding to alighting.
            val calls = leg.trip.calls
            val board = calls.indexOfFirst { it === leg.board }.takeIf { it >= 0 } ?: calls.indexOf(leg.board)
            val exit = calls.indexOfFirst { it === leg.exit }.takeIf { it > board } ?: calls.lastIndexOf(leg.exit)
            val ride = if (board in 0 until exit) calls.subList(board, exit + 1) else listOf(leg.board, leg.exit)
            require(ride.size in 2..MAX_RIDE_CALLS)
            writeInt(ride.size)
            ride.forEach { writeCall(it) }
        }
    }
}

private fun DataInputStream.readLeg(version: Int): JourneyLeg {
    val leg = when (readUnsignedByte()) {
        WALK -> JourneyLeg.Walk(readUTF(), readUTF(), readLong(), readLong(),
            readInt().also { require(it >= 0) }, readPoint(), readPoint())
        RIDE -> {
            val line = readUTF()
            val mode = TecMode.fromCache(readInt().toLong())
            val headsign = readUTF()
            val key = if (readBoolean()) TecTripKey(readUTF(), LocalDate.ofEpochDay(readLong())) else null
            if (version >= 4) {
                val routeId = if (readBoolean()) readUTF() else null
                val count = readInt()
                require(count in 2..MAX_RIDE_CALLS)
                val calls = List(count) { readCall(version) }
                JourneyLeg.Ride(JourneyTrip(line, mode, headsign, calls, key, routeId), calls.first(), calls.last())
            } else {
                val board = readCall(version)
                val exit = readCall(version)
                JourneyLeg.Ride(JourneyTrip(line, mode, headsign, listOf(board, exit), key), board, exit)
            }
        }
        else -> throw IOException("Étape d’itinéraire invalide")
    }
    require(leg.departure in 1..LATEST_EPOCH_SECOND && leg.arrival in leg.departure..LATEST_EPOCH_SECOND)
    return leg
}

private fun DataOutputStream.writeCall(call: JourneyCall) {
    writeUTF(call.stop.id)
    writeUTF(call.stop.name)
    writePoint(call.stop.point)
    writeLong(call.arrival ?: 0)
    writeLong(call.departure ?: 0)
    writeBoolean(call.board)
    writeBoolean(call.alight)
    writeBoolean(call.liveArrival)
    writeBoolean(call.liveDeparture)
    writeBoolean(call.gpsArrival)
    writeBoolean(call.gpsDeparture)
    writeInt(call.sequence ?: -1)
    writeLong(call.scheduledArrival ?: 0)
    writeLong(call.scheduledDeparture ?: 0)
}

private fun DataInputStream.readCall(version: Int): JourneyCall {
    val call = JourneyCall(
        stop = TecStop(readUTF(), readUTF(), readPoint()),
        arrival = readLong().takeUnless { it == 0L },
        departure = readLong().takeUnless { it == 0L },
        board = readBoolean(),
        alight = readBoolean(),
        liveArrival = readBoolean(),
        liveDeparture = readBoolean(),
        gpsArrival = readBoolean(),
        gpsDeparture = readBoolean(),
        sequence = readInt().takeUnless { it == -1 },
    )
    if (version < 4) return call
    return call.copy(
        scheduledArrival = readLong().takeUnless { it == 0L },
        scheduledDeparture = readLong().takeUnless { it == 0L },
    )
}

private fun DataOutputStream.writePoint(point: TecPoint) {
    writeDouble(point.latitude)
    writeDouble(point.longitude)
}

private fun DataInputStream.readPoint(): TecPoint {
    val latitude = readDouble()
    val longitude = readDouble()
    require(latitude in -90.0..90.0 && longitude in -180.0..180.0)
    return TecPoint(latitude, longitude)
}
