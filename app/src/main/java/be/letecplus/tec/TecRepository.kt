package be.letecplus.tec

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.util.Log
import be.letecplus.BuildConfig
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal class TecRepository private constructor(context: Context) {
    val schedule = TecSchedule(context)
    private val connection = context.getSystemService(ConnectivityManager::class.java)
    private val useRelay = BuildConfig.USE_LOCAL_TEC_API
    private val livePrefs = context.getSharedPreferences(if (useRelay) "tec_live_relay" else "tec_live", Context.MODE_PRIVATE)
    private val liveLock = Mutex()
    private val vehicles = Feed("positions", TEC_VEHICLE_URL, 2, TecSnapshot::parse, TecSnapshot::published)
    private val trips = Feed("trips", TEC_TRIP_URL, 8, TecTripUpdates::parse, TecTripUpdates::published)

    enum class LiveStatus { LOADING, AVAILABLE, UNAVAILABLE, LIMITED }
    data class Live<T>(val snapshot: T? = null, val status: LiveStatus = LiveStatus.LOADING)

    val live get() = vehicles.live
    val tripUpdates get() = trips.live

    fun refreshSchedule(): TecScheduleInfo? = schedule.refreshIfDue(::online)

    suspend fun pollVehicles() = poll(vehicles)
    suspend fun pollTrips() = poll(trips)

    private suspend fun <T> poll(feed: Feed<T>) = liveLock.withLock {
        withContext(Dispatchers.IO) { fetchIfDue(feed) }
    }

    private fun <T> fetchIfDue(feed: Feed<T>) {
        val now = Instant.now()
        val storedLimit = livePrefs.getLong("limited_until", 0)
        if (now.epochSecond < storedLimit) {
            feed.live = feed.live.copy(status = LiveStatus.LIMITED)
            return
        }
        val recent = if (useRelay) emptyList() else livePrefs.getString("requests", "").orEmpty().split(',')
            .mapNotNull(String::toLongOrNull).filter { it > now.epochSecond - 86_400 }
        if (recent.size >= 80) {
            feed.live = feed.live.copy(status = LiveStatus.LIMITED)
            return
        }
        if (!useRelay && !online()) {
            feed.live = feed.live.copy(status = LiveStatus.UNAVAILABLE)
            return
        }
        val lastKey = "last_${feed.name}"
        if (now < feed.retryAt || now.epochSecond - livePrefs.getLong(lastKey, 0) < 30) return
        val edit = livePrefs.edit().putLong(lastKey, now.epochSecond)
        if (!useRelay) edit.putString("requests", (recent + now.epochSecond).joinToString(","))
        val saved = edit.commit()
        if (!saved) {
            feed.live = feed.live.copy(status = LiveStatus.UNAVAILABLE)
            return
        }
        try {
            tecGet(feed.url, "application/protobuf", etag = feed.etag) { response, unchanged ->
                if (!unchanged) {
                    val bytes = ByteArrayOutputStream()
                    response.inputStream.use { it.copyLimitedTo(bytes, feed.maxMegabytes * 1024L * 1024) }
                    val snapshot = feed.decode(bytes.toByteArray())
                    if (feed.live.snapshot?.let(feed.published)?.isAfter(feed.published(snapshot)) != true) {
                        feed.live = Live(snapshot, LiveStatus.AVAILABLE)
                        feed.etag = response.getHeaderField("ETag")
                    }
                } else {
                    feed.live = feed.live.copy(status = LiveStatus.AVAILABLE)
                }
            }
            feed.failures = 0
        } catch (error: IOException) {
            feed.failures = (feed.failures + 1).coerceAtMost(4)
            feed.retryAt = maxOf(
                Instant.now().plusSeconds(30L shl feed.failures), (error as? TecHttpException)?.retryAt ?: Instant.EPOCH
            )
            if (error is TecHttpException && error.status in listOf(403, 429)) {
                val limit = maxOf(feed.retryAt, error.retryAt ?: now.plusSeconds(900))
                livePrefs.edit().putLong("limited_until", limit.epochSecond).apply()
                feed.live = feed.live.copy(status = LiveStatus.LIMITED)
            } else {
                feed.live = feed.live.copy(status = LiveStatus.UNAVAILABLE)
            }
            Log.w("TecRepository", "Flux TEC indisponible (${feed.name})", error)
        }
    }

    private fun online(): Boolean = connection.getNetworkCapabilities(connection.activeNetwork)
        ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true

    private class Feed<T>(
        val name: String,
        val url: String,
        val maxMegabytes: Int,
        val decode: (ByteArray) -> T,
        val published: (T) -> Instant,
    ) {
        @Volatile var live = Live<T>()
        var etag: String? = null
        var retryAt: Instant = Instant.EPOCH
        var failures = 0
    }

    companion object {
        private var instance: TecRepository? = null

        @Synchronized
        fun get(context: Context): TecRepository =
            instance ?: TecRepository(context.applicationContext).also { instance = it }
    }
}
