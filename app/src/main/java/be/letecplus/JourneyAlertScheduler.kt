package be.letecplus

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.net.Uri
import android.os.CancellationSignal
import android.os.SystemClock
import androidx.core.location.LocationManagerCompat
import be.letecplus.tec.JourneyPlace
import be.letecplus.tec.TecPoint
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import android.os.Build
import android.os.PersistableBundle
import android.util.Log
import be.letecplus.tec.JourneyAlert
import be.letecplus.tec.JourneyAlertSummary
import be.letecplus.tec.JourneyAlertStatus
import be.letecplus.tec.JourneyAlerts
import be.letecplus.tec.JourneyFollowCache
import be.letecplus.tec.JourneyFollowSnapshot
import be.letecplus.tec.TecMode
import be.letecplus.tec.TecRepository
import be.letecplus.tec.TecTripKey
import be.letecplus.tec.forAlert
import be.letecplus.tec.journeyAlertSummary
import be.letecplus.tec.nextTrigger
import be.letecplus.tec.tecZone
import be.letecplus.tec.usesTecRelay
import java.time.Instant
import java.time.LocalDate
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.abs
import kotlin.math.roundToLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Departure reminders for favourite journeys.
 *
 * An alarm fires at the chosen time and queues a job that needs a network connection: when the phone is offline,
 * Android runs the job as soon as a connection comes back. The job computes the recommended journey with live data,
 * shows the notification, then refreshes it until the vehicle leaves the boarding stop.
 */
internal const val EXTRA_JOURNEY_ALERT = "be.letecplus.extra.JOURNEY_ALERT"

internal object JourneyAlertScheduler {
    /** A reminder delayed longer than this by a missing connection is dropped instead of shown. */
    private const val LATE_LIMIT_SECONDS = 2 * 3600L
    /** Live tracking of one reminder stops after this long. */
    private const val TRACK_LIMIT_SECONDS = 90 * 60L
    private const val ACTION_ALARM = "be.letecplus.JOURNEY_ALERT"
    private const val ACTION_STOP = "be.letecplus.JOURNEY_ALERT_STOP"
    private const val KEY = "key"
    private const val REFRESH = "refresh"
    private const val TRIP_ID = "trip"
    private const val TRIP_DAY = "trip_day"
    private const val CHANNEL_ID = "journey_departure"

    fun scheduleAll(context: Context) {
        JourneyAlerts(context).all.forEach { schedule(context, it) }
    }

    fun schedule(context: Context, alert: JourneyAlert) {
        val alarms = context.getSystemService(AlarmManager::class.java)
        val next = alert.nextTrigger(ZonedDateTime.now(tecZone))
        if (next == null) {
            alarms.cancel(alarmIntent(context, alert.key))
            return
        }
        val at = next.toInstant().toEpochMilli()
        val intent = alarmIntent(context, alert.key)
        if (canScheduleExact(context)) {
            alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
        } else {
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
        }
    }

    fun cancel(context: Context, key: String) {
        context.getSystemService(AlarmManager::class.java).cancel(alarmIntent(context, key))
        context.getSystemService(JobScheduler::class.java).cancel(jobId(key))
        context.getSystemService(NotificationManager::class.java).cancel(notificationId(key))
    }

    fun canScheduleExact(context: Context) = Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
        context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()

    internal fun onAlarm(context: Context, key: String) {
        val alerts = JourneyAlerts(context)
        val alert = alerts[key] ?: return
        alerts.markTriggered(key, Instant.now().epochSecond)
        alerts.setStatus(key, JourneyAlertStatus.WAITING, Instant.now().epochSecond)
        if (alert.repeats) schedule(context, alert) else alerts.save(alert.copy(enabled = false))
        enqueue(context, key, refresh = false, trip = null, delayMillis = 0)
    }

    internal fun alertJourneyCache(context: Context, key: String) =
        JourneyFollowCache(context, "journey-alert-${notificationId(key).toUInt()}.bin")

    internal fun onStop(context: Context, key: String) {
        context.getSystemService(JobScheduler::class.java).cancel(jobId(key))
        context.getSystemService(NotificationManager::class.java).cancel(notificationId(key))
    }

