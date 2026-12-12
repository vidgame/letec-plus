package be.letecplus

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.util.Log
import be.letecplus.tec.ScheduleMobileData
import be.letecplus.tec.TecRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible

/** Checks the published timetable catalogue in the background and installs new versions. */
internal class ScheduleUpdateJob : JobService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var running: Job? = null

    override fun onStartJob(params: JobParameters): Boolean {
        running = scope.launch {
            val retry = try {
                // Interruptible so onStopJob ends a download retry wait instead of letting it run on.
                runInterruptible { TecRepository.get(applicationContext).refreshSchedule() }
                false
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                Log.w("ScheduleUpdateJob", "Mise à jour des horaires impossible", error)
                true
            }
            jobFinished(params, retry)
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        running?.cancel()
        return true
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        private const val JOB_ID = 0x7EC_5C4E
        private const val PERIOD_MILLIS = 6 * 60 * 60 * 1000L
        private const val FLEX_MILLIS = 2 * 60 * 60 * 1000L

        /** (Re)schedules the periodic check; the required network follows the mobile data setting. */
        fun schedule(context: Context) {
            val preferences = context.getSharedPreferences("tec_schedule", Context.MODE_PRIVATE)
            val network = if (ScheduleMobileData.limitBytes(preferences) > 0) JobInfo.NETWORK_TYPE_ANY
                else JobInfo.NETWORK_TYPE_UNMETERED
            val scheduler = context.getSystemService(JobScheduler::class.java)
            val current = scheduler.getPendingJob(JOB_ID)
            if (current != null && current.networkType == network && current.intervalMillis == PERIOD_MILLIS) return
            val job = JobInfo.Builder(JOB_ID, ComponentName(context, ScheduleUpdateJob::class.java))
                .setRequiredNetworkType(network)
                .setRequiresBatteryNotLow(true)
                .setPersisted(true)
                .setPeriodic(PERIOD_MILLIS, FLEX_MILLIS)
                .build()
            runCatching { scheduler.schedule(job) }
                .onFailure { Log.w("ScheduleUpdateJob", "Planification impossible", it) }
        }
    }
}
