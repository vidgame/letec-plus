package be.letecplus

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
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import be.letecplus.tec.copyLimitedTo
import org.json.JSONObject

/** A published version of an app, as described by its update file next to the APK in a GitHub release. */
internal data class AppRelease(
    val versionCode: Int,
    val versionName: String,
    val url: String,
    val sha256: String,
    val size: Long,
    val notes: String,
    /** The app this release installs: this one, or the one that replaces it (AppTransition.kt). Never read from the file. */
    val packageName: String = BuildConfig.APPLICATION_ID,
    val appName: String = "",
)

/**
 * Self-update from GitHub Releases. Trust comes from the APK signature: an update is installed only if it is
 * signed with the same certificate as the installed app (Android enforces it too), carries the expected package
 * name, a higher version code, and matches the size and SHA-256 published in the update file.
 */
internal object AppUpdates {
    private const val MAX_APK_BYTES = 150L * 1024 * 1024
    private const val MAX_JSON_BYTES = 64 * 1024
    private const val CHECK_INTERVAL_MS = 6 * 3600_000L
    private val TRUSTED_HOSTS = setOf(
        "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com",
    )
    private const val PREFS = "app_updates"
    const val AUTO = "auto_install"
    private const val CHECKED_AT = "checked_at"
    private const val SNOOZED = "snoozed_version"
    private const val SNOOZED_AT = "snoozed_at"
    const val CHANNEL = "app_updates"
    const val ACTION_STATUS = "be.letecplus.APP_UPDATE_STATUS"

    /** True while an activity of the app is visible: install confirmations may then be shown directly. */
    @Volatile var foreground = false

