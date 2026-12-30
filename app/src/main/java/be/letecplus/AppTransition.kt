package be.letecplus

import android.app.AlertDialog
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import android.util.Log
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import be.letecplus.tec.copyLimitedTo
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The app moved from the application id be.letecplus to another one, which Android sees as a different app. The last
 * version of the former app (flavor "legacy") announces the new one and lets it read the favourites; the new app
 * (flavor "transit") offers to take them over. Both can also save and read them as a file.
 *
 * Belongs to [activity], and must be created with it: file pickers are registered before it starts.
 */
internal class AppTransition(private val activity: MainActivity) {
    private val preferences by lazy { activity.getSharedPreferences("app_transition", Context.MODE_PRIVATE) }
    private var dialog: AlertDialog? = null

    private val saveFile = activity.registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        if (uri != null) save(uri)
    }
    private val openFile = activity.registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) open(uri)
    }

    fun export() = saveFile.launch(activity.getString(R.string.backup_file_name))

    // Any type: file managers rarely know .json. The content is checked anyway.
    fun chooseFile() = openFile.launch(arrayOf("*/*"))

    private fun save(uri: Uri) {
        activity.lifecycleScope.launch {
            val saved = withContext(Dispatchers.IO) {
                runCatching {
                    val output = activity.contentResolver.openOutputStream(uri, "wt") ?: throw IOException("Fichier inaccessible")
                    output.use { it.write(Backup.of(activity).encode().toByteArray()) }
                }
            }
            toast(if (saved.isSuccess) R.string.backup_exported else R.string.backup_export_failed)
        }
    }

    private fun open(uri: Uri) {
        activity.lifecycleScope.launch {
            val backup = withContext(Dispatchers.IO) {
                runCatching {
                    val text = ByteArrayOutputStream()
                    val input = activity.contentResolver.openInputStream(uri) ?: throw IOException("Fichier inaccessible")
                    input.use { it.copyLimitedTo(text, Backup.MAX_BYTES.toLong()) }
                    Backup.decode(text.toString(Charsets.UTF_8.name()))
                }.getOrNull()
            }
            if (backup == null || backup.isEmpty) toast(R.string.backup_import_failed) else confirm(backup)
        }
    }

    /** At the first starts of the new app: offers the former app's favourites, once. */
    fun offerOnce() {
        if (preferences.getBoolean(OFFERED, false) || dialog?.isShowing == true || !predecessorInstalled(activity)) return
        readPredecessor { result ->
            preferences.edit().putBoolean(OFFERED, true).apply()
            if (result.getOrNull()?.isEmpty != true) showPredecessor(result)
        }
    }

    /** Asked for in the settings. */
    fun importFromPredecessor() = readPredecessor(::showPredecessor)

    private fun readPredecessor(done: (Result<Backup>) -> Unit) {
        activity.lifecycleScope.launch {
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val answer = activity.contentResolver.call(
                        Uri.parse("content://${TransferProvider.authority(BuildConfig.PREDECESSOR_ID)}"),
                        TransferProvider.EXPORT, null, null,
                    )
                    Backup.decode(answer?.getString(TransferProvider.EXPORT) ?: throw IOException("Réponse vide"))
                }.onFailure { Log.w("AppTransition", "Reprise directe impossible", it) }
            }
            if (!activity.isFinishing && dialog?.isShowing != true) done(result)
        }
    }

    private fun showPredecessor(result: Result<Backup>) {
        val name = predecessorName()
        val backup = result.getOrNull()
        when {
            // A version from before the change of name cannot hand its favourites over.
            backup == null -> message(activity.getString(R.string.predecessor_outdated, name))
            backup.isEmpty -> message(activity.getString(R.string.predecessor_empty, name))
            else -> confirm(backup, activity.getString(R.string.predecessor_reminders, name))
        }
    }

    private fun message(text: String) {
        dialog = AlertDialog.Builder(activity).setTitle(R.string.backup_section).setMessage(text)
            .setPositiveButton(R.string.tec_close, null).show()
    }

    private fun confirm(backup: Backup, note: String? = null) {
        val count = backup.favorites.size
        val found = if (count == 0) activity.getString(R.string.backup_no_favorites)
            else activity.resources.getQuantityString(R.plurals.backup_favorites, count, count)
        val text = listOfNotNull(activity.getString(R.string.backup_import_text, found), note).joinToString("\n\n")
        dialog = AlertDialog.Builder(activity).setTitle(R.string.backup_import_title).setMessage(text)
            .setPositiveButton(R.string.backup_import_confirm) { _, _ ->
                backup.restore(activity)
                ScheduleUpdateJob.schedule(activity)
                AppUpdateJob.schedule(activity)
                toast(R.string.backup_imported)
                // The map style, the settings page and the favourites all read their preferences when created.
                activity.recreate()
            }
            .setNegativeButton(R.string.tec_schedule_stale_later, null)
            .show()
    }

    fun close() {
        dialog?.dismiss()
        dialog = null
    }

    private fun toast(text: Int) = Toast.makeText(activity.applicationContext, text, Toast.LENGTH_LONG).show()

    private fun predecessorName(): String = activity.packageManager.run {
        getApplicationLabel(getApplicationInfo(BuildConfig.PREDECESSOR_ID, 0)).toString()
    }

    companion object {
        private const val OFFERED = "predecessor_offered"

        fun predecessorInstalled(context: Context) = installed(context, BuildConfig.PREDECESSOR_ID)
        fun successorInstalled(context: Context) = installed(context, BuildConfig.SUCCESSOR_ID)

        /** The app that replaces this one, once it is published; null before that, or when there is none. */
        fun successor(): AppRelease? = if (BuildConfig.SUCCESSOR_ID.isEmpty()) null else
            runCatching { AppUpdates.read(BuildConfig.SUCCESSOR_URL, BuildConfig.SUCCESSOR_ID) }.getOrNull()

        /** Opens the new app, or shows a notification that does when this app is not on screen. */
        fun openSuccessor(context: Context) {
            val launch = context.packageManager.getLaunchIntentForPackage(BuildConfig.SUCCESSOR_ID) ?: return
            val opened = AppUpdates.foreground && runCatching {
                context.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }.isSuccess
            if (!opened) AppUpdates.notify(context, context.getString(R.string.successor_ready_title),
                context.getString(R.string.successor_ready_text), launch)
        }

        private fun installed(context: Context, id: String) = id.isNotEmpty() && try {
            context.packageManager.getPackageInfo(id, 0)
            true
        } catch (_: PackageManager.NameNotFoundException) {
            false
        }
    }
}

/**
 * Hands the favourites of the former app to the new one, and to nobody else: the caller must be signed with the same
 * key. Checked here for each call, not with a manifest permission, which call() does not enforce. Declared in the
 * manifest of the "legacy" flavor only.
 */
internal class TransferProvider : ContentProvider() {
    override fun call(method: String, arg: String?, extras: Bundle?): Bundle? {
        val context = context ?: return null
        val caller = Binder.getCallingUid()
        if (context.packageManager.checkSignatures(caller, android.os.Process.myUid()) != PackageManager.SIGNATURE_MATCH) {
            throw SecurityException("Réservé à l’application qui remplace celle-ci")
        }
        if (method != EXPORT) return null
        return Bundle().apply { putString(EXPORT, Backup.of(context).encode()) }
    }

    override fun onCreate() = true
    override fun query(uri: Uri, projection: Array<String>?, selection: String?, args: Array<String>?, order: String?): Cursor? = null
    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, args: Array<String>?) = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<String>?) = 0

    companion object {
        const val EXPORT = "export"
        fun authority(applicationId: String) = "$applicationId.transfer"
    }
}