    private fun enqueue(context: Context, key: String, refresh: Boolean, trip: TecTripKey?, delayMillis: Long) {
        val extras = PersistableBundle().apply {
            putString(KEY, key)
            putBoolean(REFRESH, refresh)
            trip?.let {
                putString(TRIP_ID, it.id)
                putLong(TRIP_DAY, it.day.toEpochDay())
            }
        }
        fun job(expedited: Boolean) = JobInfo.Builder(jobId(key), ComponentName(context, JourneyAlertJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPersisted(true)
            .setExtras(extras)
            .apply {
                // An ordinary job can be held for hours when Android deems the app rarely used; an expedited job
                // starts as soon as a connection is available.
                if (expedited && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setExpedited(true)
                else setMinimumLatency(delayMillis)
            }
            .build()
        val scheduler = context.getSystemService(JobScheduler::class.java)
        val expedited = delayMillis == 0L && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
        val accepted = expedited && runCatching { scheduler.schedule(job(true)) }.getOrNull() == JobScheduler.RESULT_SUCCESS
        if (!accepted) scheduler.schedule(job(false))
    }

    /** Runs one reminder update. Called from [JourneyAlertJob] once a connection is available. */
    internal suspend fun run(context: Context, extras: PersistableBundle) {
        val key = extras.getString(KEY) ?: return
        val alerts = JourneyAlerts(context)
        val alert = alerts[key] ?: return onStop(context, key)
        val now = Instant.now()
        val triggered = alerts.triggeredAt(key) ?: now.epochSecond
        val refresh = extras.getBoolean(REFRESH)
        val elapsed = now.epochSecond - triggered
        if (elapsed > if (refresh) TRACK_LIMIT_SECONDS else LATE_LIMIT_SECONDS) {
            if (!refresh) alerts.setStatus(key, JourneyAlertStatus.TOO_LATE, now.epochSecond)
            return
        }
        fun record(status: JourneyAlertStatus) {
            if (!refresh) alerts.setStatus(key, status, Instant.now().epochSecond)
        }
        val trip = extras.getString(TRIP_ID)?.let { TecTripKey(it, LocalDate.ofEpochDay(extras.getLong(TRIP_DAY))) }
        val notifier = DepartureNotifier(context)
        val repository = TecRepository.get(context)
        if (!withContext(Dispatchers.IO) { repository.schedule.hasJourneyCache() }) {
            record(if (notifier.showMessage(alert, context.getString(R.string.journey_alert_no_schedule)))
                JourneyAlertStatus.NO_SCHEDULE else JourneyAlertStatus.BLOCKED)
            return
        }
        withTimeoutOrNull(15_000) {
            coroutineScope {
                launch { repository.pollTrips() }
                // Positions refine estimates but cost a request; keep the anonymous quota for delays.
                if (usesTecRelay) launch { repository.pollVehicles(resumed = false) }
            }
        }
        val located = if (alert.fromCurrentLocation) currentPlace(context) else null
        val origin = located ?: alert.journey.from
        val departure = Instant.now()
        // withTimeout would throw a CancellationException, which the job rethrows without finishing: a search
        // that takes too long is reported as a failure instead.
        var timedOut = true
        val journeys = withTimeoutOrNull(30_000) {
            withContext(Dispatchers.IO) {
                val job = currentCoroutineContext()
                repository.schedule.journeys(origin, alert.journey.to, departure,
                    repository.tripUpdates.snapshot, repository.live.snapshot) { job.ensureActive() }
            }.also { timedOut = false }
        }
        if (timedOut) throw java.io.IOException("Calcul du trajet trop long")
        val originNote = when {
            located != null -> context.getString(R.string.journey_alert_from_here)
            alert.fromCurrentLocation -> context.getString(R.string.journey_alert_from_saved, alert.journey.from.name)
            else -> null
        }
        val chosen = journeys?.forAlert(trip)
        val summary = chosen?.let(::journeyAlertSummary)
        if (summary == null) {
            val shown = notifier.showMessage(alert,
                listOfNotNull(context.getString(R.string.journey_alert_no_service), originNote).joinToString("\n"))
            record(if (shown) JourneyAlertStatus.NO_SERVICE else JourneyAlertStatus.BLOCKED)
            return
        }
        // Tapping the notification opens this exact journey rather than a new search made a few minutes later.
        withContext(Dispatchers.IO) {
            alertJourneyCache(context, key).save(JourneyFollowSnapshot(requireNotNull(chosen), emptyList(), 0))
        }
        record(if (notifier.show(alert, summary, originNote)) JourneyAlertStatus.SHOWN else JourneyAlertStatus.BLOCKED)
        val untilDeparture = summary.departure - Instant.now().epochSecond
        if (untilDeparture > 30 && elapsed < TRACK_LIMIT_SECONDS) {
            val delay = if (untilDeparture > 20 * 60) 180_000L else 60_000L
            enqueue(context, key, refresh = true, trip = summary.tripKey, delayMillis = delay)
        }
    }

    private fun alarmIntent(context: Context, key: String): PendingIntent = PendingIntent.getBroadcast(
        context, 0,
        Intent(context, JourneyAlertReceiver::class.java).setAction(ACTION_ALARM).setData(keyUri(key)),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    internal fun stopIntent(context: Context, key: String): PendingIntent = PendingIntent.getBroadcast(
        context, 0,
        Intent(context, JourneyAlertReceiver::class.java).setAction(ACTION_STOP).setData(keyUri(key)),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun keyUri(key: String) = Uri.Builder().scheme("letec-alert").opaquePart(key).build()

    internal fun keyOf(intent: Intent): String? = intent.data?.schemeSpecificPart

    internal fun isAlarm(intent: Intent) = intent.action == ACTION_ALARM
    internal fun isStop(intent: Intent) = intent.action == ACTION_STOP

    private fun jobId(key: String) = "journey-alert:$key".hashCode()
    internal fun notificationId(key: String) = "journey-alert-notification:$key".hashCode().let { if (it in 0..10) it + 11 else it }

    internal fun channel(context: Context) = NotificationChannel(
        CHANNEL_ID, context.getString(R.string.journey_alert_channel), NotificationManager.IMPORTANCE_HIGH,
    ).apply {
        description = context.getString(R.string.journey_alert_channel_description)
        setShowBadge(false)
    }

    internal const val CHANNEL = CHANNEL_ID
}

internal class JourneyAlertReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val key = JourneyAlertScheduler.keyOf(intent)
        when {
            JourneyAlertScheduler.isAlarm(intent) -> key?.let { JourneyAlertScheduler.onAlarm(context, it) }
            JourneyAlertScheduler.isStop(intent) -> key?.let { JourneyAlertScheduler.onStop(context, it) }
            // Boot, update, clock or time zone change: alarms must be set again.
            intent.action in RESCHEDULE_ACTIONS -> JourneyAlertScheduler.scheduleAll(context)
        }
    }

    private companion object {
        val RESCHEDULE_ACTIONS = setOf(
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED, "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED",
        )
    }
}

internal class JourneyAlertJob : JobService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val running = ConcurrentHashMap<Int, Job>()

    override fun onStartJob(params: JobParameters): Boolean {
        running[params.jobId] = scope.launch {
            try {
                JourneyAlertScheduler.run(applicationContext, params.extras)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                Log.w("JourneyAlertJob", "Rappel de trajet impossible", error)
                params.extras.getString("key")?.takeIf { !params.extras.getBoolean("refresh") }?.let {
                    JourneyAlerts(applicationContext).setStatus(it, JourneyAlertStatus.FAILED, Instant.now().epochSecond)
                }
            }
            running.remove(params.jobId)
            jobFinished(params, false)
        }
        return true
    }

    // The job is stopped when the connection drops: run it again once it is back.
    override fun onStopJob(params: JobParameters): Boolean {
        running.remove(params.jobId)?.cancel()
        return true
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }
}

private class DepartureNotifier(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)
    private val hour = DateTimeFormatter.ofPattern("HH:mm").withZone(tecZone)

    fun show(alert: JourneyAlert, summary: JourneyAlertSummary, originNote: String? = null): Boolean {
        val vehicle = context.getString(if (summary.mode == TecMode.METRO) R.string.journey_alert_metro else R.string.journey_alert_bus)
        val title = context.getString(R.string.journey_alert_title, vehicle, summary.line, summary.stop, time(summary.departure))
        val delay = delayText(summary.departureDelay)
        val lines = mutableListOf<String>().apply {
            add(context.getString(R.string.journey_alert_stop, summary.stop))
            add(context.getString(R.string.journey_alert_line, vehicle, summary.line, summary.headsign))
            add(if (summary.departureDelay != null) {
                context.getString(R.string.journey_alert_live_departure, time(summary.departure), time(summary.scheduledDeparture))
            } else context.getString(R.string.journey_alert_planned_departure, time(summary.scheduledDeparture)))
            add(context.getString(R.string.journey_alert_delay, delay))
            add(if (summary.arrivalDelay != null) {
                context.getString(R.string.journey_alert_arrival, time(summary.arrival), time(summary.scheduledArrival))
            } else context.getString(R.string.journey_alert_planned_arrival, time(summary.scheduledArrival)))
            val walk = (summary.walkToStopSeconds / 60.0).roundToLong()
            if (walk > 0) add(context.getString(R.string.journey_alert_walk, walk))
            originNote?.let(::add)
            if (summary.transfers > 0) {
                add(context.resources.getQuantityString(R.plurals.journey_alert_transfers, summary.transfers, summary.transfers))
            }
        }
        val leave = time(summary.departure - summary.walkToStopSeconds)
        lines.add(0, context.getString(R.string.journey_alert_leave, leave))
        val short = context.getString(R.string.journey_alert_short, leave, delay, time(summary.arrival))
        return post(alert, title, short, lines.joinToString("\n"),
            timeoutSeconds = (summary.arrival - Instant.now().epochSecond + 15 * 60).coerceAtLeast(10 * 60))
    }

    fun showMessage(alert: JourneyAlert, message: String) =
        post(alert, alert.journey.title, message.substringBefore('\n'), message, timeoutSeconds = 30 * 60)

    @SuppressLint("MissingPermission")
    private fun post(alert: JourneyAlert, title: String, text: String, details: String, timeoutSeconds: Long): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return false
        if (!manager.areNotificationsEnabled()) return false
        manager.createNotificationChannel(JourneyAlertScheduler.channel(context))
        if (manager.getNotificationChannel(JourneyAlertScheduler.CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) {
            return false
        }
        val publicVersion = Notification.Builder(context, JourneyAlertScheduler.CHANNEL)
            .setSmallIcon(R.drawable.ic_journey_alert)
            .setContentTitle(context.getString(R.string.journey_alert_public))
            .build()
        val notification = Notification.Builder(context, JourneyAlertScheduler.CHANNEL)
            .setSmallIcon(R.drawable.ic_journey_alert)
            .setContentTitle(title)
            .setContentText(text)
            .setSubText(alert.journey.title)
            .setStyle(Notification.BigTextStyle().bigText(details))
            .setCategory(Notification.CATEGORY_REMINDER)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion)
            .setContentIntent(openJourneyIntent(context, alert.key))
            .addAction(Notification.Action.Builder(null, context.getString(R.string.journey_alert_stop_action),
                JourneyAlertScheduler.stopIntent(context, alert.key)).build())
            .setOnlyAlertOnce(true)
            .setShowWhen(true)
            .setTimeoutAfter(timeoutSeconds * 1000)
            .build()
        manager.notify(JourneyAlertScheduler.notificationId(alert.key), notification)
        return true
    }

