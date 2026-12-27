package be.letecplus

import java.io.IOException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class BackupTest {
    private val stop = "stop:NNA1" to """{"name":"NAMUR Gare","lat":50.46,"lon":4.86,"stop":"NNA1"}"""
    private val line = "line:gr:tec:4" to """{"label":"4","mode":3,"directions":["MONT CHU"]}"""
    private val journey = """journey:["stop:NNA1","point:50.4,4.8"]""" to
        """{"from":{"name":"NAMUR Gare","lat":50.46,"lon":4.86,"stop":"NNA1"},"to":{"name":"Rue de l’Été","lat":50.4,"lon":4.8}}"""
    private val settings = mapOf("alighting_alerts" to false, "detailed_map" to true, "mobile_limit_mb" to 50)

    @Test fun favouritesAndSettingsSurviveTheTrip() {
        val backup = Backup(mapOf(stop, line, journey), settings)
        assertEquals(backup, Backup.decode(backup.encode()))
    }

    @Test fun unknownOrDamagedEntriesAreDropped() {
        val text = JSONObject()
            .put("format", 1)
            .put("favorites", JSONObject(mapOf(
                stop, "stop:" to stop.second, "stop:X" to "pas du json", "line:Y" to "{}", "autre:Z" to stop.second,
                "stop:LOIN" to """{"name":"Ailleurs","lat":120,"lon":4}""", "stop:N" to 3,
            )))
            .put("settings", JSONObject(mapOf(
                "alighting_alerts" to "oui", "mobile_limit_mb" to 9999, "automatic_progress" to true, "checked_at" to 1,
            )))
            .toString()
        assertEquals(Backup(mapOf(stop), mapOf("automatic_progress" to true)), Backup.decode(text))
    }

    @Test fun otherFilesAreRefused() {
        for (text in listOf("", "pas du json", "{}", """{"format":2,"favorites":{},"settings":{}}""", """{"format":1}""")) {
            assertThrows(IOException::class.java) { Backup.decode(text) }
        }
        assertTrue(Backup.decode("""{"format":1,"favorites":{},"settings":{}}""").isEmpty)
    }

    /** Android names the activity's preferences after the application id: the two apps do not use the same file. */
    @Test fun theActivityPreferencesFollowTheApplicationId() {
        assertEquals("MainActivity", Backup.activityPreferences("be.letecplus"))
        assertEquals("be.letecplus.MainActivity", Backup.activityPreferences("com.norlide.transit"))
    }
}
