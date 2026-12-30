package be.letecplus

import android.content.Context
import be.letecplus.tec.ScheduleMobileData
import be.letecplus.tec.TecFavorites
import java.io.IOException
import org.json.JSONException
import org.json.JSONObject

/**
 * Favourites and settings, as handed from one installation to another: read directly from the former app
 * (AppTransition.kt) or through a file the user keeps. Only settings the user changed are in it. Departure reminders
 * are left out: they would ring in both apps.
 */
internal data class Backup(val favorites: Map<String, String>, val settings: Map<String, Any>) {
    val isEmpty get() = favorites.isEmpty() && settings.isEmpty()

    fun encode(): String = JSONObject()
        .put("format", FORMAT)
        .put("favorites", JSONObject(favorites))
        .put("settings", JSONObject(settings))
        .toString(2)

    /** Adds the favourites to those already here, and takes over the settings. */
    fun restore(context: Context) {
        TecFavorites(context).addAll(favorites)
        SETTINGS.forEach { setting ->
            val value = settings[setting.key] ?: return@forEach
            val edit = context.getSharedPreferences(setting.file(context), Context.MODE_PRIVATE).edit()
            if (value is Boolean) edit.putBoolean(setting.key, value) else edit.putInt(setting.key, value as Int)
            edit.apply()
        }
    }

    /** A setting carried over: its key, the preferences file it lives in, and the values accepted from outside. */
    private class Setting(val key: String, val file: (Context) -> String, val accepts: (Any?) -> Boolean = { it is Boolean })

    companion object {
        /** Largest text read, far above any real list of favourites. */
        const val MAX_BYTES = 1024 * 1024
        private const val FORMAT = 1
        private const val MAX_FAVORITES = 2000

        private val SETTINGS = listOf(
            Setting("alighting_alerts", { "journey_settings" }),
            Setting("automatic_progress", { "journey_settings" }),
            Setting(ScheduleMobileData.ENABLED, { "tec_schedule" }),
            Setting(ScheduleMobileData.LIMIT_MB, { "tec_schedule" }, { it in ScheduleMobileData.LIMITS_MB }),
            Setting("detailed_map", { activityPreferences(it.packageName) }),
            Setting(AppUpdates.AUTO, { "app_updates" }),
        )

        /**
         * The file behind MainActivity.getPreferences(). Android names it after the class, without the application id
         * when the class name starts with it: "MainActivity" in be.letecplus, the full class name in any other app.
         */
        fun activityPreferences(applicationId: String): String =
            MainActivity::class.java.name.removePrefix("$applicationId.")

        fun of(context: Context) = Backup(
            TecFavorites(context).stored(),
            SETTINGS.mapNotNull { setting ->
                val value = context.getSharedPreferences(setting.file(context), Context.MODE_PRIVATE).all[setting.key]
                if (value != null && setting.accepts(value)) setting.key to value else null
            }.toMap(),
        )

        /** Reads what [encode] wrote. Entries that are not favourites or known settings are dropped. */
        fun decode(text: String): Backup {
            try {
                val root = JSONObject(text)
                if (root.getInt("format") != FORMAT) throw IOException("Format de sauvegarde inconnu")
                val favorites = root.getJSONObject("favorites")
                val settings = root.getJSONObject("settings")
                return Backup(
                    favorites.keys().asSequence().take(MAX_FAVORITES).mapNotNull { key ->
                        val value = favorites.opt(key)
                        if (value is String && TecFavorites.isFavorite(key, value)) key to value else null
                    }.toMap(),
                    SETTINGS.mapNotNull { setting ->
                        settings.opt(setting.key)?.takeIf(setting.accepts)?.let { setting.key to it }
                    }.toMap(),
                )
            } catch (error: JSONException) {
                throw IOException("Sauvegarde illisible", error)
            }
        }
    }
}
