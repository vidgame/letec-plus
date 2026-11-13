package be.letecplus.tec

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.util.Log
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
    private val livePrefs = context.getSharedPreferences(
        if (usesTecRelay) "tec_live_relay" else "tec_live", Context.MODE_PRIVATE,
    )
    private val liveLock = Mutex()
    private val vehicles = Feed("positions", "vehicle-position", 2, TecSnapshot::parse, TecSnapshot::published)
    private val trips = Feed("trips", "trip-update", 8, TecTripUpdates::parse, TecTripUpdates::published)
    private val alerts = Feed("alerts", "alert", 8, TecAlerts::parse, TecAlerts::published, TEC_ALERT_CACHE_SECONDS)

    enum class LiveStatus { LOADING, AVAILABLE, UNAVAILABLE, LIMITED }
    data class Live<T>(
        val snapshot: T? = null, val status: LiveStatus = LiveStatus.LOADING, val refreshedAt: Instant? = null,
        val fromPublicFallback: Boolean = false,
    )

    val live get() = vehicles.live
    val tripUpdates get() = trips.live
    val serviceAlerts get() = alerts.live.snapshot?.takeIf {
        alerts.live.refreshedAt?.isAfter(Instant.now().minusSeconds(TEC_ALERT_CACHE_SECONDS.toLong())) == true
    }
    val usingPublicFallback get() = vehicles.live.fromPublicFallback

    fun refreshSchedule(): TecScheduleInfo? = schedule.refreshIfDue(::online)

    suspend fun pollVehicles(resumed: Boolean) = poll(vehicles, resumed)
    suspend fun pollTrips() = poll(trips)
    suspend fun pollAlerts() = poll(alerts)

    private suspend fun <T> poll(feed: Feed<T>, resumed: Boolean = false) = liveLock.withLock {
        withContext(Dispatchers.IO) { fetchIfDue(feed, resumed) }
    }

    private fun <T> fetchIfDue(feed: Feed<T>, resumed: Boolean) {
        val now = Instant.now()
        val request = feed.request
        val storedLimit = livePrefs.getLong("limited_until", 0)
        if (now.epochSecond < storedLimit) {
            feed.live = feed.live.copy(status = LiveStatus.LIMITED)
            return
        }
        val recent = if (usesTecRelay) emptyList() else livePrefs.getString("requests", "").orEmpty().split(',')
            .mapNotNull(String::toLongOrNull).filter { it > now.epochSecond - 86_400 }
        if (recent.size >= 80) {
            feed.live = feed.live.copy(status = LiveStatus.LIMITED)
            return
        }
        if (!online()) {
            feed.live = feed.live.copy(status = LiveStatus.UNAVAILABLE)
            return
        }
        val lastKey = "last_${feed.name}"
        if (now < request.serverRetryAt || (!resumed && now < request.retryAt) ||
            ((feed !== alerts || feed.live.snapshot != null) &&
                now.epochSecond - livePrefs.getLong(lastKey, 0) in 0 until feed.interval)
        ) return
        val edit = livePrefs.edit().putLong(lastKey, now.epochSecond)
        if (!usesTecRelay) edit.putString("requests", (recent + now.epochSecond).joinToString(","))
        val saved = edit.commit()
        if (!saved) {
            feed.live = feed.live.copy(status = LiveStatus.UNAVAILABLE)
            return
        }
        try {
            val url = tecLiveUrl(feed.endpoint)
            val etag = request.etag.takeIf {
                feed.live.snapshot?.let(feed.published)?.let { tecFresh(it, now) } == true
            }
            tecGet(url, "application/protobuf", etag = etag, revalidate = true) { response, unchanged ->
                val relaySource = response.getHeaderField("X-Letec-Source").takeIf { usesTecRelay }
                if (!unchanged) {
                    val bytes = ByteArrayOutputStream()
                    response.inputStream.use { it.copyLimitedTo(bytes, feed.maxMegabytes * 1024L * 1024) }
                    val snapshot = feed.decode(bytes.toByteArray())
                    if (feed.live.snapshot?.let(feed.published)?.isAfter(feed.published(snapshot)) != true) {
                        feed.live = Live(snapshot, LiveStatus.AVAILABLE, Instant.now(), relaySource == "public")
                        request.etag = response.getHeaderField("ETag")
                    }
                } else {
                    feed.live = feed.live.copy(
                        status = LiveStatus.AVAILABLE, refreshedAt = Instant.now(),
                        fromPublicFallback = relaySource?.let { it == "public" } ?: feed.live.fromPublicFallback,
                    )
                }
            }
            request.failures = 0
            request.retryAt = Instant.EPOCH
            request.serverRetryAt = Instant.EPOCH
        } catch (error: IOException) {
            val httpError = error as? TecHttpException
            if (usesTecRelay && httpError?.status == 429) {
                request.failures = 0
                request.retryAt = Instant.EPOCH
                request.serverRetryAt = httpError.retryAt ?: now.plusSeconds(30)
                livePrefs.edit().remove(lastKey).apply()
                feed.live = feed.live.copy(status = LiveStatus.LIMITED)
                return
            }
            request.failures = (request.failures + 1).coerceAtMost(4)
            request.retryAt = Instant.now().plusSeconds(30L shl request.failures)
            request.serverRetryAt = httpError?.retryAt ?: Instant.EPOCH
            val status = if (httpError?.status == 429 || (!usesTecRelay && httpError?.status == 403)) {
                val limit = maxOf(request.retryAt, httpError.retryAt ?: now.plusSeconds(900))
                livePrefs.edit().putLong("limited_until", limit.epochSecond).apply()
                LiveStatus.LIMITED
            } else {
                LiveStatus.UNAVAILABLE
            }
            feed.live = feed.live.copy(status = status)
            Log.w("TecRepository", "Flux TEC indisponible (${feed.name})", error)
        }
    }

    private fun online(): Boolean = connection.getNetworkCapabilities(connection.activeNetwork)
        ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true

    private class Feed<T>(
        val name: String,
        val endpoint: String,
        val maxMegabytes: Int,
        val decode: (ByteArray) -> T,
        val published: (T) -> Instant,
        val interval: Int = 30,
    ) {
        @Volatile var live = Live<T>()
        val request = RequestState()
    }

    private class RequestState {
        var etag: String? = null
        var retryAt: Instant = Instant.EPOCH
        var serverRetryAt: Instant = Instant.EPOCH
        var failures = 0
    }

    companion object {
        private var instance: TecRepository? = null

        @Synchronized
        fun get(context: Context): TecRepository =
            instance ?: TecRepository(context.applicationContext).also { instance = it }
    }
}
