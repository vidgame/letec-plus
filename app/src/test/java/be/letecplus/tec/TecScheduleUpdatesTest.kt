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

    @Test fun snapshotInstallsMissingBlocksAndAssemblesTables() {
        val updates = TecScheduleUpdates(folder.root)
        val header = block("trip_id,stop_id\n")
        val rows = block("t1,A\n")
        val first = manifest(header, rows)

        assertEquals(listOf(header, rows), updates.plan(first).blocks)
        updates.installSnapshot(xz("trip_id,stop_id\nt1,A\n").inputStream(), first, listOf(header, rows))
        assertTrue(updates.plan(first).steps.isEmpty())
        val archive = folder.newFile("timetable.zip")
        updates.assemble(first, archive)
        assertEquals("trip_id,stop_id\nt1,A\n", stopTimes(archive))
    }

    @Test fun corruptSnapshotKeepsOnlyTheBlocksItHasVerified() {
        val updates = TecScheduleUpdates(folder.root)
        val first = block("t1,A\n")
        val second = block("t2,B\n")
        val manifest = manifest(first, second)

        assertThrows(IOException::class.java) {
            updates.installSnapshot(xz("t1,A\nt2,C\n").inputStream(), manifest, manifest.blocks)
        }
        assertEquals(listOf(second), updates.plan(manifest).blocks)
        updates.installSnapshot(xz("t1,A\nt2,B\n").inputStream(), manifest, listOf(second))
        assertTrue(updates.plan(manifest).steps.isEmpty())
    }

    @Test fun corruptCachedBlockIsDownloadedAgain() {
        val updates = TecScheduleUpdates(folder.root)
        val block = block("t1,A\n")
        val manifest = manifest(block)
        updates.installSnapshot(xz("t1,A\n").inputStream(), manifest, manifest.blocks)
        File(folder.root, "schedule-blocks-v2").listFiles()!!.single().writeBytes(byteArrayOf(1, 2, 3))
        assertTrue(updates.plan(manifest).steps.single() is Step.Full)
    }

    @Test fun appSeveralVersionsBehindFollowsThePatchChain() {
        val updates = TecScheduleUpdates(folder.root)
        val v1 = block("a\nb\nc\n")
        updates.installSnapshot(xz("a\nb\nc\n").inputStream(), manifest(v1), listOf(v1))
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
        updates.installSnapshot(xz("a\n").inputStream(), manifest(v1), listOf(v1))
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
