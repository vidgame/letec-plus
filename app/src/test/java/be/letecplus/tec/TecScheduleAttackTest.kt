package be.letecplus.tec

import be.letecplus.tec.TecScheduleUpdates.Block
import be.letecplus.tec.TecScheduleUpdates.Content
import be.letecplus.tec.TecScheduleUpdates.Manifest
import be.letecplus.tec.TecScheduleUpdates.Patch
import be.letecplus.tec.TecScheduleUpdates.Step
import be.letecplus.tec.TecScheduleUpdates.Table
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.time.LocalDate
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.tukaani.xz.LZMA2Options
import org.tukaani.xz.XZOutputStream

/** Hostile timetable publications: tampered files and manifest fields the app must refuse. */
class TecScheduleAttackTest {
    @get:Rule val folder = TemporaryFolder()

    private val tables = mapOf(
        "routes.txt" to "route_id,route_short_name\nR1,1\n",
        "stops.txt" to "stop_id,stop_name,stop_lat,stop_lon\nS1,NAMUR Gare,50.46,4.86\n",
        "trips.txt" to "route_id,service_id,trip_id\nR1,C1,T1\n",
        "stop_times.txt" to "trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT1,08:00:00,08:00:00,S1,1\n",
        "calendar_dates.txt" to "service_id,date,exception_type\nC1,20261202,1\n",
    )

    /** A publication as an attacker would build it, files served by URL. */
    private class Publication(val manifest: ByteArray, val files: Map<String, ByteArray>)

    private fun publish(
        tables: Map<String, String>,
        published: String = LocalDate.now().toString(),
    ): Publication {
        val files = mutableMapOf<String, ByteArray>()
        val entries = JSONArray()
        for ((name, text) in tables) {
            val raw = text.toByteArray()
            val compressed = xz(raw)
            files["https://example.test/blocks/${sha(raw)}.xz"] = compressed
            entries.put(JSONObject().put("name", name).put("blocks", JSONArray().put(
                JSONObject().put("sha256", sha(raw)).put("size", raw.size).put("xz", compressed.size),
            )))
        }
        val json = JSONObject().put("version", 2).put("published", published).put("files", entries)
        return Publication(json.toString().toByteArray(), files)
    }

    // ---------- Integrity: tampering with files listed by the manifest ----------

    @Test fun blockReplacedOnTheServerIsRejectedAndNotKept() {
        val publication = publish(tables)
        val forged = publication.files.mapValues { (url, data) ->
            if (data === publication.files.values.first()) xz("route_id,route_short_name\nR1,666\n".toByteArray()) else data
        }
        val updates = TecScheduleUpdates(folder.root) { url -> forged.getValue(url).inputStream() }
        val manifest = updates.parseManifest(publication.manifest)
        val first = updates.plan(manifest).steps.first()
        assertThrows(IOException::class.java) { updates.fetch("https://example.test", null, first) }
        assertEquals(manifest.blocks.size, updates.plan(manifest).steps.size)
        assertTrue(File(folder.root, "schedule-blocks-v3").listFiles().orEmpty().isEmpty())
    }

    @Test fun blockWithTrailingDataIsRejected() {
        val raw = "t1,A\n".toByteArray()
        val served = xz(raw) + xz("t2,B\n".toByteArray())
        val block = Block(Content(sha(raw), raw.size), served.size)
        val updates = TecScheduleUpdates(folder.root) { served.inputStream() }
        assertThrows(IOException::class.java) { updates.fetch("https://example.test", null, Step.Full(block)) }
    }

    @Test fun xzNeedingMoreMemoryThanAllowedIsRejected() {
        val raw = "t1,A\n".toByteArray()
        val options = LZMA2Options(1).apply { dictSize = 64 * 1024 * 1024 }
        val served = ByteArrayOutputStream().also { out -> XZOutputStream(out, options).use { it.write(raw) } }.toByteArray()
        val block = Block(Content(sha(raw), raw.size), served.size)
        val updates = TecScheduleUpdates(folder.root) { served.inputStream() }
        assertThrows(IOException::class.java) { updates.fetch("https://example.test", null, Step.Full(block)) }
    }

