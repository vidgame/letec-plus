package be.letecplus

import java.io.IOException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Hostile update.json files: the APK address must stay on GitHub over HTTPS and every field within bounds. */
class AppUpdateJsonAttackTest {
    private val sha = "b".repeat(64)

    private fun json(url: String = "https://github.com/vidgame/letec-plus/releases/download/v0.3.1/a.apk",
                     edit: JSONObject.() -> Unit = {}) = JSONObject()
        .put("versionCode", 7).put("versionName", "0.3.1").put("url", url).put("sha256", sha).put("size", 1000)
        .apply(edit).toString()

    @Test fun hostConfusionTricksAreNotTrusted() {
        val tricks = listOf(
            "https://evil.example#@github.com/a.apk",
            "https://evil.example?@github.com/a.apk",
            "https://github.com@evil.example/a.apk",
            "https://github.com:443@evil.example/a.apk",
            "https://evil.example\\@github.com/a.apk",
            "https://github.com%2eevil.example/a.apk",
            "https://github.com./a.apk",
            "https://xn--github-6ya.com/a.apk",
            "https://gíthub.com/a.apk",
            "https://raw.githubusercontent.com/evil/repo/main/a.apk",
            "https://evil.github.io/a.apk",
            "https://127.0.0.1/a.apk",
            "https://[::1]/a.apk",
            "file:///sdcard/Download/a.apk",
            "content://evil.provider/a.apk",
            "ftp://github.com/a.apk",
            "jar:https://github.com/a.jar!/a.apk",
            "https://github.com:0/a.apk",
        )
        val accepted = tricks.filter(AppUpdates::isTrustedUrl)
        assertEquals(emptyList<String>(), accepted)
        for (url in tricks) assertThrows(url, IOException::class.java) { AppUpdates.parse(json(url)) }
    }

    @Test fun caseAndDefaultPortOfTheTrustedHostsAreAccepted() {
        assertTrue(AppUpdates.isTrustedUrl("HTTPS://GitHub.COM/vidgame/letec-plus/releases/download/v/a.apk"))
        assertTrue(AppUpdates.isTrustedUrl("https://github.com:443/vidgame/letec-plus/releases/download/v/a.apk"))
    }

    @Test fun anyGithubRepositoryIsAnAllowedSource() {
        // The host list cannot tell repositories apart: only the APK signature check stops another repository's APK.
        assertTrue(AppUpdates.isTrustedUrl("https://github.com/attacker/fake/releases/download/v1/letec.apk"))
    }

    @Test fun fieldsOutOfBoundsAreRejected() {
        val bad = listOf<JSONObject.() -> Unit>(
            { put("versionCode", -7) },
            { put("versionCode", "sept") },
            { put("versionCode", 1L shl 40) },
            { put("versionName", "") },
            { put("versionName", "x".repeat(41)) },
            { put("sha256", "B".repeat(63)) },
            { put("sha256", "g".repeat(64)) },
            { put("sha256", "../" + "a".repeat(61)) },
            { put("size", -1) },
            { put("size", 150L * 1024 * 1024 + 1) },
            { remove("url") },
            { remove("sha256") },
        )
        for (edit in bad) assertThrows(Exception::class.java) { AppUpdates.parse(json(edit = edit)) }
    }

    @Test fun notesAreTruncatedAndKeptAsPlainText() {
        val notes = "<a href=\"https://evil.example\">Installez ceci</a>‮" + "x".repeat(10_000)
        val release = AppUpdates.parse(json { put("notes", notes) })
        assertEquals(2000, release.notes.length)
        assertTrue(release.notes.startsWith("<a href="))
    }

    @Test fun malformedDocumentsAreRejected() {
        for (text in listOf("", "null", "[]", "{", "{\"versionCode\":7}", "\u0000")) {
            assertThrows(text, Exception::class.java) { AppUpdates.parse(text) }
        }
    }
}
