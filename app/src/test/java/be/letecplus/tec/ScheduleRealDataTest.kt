package be.letecplus.tec

import be.letecplus.tec.TecScheduleUpdates.Step
import java.io.File
import java.security.MessageDigest
import java.util.zip.ZipFile
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * Runs the app's update pipeline on two real successive publications and prints timings.
 *
 *     gradlew testDebugUnitTest --tests '*ScheduleRealDataTest*' -PletecPublications=<folder with a/ and b/>
 *
 * Each of a/ and b/ is an output folder of server/publish_schedule.py (b/ published with --previous a/).
 */
class ScheduleRealDataTest {
    @get:Rule val folder = TemporaryFolder()

    private val publications = System.getProperty("letec.publications").orEmpty()

    private fun source(name: String): (String) -> java.io.InputStream = { url ->
        File(publications, "$name/schedule/v2/${url.removePrefix("$BASE/")}").inputStream()
    }

    private fun manifest(updates: TecScheduleUpdates, name: String) =
        updates.parseManifest(File(publications, "$name/schedule/v2/manifest.json").readBytes())

    private inline fun <T> timed(label: String, block: () -> T): T {
        val start = System.nanoTime()
        return block().also { println("%-44s %8.2f s".format(label, (System.nanoTime() - start) / 1e9)) }
    }

    @Test fun firstInstallThenDailyPatches() {
        assumeTrue(publications.isNotEmpty())
        val cache = folder.newFolder("cache")
        val first = TecScheduleUpdates(cache, source("a"))
        val day1 = manifest(first, "a")
        val snapshot = checkNotNull(day1.snapshot)
        val archive = File(cache, "snapshot.xz")
        timed("Instantané : vérification du téléchargement") { first.downloadSnapshot(BASE, null, snapshot, archive) }
        timed("Instantané : décompression et import") {
            archive.inputStream().buffered().use { first.installSnapshot(it, day1, first.plan(day1).blocks) }
        }
        assertTrue(first.plan(day1).steps.isEmpty())
        val zip1 = File(cache, "day1.zip")
        timed("Assemblage de l'archive GTFS") { first.assemble(day1, zip1) }
        assertTables(day1, zip1)

        val next = TecScheduleUpdates(cache, source("b"))
        val day2 = manifest(next, "b")
        val plan = timed("Plan de mise à jour (vérifie le cache)") { next.plan(day2) }
        val chains = plan.steps.filterIsInstance<Step.Chain>()
        println("Mise à jour : ${chains.size} correctifs, ${plan.steps.size - chains.size} blocs complets, " +
            "%.3f Mo".format(plan.bytes / 1e6))
        assertTrue(chains.isNotEmpty())
        timed("Application des correctifs") {
            for (step in plan.steps) assertTrue(next.fetch(BASE, null, step))
        }
        assertTrue(next.plan(day2).steps.isEmpty())
        val zip2 = File(cache, "day2.zip")
        timed("Assemblage de l'archive GTFS") { next.assemble(day2, zip2) }
        assertTables(day2, zip2)
        next.prune(day2)
    }

    @Test fun everyBlockDownloadedInFull() {
        assumeTrue(publications.isNotEmpty())
        val updates = TecScheduleUpdates(folder.newFolder("full"), source("b"))
        val manifest = manifest(updates, "b")
        val plan = updates.plan(manifest)
        assertEquals(manifest.blocks.size, plan.steps.size)
        println("Blocs complets : ${plan.steps.size} blocs, %.1f Mo".format(plan.bytes / 1e6))
        timed("Décompression xz de tous les blocs") {
            for (step in plan.steps) assertTrue(updates.fetch(BASE, null, step))
        }
        assertTrue(updates.plan(manifest).steps.isEmpty())
    }

    private fun assertTables(manifest: TecScheduleUpdates.Manifest, archive: File) = ZipFile(archive).use { zip ->
        for (table in manifest.tables) {
            val digest = MessageDigest.getInstance("SHA-256")
            var expected = 0L
            for (block in table.blocks) expected += block.raw.size
            var size = 0L
            zip.getInputStream(zip.getEntry(table.name)).use { input ->
                val buffer = ByteArray(1 shl 16)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    digest.update(buffer, 0, count)
                    size += count
                }
            }
            assertEquals(table.name, expected, size)
        }
    }

    private companion object {
        const val BASE = "https://example.test/schedule/v2"
    }
}
