package be.letecplus.tec

import android.net.Network
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.time.LocalDate
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.json.JSONObject
import org.tukaani.xz.XZInputStream

private const val MANIFEST_LIMIT = 512 * 1024
private const val BLOCK_LIMIT = 32 * 1024 * 1024
private const val TOTAL_LIMIT = 256L * 1024 * 1024
private const val EXPANDED_LIMIT = 2L * 1024 * 1024 * 1024
private const val XZ_MEMORY_LIMIT_KIB = 16 * 1024

/** Schedule downloads over metered networks: off by default, then capped at a size the user picks. */
internal object ScheduleMobileData {
    const val ENABLED = "mobile_updates"
    const val LIMIT_MB = "mobile_limit_mb"
    const val DEFAULT_LIMIT_MB = 25
    val LIMITS_MB = listOf(10, 25, 50, 100, 200)

    fun limitBytes(enabled: Boolean, limitMb: Int): Long = if (enabled) limitMb.coerceAtLeast(1) * 1_000_000L else 0L

    fun limitBytes(preferences: android.content.SharedPreferences): Long = limitBytes(
        preferences.getBoolean(ENABLED, false),
        preferences.getInt(LIMIT_MB, DEFAULT_LIMIT_MB),
    )
}

/** [limit] is in bytes; 0 means mobile downloads are disabled. */
internal fun canDownloadScheduleOnMobile(limit: Long, bytes: Long) = bytes in 0 until limit

internal class TecScheduleUpdates(private val directory: File) {
    private val blocks = File(directory, "schedule-blocks-v1")

    class Manifest(
        val version: String,
        val published: LocalDate,
        val size: Int,
        val tables: List<Table>,
        val snapshot: Content?,
    ) {
        val blocks = tables.flatMap(Table::blocks).distinct()
    }
    class Table(val name: String, val blocks: List<Block>)
    data class Content(val hash: String, val size: Int)
    data class Block(val compressed: Content, val expanded: Content?)

    fun manifest(base: String, network: Network): Manifest {
        val contents = tecGet("$base/manifest.json", "application/json", network = network, revalidate = true) { response, _ ->
            response.inputStream.use { it.readNBytesCompat(MANIFEST_LIMIT) }
        }
        val json = JSONObject(contents.toString(Charsets.UTF_8))
        if (json.getInt("version") != 1) throw IOException("Version du catalogue GTFS inconnue")
        val published = LocalDate.parse(json.getString("published"))
        val files = json.getJSONArray("files")
        val names = mutableSetOf<String>()
        val mandatory = setOf("routes.txt", "stops.txt", "trips.txt", "stop_times.txt")
        val allowed = mandatory + setOf("calendar.txt", "calendar_dates.txt", "shapes.txt")
        var total = 0L
        var expandedTotal = 0L
        val knownBlocks = mutableMapOf<String, Block>()
        val expandedSizes = mutableMapOf<String, Int>()
        val tables = List(files.length()) { index ->
            val table = files.getJSONObject(index)
            val name = table.getString("name")
            if (name !in allowed || !names.add(name)) throw IOException("Table GTFS invalide")
            val entries = table.getJSONArray("blocks")
            if (entries.length() == 0) throw IOException("Table GTFS vide")
            Table(name, List(entries.length()) { blockIndex ->
                val entry = entries.getJSONObject(blockIndex)
                val compressed = entry.content(BLOCK_LIMIT.toLong())
                val expanded = entry.optJSONObject("expanded")?.content(Int.MAX_VALUE.toLong())
                val block = Block(compressed, expanded)
                val previous = knownBlocks.putIfAbsent(compressed.hash, block)
                if (previous != null && previous != block) throw IOException("Bloc GTFS incohérent")
                total += compressed.size
                if (total > TOTAL_LIMIT) throw IOException("Catalogue GTFS trop volumineux")
                if (expanded != null) {
                    val previousSize = expandedSizes.putIfAbsent(expanded.hash, expanded.size)
                    if (previousSize != null && previousSize != expanded.size) throw IOException("Taille GTFS incohérente")
                    expandedTotal += expanded.size
                    if (expandedTotal > EXPANDED_LIMIT) throw IOException("Catalogue GTFS décompressé trop volumineux")
                }
                block
            })
        }
        if (!names.containsAll(mandatory) || ("calendar.txt" !in names && "calendar_dates.txt" !in names)) {
            throw IOException("Catalogue GTFS incomplet")
        }
        val snapshot = json.optJSONObject("snapshot")?.content(TOTAL_LIMIT)
            ?.takeIf { tables.all { table -> table.blocks.all { it.expanded != null } } }
        return Manifest(digest(contents), published, contents.size, tables, snapshot)
    }

    private fun JSONObject.content(limit: Long): Content {
        val hash = getString("sha256")
        val size = getLong("size")
        if (!hash.matches(CONTENT_HASH) || size !in 1L..limit) throw IOException("Contenu GTFS invalide")
        return Content(hash, size.toInt())
    }

    fun missing(manifest: Manifest): List<Block> {
        val buffer = ByteArray(64 * 1024)
        return manifest.blocks.filterNot { block ->
            isCached(compressedFile(block), block.compressed, false, buffer) ||
                block.expanded?.let { isCached(expandedFile(it), it, true, buffer) } == true
        }
    }

