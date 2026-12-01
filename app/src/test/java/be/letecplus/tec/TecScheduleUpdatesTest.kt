package be.letecplus.tec

import be.letecplus.tec.TecScheduleUpdates.Block
import be.letecplus.tec.TecScheduleUpdates.Content
import be.letecplus.tec.TecScheduleUpdates.Manifest
import be.letecplus.tec.TecScheduleUpdates.Table
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.time.LocalDate
import java.util.zip.GZIPOutputStream
import java.util.zip.ZipFile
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

    @Test fun snapshotReusesExistingBlocksAndSeedsTheNextDelta() {
        val updates = TecScheduleUpdates(folder.root)
        val header = "trip_id,stop_id\n"
        val oldRow = "t1,A\n"
        val newRow = "t1,B\n"
        val existing = block(header)
        val original = block(oldRow)
        val edited = block(newRow)
        val archive = folder.newFile("timetable.zip")
        val compressed = folder.newFolder("schedule-blocks-v1")
        val legacyHeader = File(compressed, existing.compressed.hash).apply { writeBytes(gzip(header)) }
        val first = manifest(existing, original)

        assertEquals(emptyList<Block>(), updates.missing(manifest(existing.copy(expanded = null))))
        assertEquals(listOf(original), updates.missing(first))
        updates.installSnapshot(xz(header + oldRow).inputStream(), first, listOf(original))
        assertTrue(legacyHeader.exists())
        assertEquals(emptyList<Block>(), updates.missing(first))
        updates.assemble(first, archive)
        assertEquals(header + oldRow, stopTimes(archive))

        val next = manifest(existing, edited)
        assertEquals(listOf(edited), updates.missing(next))
        File(compressed, edited.compressed.hash).writeBytes(gzip(newRow))
        assertEquals(emptyList<Block>(), updates.missing(next))
        updates.assemble(next, archive)
        assertEquals(header + newRow, stopTimes(archive))
    }

    @Test fun corruptSnapshotKeepsOnlyTheBlocksItHasVerified() {
        val updates = TecScheduleUpdates(folder.root)
        val first = block("t1,A\n")
        val second = block("t2,B\n")
        val manifest = manifest(first, second)

        assertThrows(IOException::class.java) {
            updates.installSnapshot(xz("t1,A\nt2,C\n").inputStream(), manifest, manifest.blocks)
        }
        assertEquals(listOf(second), updates.missing(manifest))
        updates.installSnapshot(xz("t1,A\nt2,B\n").inputStream(), manifest, listOf(second))
        assertEquals(emptyList<Block>(), updates.missing(manifest))
    }

    @Test fun corruptExpandedCacheIsDiscardedAndCanBeReplacedByAClassicBlock() {
        val updates = TecScheduleUpdates(folder.root)
        val row = "t1,A\n"
        val block = block(row)
        val manifest = manifest(block)
        updates.installSnapshot(xz(row).inputStream(), manifest, manifest.blocks)
        val cache = File(folder.root, "schedule-blocks-v1")
        cache.listFiles()!!.single().writeBytes(gzip("t1,B\n"))
        assertEquals(listOf(block), updates.missing(manifest))
        assertTrue(cache.listFiles()!!.isEmpty())

        File(cache, block.compressed.hash).writeBytes(gzip(row))
        assertEquals(emptyList<Block>(), updates.missing(manifest))
        val archive = folder.newFile("timetable.zip")
        updates.assemble(manifest, archive)
        assertEquals(row, stopTimes(archive))
    }

    private fun manifest(vararg blocks: Block) =
        Manifest("test", LocalDate.of(2026, 11, 17), 512, listOf(Table("stop_times.txt", blocks.toList())), null)

    private fun block(text: String) = Block(content(gzip(text)), content(text.toByteArray()))

    private fun content(bytes: ByteArray) = Content(
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) },
        bytes.size,
    )

    private fun gzip(text: String) = ByteArrayOutputStream().also { buffer ->
        GZIPOutputStream(buffer).use { it.write(text.toByteArray()) }
    }.toByteArray()

    private fun xz(text: String) = ByteArrayOutputStream().also { buffer ->
        XZOutputStream(buffer, LZMA2Options(1)).use { it.write(text.toByteArray()) }
    }.toByteArray()

    private fun stopTimes(archive: File): String = ZipFile(archive).use { zip ->
        zip.getInputStream(zip.getEntry("stop_times.txt")).bufferedReader().use { it.readText() }
    }
}