    private fun openJourneyIntent(context: Context, key: String): PendingIntent = PendingIntent.getActivity(
        context, JourneyAlertScheduler.notificationId(key),
        Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(EXTRA_JOURNEY_ALERT, key),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun time(epochSecond: Long) = hour.format(Instant.ofEpochSecond(epochSecond))

    private fun delayText(seconds: Long?): String {
        if (seconds == null) return context.getString(R.string.journey_alert_delay_unknown)
        val minutes = (abs(seconds) / 60.0).roundToLong()
        return when {
            minutes == 0L -> context.getString(R.string.journey_alert_on_time)
            seconds > 0 -> context.getString(R.string.journey_alert_late, minutes)
            else -> context.getString(R.string.journey_alert_early, minutes)
        }
    }
}

/** The phone's location right now, or a recent fix; null without permission or without a usable fix. */
@SuppressLint("MissingPermission")
private suspend fun currentPlace(context: Context): JourneyPlace? {
    val fine = context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    val coarse = context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
    if (!fine && !coarse) return null
    val manager = context.getSystemService(LocationManager::class.java)
    if (!LocationManagerCompat.isLocationEnabled(manager)) return null
    val providers = manager.getProviders(true).filter { it != LocationManager.PASSIVE_PROVIDER }
    fun lastFix(maxAgeSeconds: Long) = providers.mapNotNull { runCatching { manager.getLastKnownLocation(it) }.getOrNull() }
        .filter { SystemClock.elapsedRealtimeNanos() - it.elapsedRealtimeNanos < maxAgeSeconds * 1_000_000_000L }
        .minByOrNull { it.accuracy }
    val fresh = lastFix(120) ?: if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val provider = when {
            LocationManager.FUSED_PROVIDER in providers -> LocationManager.FUSED_PROVIDER
            fine && LocationManager.GPS_PROVIDER in providers -> LocationManager.GPS_PROVIDER
            else -> providers.firstOrNull()
        }
        provider?.let {
            withTimeoutOrNull(15_000) {
                suspendCancellableCoroutine<Location?> { continuation ->
                    val cancel = CancellationSignal()
                    continuation.invokeOnCancellation { cancel.cancel() }
                    try {
                        manager.getCurrentLocation(it, cancel, context.mainExecutor) { fix -> continuation.resume(fix) }
                    } catch (_: SecurityException) {
                        continuation.resume(null)
                    }
                }
            }
        }
    } else null
    val fix = fresh ?: lastFix(600) ?: return null
    return JourneyPlace(context.getString(R.string.my_location), TecPoint(fix.latitude, fix.longitude))
}
