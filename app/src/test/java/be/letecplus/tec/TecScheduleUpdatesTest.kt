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
import java.util.zip.ZipFile
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.tukaani.xz.LZMA2Options
import org.tukaani.xz.XZOutputStream

class TecScheduleUpdatesTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun mobileDownloadsUseStrictDecimalLimitAndRespectOptOut() {
        val tenMb = ScheduleMobileData.limitBytes(true, 10)
        assertTrue(canDownloadScheduleOnMobile(tenMb, 9_999_999))
        assertFalse(canDownloadScheduleOnMobile(tenMb, 10_000_000))
        assertFalse(canDownloadScheduleOnMobile(ScheduleMobileData.limitBytes(false, 200), 1))
        assertTrue(canDownloadScheduleOnMobile(ScheduleMobileData.limitBytes(true, 100), 99_999_999))
    }

    @Test fun downloadedBlocksAreKeptAsXzAndReadBack() {
        val published = mapOf("trip_id,stop_id\n" to xz("trip_id,stop_id\n"), "t1,A\n" to xz("t1,A\n"))
        val files = published.values.associateBy { content(it).hash }
        val byHash = published.entries.associate { (text, data) -> content(text.toByteArray()).hash to data }
        val updates = TecScheduleUpdates(folder.root) { url -> byHash.getValue(url.substringAfterLast('/').removeSuffix(".xz")).inputStream() }
        val header = Block(content("trip_id,stop_id\n".toByteArray()), published.getValue("trip_id,stop_id\n").size)
        val rows = Block(content("t1,A\n".toByteArray()), published.getValue("t1,A\n").size)
        val first = manifest(header, rows)

        val plan = updates.plan(first)
        assertEquals(listOf(header, rows), plan.blocks)
        for (step in plan.steps) assertTrue(updates.fetch("https://example.test", null, step))
        assertTrue(updates.plan(first).steps.isEmpty())
        // Stored byte for byte as downloaded: no recompression.
        val stored = File(folder.root, "schedule-blocks-v3").listFiles()!!.map { it.readBytes().toList() }.toSet()
        assertEquals(files.values.map { it.toList() }.toSet(), stored)
        assertEquals("trip_id,stop_id\nt1,A\n", updates.openTable(first, "stop_times.txt")!!.readBytes().decodeToString())
        val archive = folder.newFile("timetable.zip")
        updates.assemble(first, archive)
        assertEquals("trip_id,stop_id\nt1,A\n", stopTimes(archive))
    }

    @Test fun packIsSplitIntoBlockFiles() {
        val texts = listOf("h\n", "t1,A\n", "t2,B\n")
        val files = texts.map(::xz)
        val blocks = texts.zip(files) { text, data -> Block(content(text.toByteArray()), data.size) }
        val pack = folder.newFile("pack.xz").apply { writeBytes(files.reduce(ByteArray::plus)) }
        val updates = TecScheduleUpdates(folder.root)
        val manifest = manifest(*blocks.toTypedArray())
        updates.installPack(pack, manifest, listOf(blocks[0], blocks[2]))
        assertEquals(listOf(blocks[1]), updates.plan(manifest, verify = true).blocks)

        pack.writeBytes(files.reduce(ByteArray::plus) + byteArrayOf(0))
        assertThrows(IOException::class.java) { updates.installPack(pack, manifest, listOf(blocks[1])) }
    }

    @Test fun downloadNotMatchingTheCatalogueIsRejected() {
        val wrong = xz("t1,B\n")
        val updates = TecScheduleUpdates(folder.root) { wrong.inputStream() }
        val block = Block(content("t1,A\n".toByteArray()), wrong.size)
        assertThrows(IOException::class.java) { updates.fetch("https://example.test", null, Step.Full(block)) }
        assertEquals(listOf(block), updates.plan(manifest(block)).blocks)
    }

    @Test fun corruptCachedBlockIsDownloadedAgainAfterVerification() {
        val updates = TecScheduleUpdates(folder.root)
        val block = block("t1,A\n")
        val manifest = manifest(block)
        updates.store(block.raw, "t1,A\n".toByteArray())
        File(folder.root, "schedule-blocks-v3").listFiles()!!.single().writeBytes(byteArrayOf(1, 2, 3))
        assertTrue(updates.plan(manifest).steps.isEmpty())
        assertTrue(updates.plan(manifest, verify = true).steps.single() is Step.Full)
    }

    @Test fun patchChainRebuildsTheBlockAndStoresIt() {
        val oldText = "h\n1\n2\n3\n"
        val newText = "h\nx\ny\n2\n3\nz\n"
        val patchXz = xz("LETEC-PATCH 1\n=1\n-1\n+2\nx\ny\n=2\n+1\nz\n")
        val updates = TecScheduleUpdates(folder.root) { patchXz.inputStream() }
        val v1 = block(oldText)
        val v2 = block(newText, xzSize = 10_000)
        updates.store(v1.raw, oldText.toByteArray())
        val step = updates.plan(manifest(v2, patches = listOf(Patch(v1.raw.hash, v2.raw.hash, content(patchXz)))))
            .steps.single() as Step.Chain
        assertTrue(updates.fetch("https://example.test", null, step))
        assertEquals(newText, updates.openTable(manifest(v2), "stop_times.txt")!!.readBytes().decodeToString())
    }

    @Test fun appSeveralVersionsBehindFollowsThePatchChain() {
        val updates = TecScheduleUpdates(folder.root)
        val v1 = block("a\nb\nc\n")
        updates.store(v1.raw, "a\nb\nc\n".toByteArray())
        val v2 = block("a\nB\nc\n")
        val v3 = block("a\nB\nc\nd\n", xzSize = 10_000)
        val unrelated = patch(block("x\n"), block("y\n"))
        val manifest = manifest(v3, patches = listOf(patch(v2, v3), unrelated, patch(v1, v2)))

        val step = updates.plan(manifest).steps.single() as Step.Chain
        assertEquals(v1.raw.hash, step.base)
        assertEquals(listOf(v2.raw.hash, v3.raw.hash), step.patches.map(Patch::to))
    }

    @Test fun chainLargerThanTheBlockOrWithoutCachedBaseFallsBackToFullDownload() {
        val updates = TecScheduleUpdates(folder.root)
        val v1 = block("a\n")
        updates.store(v1.raw, "a\n".toByteArray())
        val small = block("b\n", xzSize = 10)
        assertTrue(updates.plan(manifest(small, patches = listOf(patch(v1, small, size = 50)))).steps.single() is Step.Full)
        val orphan = block("c\n", xzSize = 10_000)
        assertTrue(updates.plan(manifest(orphan, patches = listOf(patch(block("z\n"), orphan)))).steps.single() is Step.Full)
    }

    @Test fun patchFormatMatchesThePublisher() {
        val base = "h\n1\n2\n3\n".toByteArray()
        val patch = "LETEC-PATCH 1\n=1\n-1\n+2\nx\ny\n=2\n+1\nz\n".toByteArray()
        assertArrayEquals("h\nx\ny\n2\n3\nz\n".toByteArray(), TecScheduleUpdates.applyPatch(base, patch))
        assertArrayEquals(ByteArray(0), TecScheduleUpdates.applyPatch("a\n".toByteArray(), "LETEC-PATCH 1\n-1\n".toByteArray()))
        assertThrows(IOException::class.java) {
            TecScheduleUpdates.applyPatch(base, "LETEC-PATCH 1\n=1\n".toByteArray())
        }
        assertThrows(IOException::class.java) {
            TecScheduleUpdates.applyPatch(base, "LETEC-PATCH 1\n=9\n".toByteArray())
        }
    }

    /** Issue #23: counts large enough to overflow an Int must be refused as an IOException, not crash. */
    @Test fun hugeCountsInAPatchAreRefusedWithoutOverflow() {
        val base = "a\nb\nc\n".toByteArray()
        for (ops in listOf("=1\n=2147483647\n", "=1\n-2147483647\n", "+1\nx\n+2147483647\n")) {
            assertThrows(IOException::class.java) { TecScheduleUpdates.applyPatch(base, "LETEC-PATCH 1\n$ops".toByteArray()) }
        }
    }

    @Test fun patchChainWithAnOverflowingCountFallsBackToTheFullBlock() {
        val patchXz = xz("LETEC-PATCH 1\n=1\n=2147483647\n")
        val updates = TecScheduleUpdates(folder.root) { patchXz.inputStream() }
        val old = block("a\nb\nc\n")
        val target = block("a\nb\n", xzSize = 10_000)
        updates.store(old.raw, "a\nb\nc\n".toByteArray())
        val step = updates.plan(manifest(target, patches = listOf(Patch(old.raw.hash, target.raw.hash, content(patchXz)))))
            .steps.single() as Step.Chain
        assertFalse(updates.fetch("https://example.test", null, step))
    }

    /** Issue #22: a catalogue dated in the future would block every later update. */
    @Test fun catalogueDatedInTheFutureIsRefused() {
        val today = LocalDate.of(2026, 12, 2)
        val hash = "a".repeat(64)
        fun catalogue(published: LocalDate): ByteArray {
            val files = listOf("routes.txt", "stops.txt", "trips.txt", "stop_times.txt", "calendar_dates.txt")
                .joinToString(",") { """{"name":"$it","blocks":[{"sha256":"$hash","size":10,"xz":8}]}""" }
            return """{"version":2,"published":"$published","files":[$files]}""".toByteArray()
        }
        val updates = TecScheduleUpdates(folder.root)
        assertEquals(today, updates.parseManifest(catalogue(today), today).published)
        assertEquals(today.plusDays(2), updates.parseManifest(catalogue(today.plusDays(2)), today).published)
        assertThrows(IOException::class.java) { updates.parseManifest(catalogue(today.plusDays(3)), today) }
        assertThrows(IOException::class.java) { updates.parseManifest(catalogue(LocalDate.of(2099, 12, 31)), today) }
    }

    /** Issue #21: only a catalogue signed by the publication key is trusted. Fixture signed by server/schedule_v2. */
    @Test fun onlyACatalogueSignedByThePublicationKeyIsAccepted() {
        fun resource(name: String) = checkNotNull(javaClass.classLoader!!.getResourceAsStream("signature/$name")).readBytes()
        val signed = resource("manifest.signed.json")
        val testKey = ScheduleSigning.decodePublicKey(resource("public.txt").decodeToString())
        val today = LocalDate.of(2026, 12, 2)

        assertEquals(today, TecScheduleUpdates(folder.root, signingKey = testKey).parseSignedManifest(signed, today).published)
        // Signed by another key: the one built into the app did not sign this fixture.
        assertThrows(IOException::class.java) { TecScheduleUpdates(folder.root).parseSignedManifest(signed, today) }

        val envelope = org.json.JSONObject(signed.decodeToString())
        val manifest = java.util.Base64.getDecoder().decode(envelope.getString("manifest")).decodeToString()
        val forged = envelope.put("manifest", java.util.Base64.getEncoder()
            .encodeToString(manifest.replace("2026-12-02", "2026-12-01").toByteArray())).toString().toByteArray()
        val updates = TecScheduleUpdates(folder.root, signingKey = testKey)
        assertThrows(IOException::class.java) { updates.parseSignedManifest(forged, today) }
        // A bare manifest, or one whose signature field is missing or not base64, is refused too.
        assertThrows(IOException::class.java) { updates.parseSignedManifest(manifest.toByteArray(), today) }
        val unsigned = org.json.JSONObject(signed.decodeToString()).apply { remove("signature") }.toString().toByteArray()
        assertThrows(IOException::class.java) { updates.parseSignedManifest(unsigned, today) }
        val garbage = org.json.JSONObject(signed.decodeToString()).put("signature", "%%%").toString().toByteArray()
        assertThrows(IOException::class.java) { updates.parseSignedManifest(garbage, today) }
    }

    /** Fixture written by server/schedule_v2.make_patch: the app must rebuild exactly the same bytes. */
    @Test fun appliesPatchesProducedByThePublisher() {
        fun resource(name: String) = checkNotNull(javaClass.classLoader!!.getResourceAsStream("patch/$name")).readBytes()
        assertArrayEquals(resource("target.txt"), TecScheduleUpdates.applyPatch(resource("base.txt"), resource("patch.txt")))
    }

    private fun manifest(vararg blocks: Block, patches: List<Patch> = emptyList()) = Manifest(
        "test", LocalDate.of(2026, 11, 17), 512, listOf(Table("stop_times.txt", blocks.toList())), null, patches,
    )

    private fun block(text: String, xzSize: Int = 100) = Block(content(text.toByteArray()), xzSize)

    private fun patch(from: Block, to: Block, size: Int = 5) =
        Patch(from.raw.hash, to.raw.hash, content("${from.raw.hash}${to.raw.hash}".toByteArray()).copy(size = size))

    private fun content(bytes: ByteArray) = Content(
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) },
        bytes.size,
    )

    private fun xz(text: String) = ByteArrayOutputStream().also { buffer ->
        XZOutputStream(buffer, LZMA2Options(1)).use { it.write(text.toByteArray()) }
    }.toByteArray()

    private fun stopTimes(archive: File): String = ZipFile(archive).use { zip ->
        zip.getInputStream(zip.getEntry("stop_times.txt")).bufferedReader().use { it.readText() }
    }
}