    @Test fun tamperedPatchFallsBackToTheFullBlock() {
        val oldText = "h\n1\n"
        val newText = "h\n2\n"
        val genuine = xz("LETEC-PATCH 1\n=1\n-1\n+1\n2\n".toByteArray())
        val served = xz("LETEC-PATCH 1\n=1\n-1\n+1\n9\n".toByteArray())
        val updates = TecScheduleUpdates(folder.root) { served.inputStream() }
        val v1 = Block(Content(sha(oldText.toByteArray()), oldText.length), 100)
        val v2 = Block(Content(sha(newText.toByteArray()), newText.length), 10_000)
        updates.store(v1.raw, oldText.toByteArray())
        val manifest = Manifest("t", LocalDate.now(), 1, listOf(Table("stop_times.txt", listOf(v2))), null,
            listOf(Patch(v1.raw.hash, v2.raw.hash, Content(sha(genuine), genuine.size))))
        val step = updates.plan(manifest).steps.single()
        assertTrue(step is Step.Chain)
        assertFalse(updates.fetch("https://example.test", null, step))
    }

    @Test fun patchWhoseResultDiffersFromTheManifestIsRejected() {
        val oldText = "h\n1\n"
        val patch = xz("LETEC-PATCH 1\n=1\n-1\n+1\n9\n".toByteArray())
        val updates = TecScheduleUpdates(folder.root) { patch.inputStream() }
        val v1 = Block(Content(sha(oldText.toByteArray()), oldText.length), 100)
        val v2 = Block(Content(sha("h\n2\n".toByteArray()), 4), 10_000)
        updates.store(v1.raw, oldText.toByteArray())
        val manifest = Manifest("t", LocalDate.now(), 1, listOf(Table("stop_times.txt", listOf(v2))), null,
            listOf(Patch(v1.raw.hash, v2.raw.hash, Content(sha(patch), patch.size))))
        assertFalse(updates.fetch("https://example.test", null, updates.plan(manifest).steps.single()))
    }

    // ---------- Manifest fields used as file names or sizes ----------

    @Test fun pathTraversalThroughTheManifestIsRejected() {
        val updates = TecScheduleUpdates(folder.root)
        fun parse(json: String) = assertThrows(Exception::class.java) { updates.parseManifest(json.toByteArray()) }
        val good = publish(tables).manifest.decodeToString()
        val hash = sha(tables.getValue("routes.txt").toByteArray())
        parse(good.replace("\"routes.txt\"", "\"../../databases/routes.txt\""))
        parse(good.replace(hash, "../../../shared_prefs/app_updates"))
        parse(good.replace(hash, hash.uppercase()))
        parse(good.replace("\"version\":2", "\"version\":3"))
        val patch = JSONObject().put("from", "../x").put("to", hash).put("sha256", hash).put("size", 1)
        parse(JSONObject(good).put("patches", JSONArray().put(patch)).toString())
    }

    @Test fun announcedSizesOutsideTheLimitsAreRejected() {
        val updates = TecScheduleUpdates(folder.root)
        val good = publish(tables).manifest.decodeToString()
        for (size in listOf("0", "-1", "2147483648", "99999999999")) {
            val json = JSONObject(good)
            json.getJSONArray("files").getJSONObject(0).getJSONArray("blocks").getJSONObject(0).put("xz", size.toLong())
            assertThrows(IOException::class.java) { updates.parseManifest(json.toString().toByteArray()) }
        }
    }






    private fun xz(raw: ByteArray) = ByteArrayOutputStream().also { buffer ->
        XZOutputStream(buffer, LZMA2Options(1)).use { it.write(raw) }
    }.toByteArray()

    private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
