package be.letecplus

import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdatesTest {
    private val sha = "a".repeat(64)

    private fun json(url: String = "https://github.com/vidgame/letec-plus/releases/download/v0.3.1/LETEC-plus-0.3.1.apk",
                     size: Long = 36_000_000, sha256: String = sha, code: Int = 7) =
        """{"versionCode":$code,"versionName":"0.3.1","url":"$url","sha256":"$sha256","size":$size,"notes":"Corrections"}"""

    @Test fun parsesAPublishedRelease() {
        val release = AppUpdates.parse(json())
        assertEquals(7, release.versionCode)
        assertEquals("0.3.1", release.versionName)
        assertEquals(36_000_000, release.size)
        assertEquals("Corrections", release.notes)
    }

    @Test fun theReplacedAppIsNamedByTheCallerNotByTheFile() {
        val successor = json().dropLast(1) + ""","appName":" Nouveau nom ","packageName":"evil.example"}"""
        val release = AppUpdates.parse(successor, "com.norlide.transit")
        assertEquals("com.norlide.transit", release.packageName)
        assertEquals("Nouveau nom", release.appName)
        assertEquals(BuildConfig.APPLICATION_ID, AppUpdates.parse(json()).packageName)
        assertEquals("", AppUpdates.parse(json()).appName)
    }

    @Test fun eachAppReadsItsOwnUpdateFile() {
        val file = BuildConfig.UPDATE_URL.substringAfterLast('/')
        when (BuildConfig.APPLICATION_ID) {
            // Installed copies of the former app read update.json: it can never describe another application id.
            "be.letecplus" -> {
                assertEquals("update.json", file)
                assertEquals("com.norlide.transit", BuildConfig.SUCCESSOR_ID)
                assertEquals("update-transit.json", BuildConfig.SUCCESSOR_URL.substringAfterLast('/'))
            }
            "com.norlide.transit" -> {
                assertEquals("update-transit.json", file)
                assertEquals("", BuildConfig.SUCCESSOR_ID)
            }
            else -> throw AssertionError("Identifiant inattendu : ${BuildConfig.APPLICATION_ID}")
        }
    }

    @Test fun onlyGithubOverHttpsIsTrusted() {
        assertTrue(AppUpdates.isTrustedUrl("https://github.com/vidgame/letec-plus/releases/latest/download/update.json"))
        assertTrue(AppUpdates.isTrustedUrl("https://objects.githubusercontent.com/github-production-release-asset/x"))
        assertFalse(AppUpdates.isTrustedUrl("http://github.com/vidgame/letec-plus/releases/download/a.apk"))
        assertFalse(AppUpdates.isTrustedUrl("https://github.com.evil.example/a.apk"))
        assertFalse(AppUpdates.isTrustedUrl("https://user@github.com/a.apk"))
        assertFalse(AppUpdates.isTrustedUrl("https://github.com:8443/a.apk"))
        assertFalse(AppUpdates.isTrustedUrl("not a url"))
    }

    @Test fun rejectsUntrustedOrMalformedReleases() {
        assertThrows(IOException::class.java) { AppUpdates.parse(json(url = "https://example.com/letec.apk")) }
        assertThrows(IOException::class.java) { AppUpdates.parse(json(sha256 = "xyz")) }
        assertThrows(IOException::class.java) { AppUpdates.parse(json(size = 0)) }
        assertThrows(IOException::class.java) { AppUpdates.parse(json(size = 500_000_000)) }
        assertThrows(IOException::class.java) { AppUpdates.parse(json(code = 0)) }
    }
}