    fun preferences(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    fun autoInstall(context: Context) = preferences(context).getBoolean(AUTO, true)

    fun isTrustedUrl(url: String): Boolean = runCatching {
        val parsed = URL(url)
        parsed.protocol == "https" && parsed.userInfo == null && parsed.host.lowercase() in TRUSTED_HOSTS &&
            (parsed.port == -1 || parsed.port == 443)
    }.getOrDefault(false)

    fun parse(json: String, packageName: String = BuildConfig.APPLICATION_ID): AppRelease {
        val root = JSONObject(json)
        val release = AppRelease(
            versionCode = root.getInt("versionCode"),
            versionName = root.getString("versionName"),
            url = root.getString("url"),
            sha256 = root.getString("sha256").lowercase(),
            size = root.getLong("size"),
            notes = root.optString("notes"),
            packageName = packageName,
            appName = root.optString("appName").trim().take(40),
        )
        if (release.versionCode <= 0 || release.versionName.isBlank() || release.versionName.length > 40) {
            throw IOException("Version de mise à jour invalide")
        }
        if (!isTrustedUrl(release.url)) throw IOException("Adresse de mise à jour non autorisée")
        if (!release.sha256.matches(Regex("[0-9a-f]{64}"))) throw IOException("Empreinte de mise à jour invalide")
        if (release.size !in 1..MAX_APK_BYTES) throw IOException("Taille de mise à jour invalide")
        return release.copy(notes = release.notes.take(2000))
    }

    /** The newest release when it is newer than the installed app, or null. */
    fun check(installedVersionCode: Int = BuildConfig.VERSION_CODE): AppRelease? =
        read(BuildConfig.UPDATE_URL, BuildConfig.APPLICATION_ID).takeIf { it.versionCode > installedVersionCode }

    fun read(url: String, packageName: String): AppRelease {
        val body = java.io.ByteArrayOutputStream()
        open(url, "application/json") { input, _ -> input.copyLimitedTo(body, MAX_JSON_BYTES.toLong()) }
        return parse(body.toString(Charsets.UTF_8.name()), packageName)
    }

    fun shouldCheck(context: Context, now: Long = System.currentTimeMillis()): Boolean =
        now - preferences(context).getLong(CHECKED_AT, 0) !in 0 until CHECK_INTERVAL_MS

    fun checked(context: Context) {
        preferences(context).edit().putLong(CHECKED_AT, System.currentTimeMillis()).apply()
    }

    /** Forgets the last check, so that the next time the app comes to the front it checks and offers the update. */
    fun checkAgainOnResume(context: Context) {
        preferences(context).edit().remove(CHECKED_AT).apply()
    }

    /** The prompt for [release] was dismissed less than a day ago. */
    fun snoozed(context: Context, release: AppRelease): Boolean {
        val prefs = preferences(context)
        return prefs.getInt(SNOOZED, 0) == release.versionCode &&
            System.currentTimeMillis() - prefs.getLong(SNOOZED_AT, 0) in 0 until 86_400_000L
    }

    fun snooze(context: Context, release: AppRelease) {
        preferences(context).edit().putInt(SNOOZED, release.versionCode).putLong(SNOOZED_AT, System.currentTimeMillis()).apply()
    }

    private fun apkFile(context: Context, release: AppRelease) =
        File(File(context.noBackupFilesDir, "updates").apply { mkdirs() }, "${release.packageName}-${release.versionCode}.apk")

    /** Deletes downloaded APKs that are already installed (or older): they are no longer needed. */
    fun cleanup(context: Context) {
        val versionedApk = Regex("(.+)-(\\d+)\\.apk(\\.part)?")
        synchronized(downloadLock) {
            File(context.noBackupFilesDir, "updates").listFiles()?.forEach { file ->
                val name = versionedApk.matchEntire(file.name)?.groupValues
                val waiting = when (name?.get(1)) {
                    BuildConfig.APPLICATION_ID -> (name[2].toIntOrNull() ?: 0) > BuildConfig.VERSION_CODE
                    BuildConfig.SUCCESSOR_ID -> !AppTransition.successorInstalled(context)
                    else -> false
                }
                if (!waiting) file.delete()
            }
        }
    }

    /** Held while an APK is downloaded: the background job and the activity share the same files. */
    private val downloadLock = Any()

    /**
     * Downloads (or reuses) the APK of [release] and checks it completely. Only one download runs at a time; a
     * caller that waited for another one reuses its checked APK.
     */
    fun download(context: Context, release: AppRelease, progress: (Long, Long) -> Unit = { _, _ -> }): File =
        synchronized(downloadLock) { downloadLocked(context, release, progress) }

    private fun downloadLocked(context: Context, release: AppRelease, progress: (Long, Long) -> Unit): File {
        val target = apkFile(context, release)
        if (target.isFile && runCatching { verify(context, target, release) }.isSuccess) return target
        target.parentFile?.listFiles()?.forEach { it.delete() }
        val partial = File(target.path + ".part")
        try {
            open(release.url, "application/vnd.android.package-archive") { input, length ->
                if (length >= 0 && length != release.size) throw IOException("Taille annoncée de la mise à jour invalide")
                partial.outputStream().buffered().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var done = 0L
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        done += count
                        if (done > release.size) throw IOException("Mise à jour trop volumineuse")
                        output.write(buffer, 0, count)
                        progress(done, release.size)
                    }
                }
            }
            if (!partial.renameTo(target)) throw IOException("Enregistrement de la mise à jour impossible")
            verify(context, target, release)
            return target
        } catch (error: Exception) {
            partial.delete()
            target.delete()
            throw error
        }
    }

    /** Size, SHA-256, package name, version and signing certificate of a downloaded APK. */
    fun verify(context: Context, apk: File, release: AppRelease) {
        if (apk.length() != release.size) throw IOException("Taille de la mise à jour invalide")
        val digest = MessageDigest.getInstance("SHA-256")
        apk.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        if (digest.digest().joinToString("") { "%02x".format(it) } != release.sha256) {
            throw IOException("Empreinte de la mise à jour invalide")
        }
        val pm = context.packageManager
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else @Suppress("DEPRECATION") PackageManager.GET_SIGNATURES
        val archive = pm.getPackageArchiveInfo(apk.path, flags) ?: throw IOException("Mise à jour illisible")
        if (archive.packageName != release.packageName) throw IOException("Le fichier est celui d’une autre application")
        if (archive.longVersionCodeCompat() != release.versionCode.toLong() ||
            (release.packageName == context.packageName && archive.longVersionCodeCompat() <= BuildConfig.VERSION_CODE)
        ) throw IOException("Version de la mise à jour inattendue")
        val installed = pm.getPackageInfo(context.packageName, flags)
        if (!sameSigner(installed, archive)) {
            throw IOException("La mise à jour n’est pas signée par la clé de l’application installée")
        }
    }

    private fun PackageInfo.longVersionCodeCompat(): Long =
        if (Build.VERSION.SDK_INT >= 28) longVersionCode else @Suppress("DEPRECATION") versionCode.toLong()

    @Suppress("DEPRECATION")
    private fun sameSigner(installed: PackageInfo, update: PackageInfo): Boolean {
        if (Build.VERSION.SDK_INT >= 28) {
            val current = installed.signingInfo ?: return false
            val next = update.signingInfo ?: return false
            if (current.hasMultipleSigners() || next.hasMultipleSigners()) {
                return current.apkContentsSigners.toSet() == next.apkContentsSigners.toSet()
            }
            // A rotated key keeps the previous certificate in its signing history.
            return next.signingCertificateHistory.orEmpty().any { it in current.apkContentsSigners }
        }
        // Before Android 9 the archive's signatures may be unavailable: the installer still refuses another key.
        val incoming = update.signatures.orEmpty().toSet()
        return incoming.isEmpty() || incoming == installed.signatures.orEmpty().toSet()
    }

    /** Android requires the user to allow this app to install apps once ("unknown sources"). */
    fun canInstall(context: Context) = context.packageManager.canRequestPackageInstalls()

    fun installPermissionIntent(context: Context) =
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))

    /**
     * Hands the APK to Android. After a first update installed by the app itself, Android 12+ may install the
     * next ones without asking; otherwise [AppUpdateReceiver] shows Android's confirmation.
     */
    fun install(context: Context, apk: File, packageName: String = context.packageName) {
        val installer = context.packageManager.packageInstaller
        // A confirmation the user never answered leaves its session open: drop it rather than pile up a new one.
        installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(packageName)
            setSize(apk.length())
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("app.apk", 0, apk.length()).use { output ->
                    apk.inputStream().use { it.copyTo(output, 64 * 1024) }
                    session.fsync(output)
                }
                val status = Intent(context, AppUpdateReceiver::class.java).setAction(ACTION_STATUS)
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
                session.commit(PendingIntent.getBroadcast(context, id, status, flags).intentSender)
            }
        } catch (error: Exception) {
            installer.abandonSession(id)
            throw error
        }
    }

    /** Opens [url], following GitHub's redirects only to trusted HTTPS hosts. */
    private fun <T> open(url: String, accept: String, read: (InputStream, Long) -> T): T {
        var address = url
        repeat(5) {
            if (!isTrustedUrl(address)) throw IOException("Adresse de mise à jour non autorisée")
            val connection = URL(address).openConnection() as HttpURLConnection
            try {
                connection.instanceFollowRedirects = false
                connection.connectTimeout = 15_000
                connection.readTimeout = 30_000
                connection.setRequestProperty("Accept", accept)
                connection.setRequestProperty("User-Agent", "${BuildConfig.APPLICATION_ID}/${BuildConfig.VERSION_NAME}")
                when (val code = connection.responseCode) {
                    in 300..399 -> {
                        val location = connection.getHeaderField("Location") ?: throw IOException("Redirection invalide")
                        address = URL(URL(address), location).toString()
                    }
                    in 200..299 -> return connection.inputStream.use { read(it, connection.contentLengthLong) }
                    else -> throw IOException("Mise à jour indisponible (HTTP $code)")
                }
            } finally {
                connection.disconnect()
            }
        }
        throw IOException("Trop de redirections")
    }

    fun channel(context: Context) {
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.app_update_channel), NotificationManager.IMPORTANCE_DEFAULT),
        )
    }

    fun notify(context: Context, title: String, text: String, intent: Intent?) {
        channel(context)
        val content = intent?.let {
            PendingIntent.getActivity(context, 7, it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }
        val notification = Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setAutoCancel(true)
            .apply { if (content != null) setContentIntent(content) }
            .build()
        runCatching { context.getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification) }
    }

    private const val NOTIFICATION_ID = 0x7EC_0A11
}