    private fun isCached(file: File, content: Content, gzip: Boolean, buffer: ByteArray): Boolean {
        if (!file.isFile) return false
        try {
            file.inputStream().buffered().use { source ->
                val input = if (gzip) GZIPInputStream(source) else source
                input.use {
                    input.copyVerified(content, buffer)
                    if (input.read() != -1) throw IOException("Taille du contenu GTFS invalide")
                }
            }
            return true
        } catch (_: IOException) {
            if (!file.delete() && file.exists()) throw IOException("Impossible de retirer un bloc GTFS corrompu")
            return false
        }
    }

    fun prune(manifest: Manifest) {
        val keep = buildSet {
            for (block in manifest.blocks) {
                add(compressedFile(block).name)
                block.expanded?.let { add(expandedFile(it).name) }
            }
        }
        blocks.listFiles()?.forEach { if (it.name !in keep) it.delete() }
    }

    fun download(base: String, network: Network, block: Block) {
        val content = block.compressed
        saveBlock(compressedFile(block)) { partial ->
            downloadContent("$base/blocks/${content.hash}.gz", "application/gzip", network, content, partial)
        }
    }

    fun downloadSnapshot(base: String, network: Network, snapshot: Content, archive: File) {
        downloadContent("$base/snapshots/${snapshot.hash}.xz", "application/x-xz", network, snapshot, archive)
    }

    fun installSnapshot(source: InputStream, manifest: Manifest, missing: List<Block>) {
        val needed = missing.mapTo(mutableSetOf()) { checkNotNull(it.expanded) }
        val buffer = ByteArray(64 * 1024)
        XZInputStream(source, XZ_MEMORY_LIMIT_KIB).use { input ->
            for (table in manifest.tables) for (block in table.blocks) {
                val raw = checkNotNull(block.expanded)
                if (needed.remove(raw)) {
                    saveBlock(expandedFile(raw)) { partial ->
                        GZIPOutputStream(partial.outputStream().buffered(), buffer.size).use {
                            input.copyVerified(raw, buffer, it)
                        }
                    }
                } else {
                    input.copyVerified(raw, buffer)
                }
            }
            if (input.read() != -1) throw IOException("Instantané GTFS trop volumineux")
        }
    }

    private fun downloadContent(url: String, accept: String, network: Network, content: Content, target: File) {
        tecGet(url, accept, network = network, identityEncoding = true) { response, unchanged ->
            val length = response.getHeaderFieldLong("Content-Length", -1)
            if (unchanged || (length >= 0 && length != content.size.toLong())) {
                throw IOException("Taille annoncée du contenu GTFS invalide")
            }
            response.inputStream.use { input ->
                target.outputStream().buffered().use { output ->
                    input.copyVerified(content, ByteArray(64 * 1024), output)
                    if (input.read() != -1) throw IOException("Contenu GTFS trop volumineux")
                }
            }
        }
    }

    private fun saveBlock(target: File, write: (File) -> Unit) {
        blocks.mkdirs()
        val partial = File(blocks, "${target.name}.tmp")
        try {
            write(partial)
            if (!partial.renameTo(target)) throw IOException("Enregistrement du bloc GTFS impossible")
        } finally {
            partial.delete()
        }
    }

    private fun compressedFile(block: Block) = File(blocks, block.compressed.hash)

    private fun expandedFile(content: Content) = File(blocks, "${content.hash}.expanded.gz")

    fun assemble(manifest: Manifest, archive: File) {
        var expanded = 0L
        val buffer = ByteArray(64 * 1024)
        ZipOutputStream(archive.outputStream().buffered()).use { zip ->
            zip.setLevel(1)
            for (table in manifest.tables) {
                zip.putNextEntry(ZipEntry(table.name))
                for (block in table.blocks) {
                    val compressed = compressedFile(block)
                    val file = if (compressed.isFile) compressed else block.expanded?.let(::expandedFile) ?: compressed
                    file.inputStream().buffered().use { source ->
                        GZIPInputStream(source).use { input ->
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                expanded += count
                                if (expanded > EXPANDED_LIMIT) throw IOException("Archive GTFS décompressée trop volumineuse")
                                zip.write(buffer, 0, count)
                            }
                        }
                    }
                }
                zip.closeEntry()
            }
        }
    }

    private fun InputStream.copyVerified(content: Content, buffer: ByteArray, output: OutputStream? = null) {
        val checksum = MessageDigest.getInstance("SHA-256")
        var remaining = content.size
        while (remaining > 0) {
            val size = read(buffer, 0, minOf(remaining, buffer.size))
            if (size <= 0) throw IOException("Contenu GTFS tronqué")
            checksum.update(buffer, 0, size)
            output?.write(buffer, 0, size)
            remaining -= size
        }
        if (hex(checksum.digest()) != content.hash) throw IOException("Empreinte GTFS invalide")
    }

    private companion object {
        val CONTENT_HASH = Regex("[a-f0-9]{64}")
        fun digest(bytes: ByteArray): String = hex(MessageDigest.getInstance("SHA-256").digest(bytes))
        fun hex(bytes: ByteArray): String = buildString(bytes.size * 2) {
            val digits = "0123456789abcdef"
            for (byte in bytes) {
                val value = byte.toInt() and 0xff
                append(digits[value ushr 4])
                append(digits[value and 0x0f])
            }
        }
    }
}

private fun java.io.InputStream.readNBytesCompat(limit: Int): ByteArray {
    val output = java.io.ByteArrayOutputStream()
    copyLimitedTo(output, limit.toLong())
    return output.toByteArray()
}