/** Result of an installation session: shows Android's confirmation when it is needed. */
internal class AppUpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != AppUpdates.ACTION_STATUS) return
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                val shown = AppUpdates.foreground && runCatching {
                    context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }.isSuccess
                if (!shown) AppUpdates.notify(context, context.getString(R.string.app_update_ready_title),
                    context.getString(R.string.app_update_ready_text), confirm)
            }
            PackageInstaller.STATUS_SUCCESS ->
                if (intent.getStringExtra(PackageInstaller.EXTRA_PACKAGE_NAME) == BuildConfig.SUCCESSOR_ID) AppTransition.openSuccessor(context)
            // The user declined Android's confirmation: a choice, not a failure. The update is offered again later.
            PackageInstaller.STATUS_FAILURE_ABORTED -> Log.i("AppUpdates", "Installation annulée par l’utilisateur")
            else -> {
                val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE).orEmpty()
                Log.w("AppUpdates", "Installation refusée : $message")
                AppUpdates.notify(context, context.getString(R.string.app_update_failed_title),
                    context.getString(R.string.app_update_failed_text), null)
            }
        }
    }
}

/** Daily check on an unmetered network; downloads and installs new versions when automatic updates are on. */
internal class AppUpdateJob : JobService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var running: Job? = null

    override fun onStartJob(params: JobParameters): Boolean {
        running = scope.launch {
            val retry = try {
                val release = AppUpdates.check()
                AppUpdates.checked(applicationContext)
                if (release != null && AppUpdates.autoInstall(applicationContext)) {
                    val apk = AppUpdates.download(applicationContext, release)
                    // Never replace the app under the user's fingers: the next launch offers the update instead.
                    if (AppUpdates.foreground) AppUpdates.checkAgainOnResume(applicationContext)
                    else if (AppUpdates.canInstall(applicationContext)) AppUpdates.install(applicationContext, apk)
                    else AppUpdates.notify(applicationContext, getString(R.string.app_update_available_title, getString(R.string.app_name), release.versionName),
                        getString(R.string.app_update_permission_text), AppUpdates.installPermissionIntent(applicationContext))
                }
                false
            } catch (error: Exception) {
                Log.w("AppUpdateJob", "Vérification de mise à jour impossible", error)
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
        private const val JOB_ID = 0x7EC_0A12

        fun schedule(context: Context) {
            val scheduler = context.getSystemService(JobScheduler::class.java)
            if (!AppUpdates.autoInstall(context)) return scheduler.cancel(JOB_ID)
            if (scheduler.getPendingJob(JOB_ID) != null) return
            val job = JobInfo.Builder(JOB_ID, ComponentName(context, AppUpdateJob::class.java))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_UNMETERED)
                .setRequiresBatteryNotLow(true)
                .setPersisted(true)
                .setPeriodic(24 * 3600_000L, 6 * 3600_000L)
                .build()
            runCatching { scheduler.schedule(job) }.onFailure { Log.w("AppUpdateJob", "Planification impossible", it) }
        }
    }
}
