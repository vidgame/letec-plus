package be.letecplus.tec

import android.net.Network
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.security.GeneralSecurityException
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.PublicKey
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.time.LocalDate
import java.util.Base64
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.json.JSONObject
import org.tukaani.xz.LZMA2Options
import org.tukaani.xz.XZInputStream
import org.tukaani.xz.XZOutputStream

private const val MANIFEST_LIMIT = 2 * 1024 * 1024
internal const val SIGNED_MANIFEST = "manifest.signed.json"
// The signed file carries the manifest in base64 (4/3 of its size) plus the signature.
private const val SIGNED_MANIFEST_LIMIT = MANIFEST_LIMIT / 3 * 4 + 64 * 1024
private const val BLOCK_LIMIT = 32 * 1024 * 1024
private const val RAW_BLOCK_LIMIT = 32 * 1024 * 1024
private const val TOTAL_LIMIT = 256L * 1024 * 1024
private const val EXPANDED_LIMIT = 2L * 1024 * 1024 * 1024
private const val XZ_MEMORY_LIMIT_KIB = 16 * 1024
private val RETRY_DELAYS_MS = longArrayOf(2_000, 8_000, 20_000)
// Preset 2 keeps a 2 MiB dictionary: enough for one block, light on memory and fast to write.
private const val LOCAL_XZ_PRESET = 2
// Patches are published daily for 30 days; a longer chain is never worth following.
private const val MAX_CHAIN = 64
private val PATCH_HEADER = "LETEC-PATCH 1\n".toByteArray()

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

/**
 * The catalogue is trusted only when signed (ECDSA P-256, SHA-256) by the key of vidgame/letec-horaires: the
 * publication workflow holds the private key in the secret LETEC_SCHEDULE_SIGNING_KEY. Blocks, patches and packs
 * are then covered by the SHA-256 hashes listed in the signed manifest.
 */
internal object ScheduleSigning {
    private const val PUBLIC_KEY =
        "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEykRFmawXzMxu1fxAT1XYTgKV06WkD3LCgMIHABPDYJoOWIdxnBRQOemU8ZrqQrFPxegs6uTT6JRwlZSAL0TQdA=="

    val publicKey: PublicKey by lazy { decodePublicKey(PUBLIC_KEY) }

    fun decodePublicKey(base64: String): PublicKey =
        KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(Base64.getDecoder().decode(base64.trim())))

    /** The manifest bytes held by a signed catalogue file, once their signature by [key] is checked. */
    fun open(contents: ByteArray, key: PublicKey): ByteArray {
        val (manifest, signature) = try {
            val json = JSONObject(contents.toString(Charsets.UTF_8))
            Base64.getDecoder().decode(json.getString("manifest")) to Base64.getDecoder().decode(json.getString("signature"))
        } catch (error: Exception) {
            throw IOException("Catalogue GTFS signé illisible", error)
        }
        if (manifest.size > MANIFEST_LIMIT) throw IOException("Catalogue GTFS trop volumineux")
        val valid = try {
            Signature.getInstance("SHA256withECDSA").run {
                initVerify(key)
                update(manifest)
                verify(signature)
            }
        } catch (_: GeneralSecurityException) {
            false
        }
        if (!valid) throw IOException("Signature du catalogue GTFS invalide")
        return manifest
    }
}

/** [limit] is in bytes; 0 means mobile downloads are disabled. */
/**
 * True when [this] comes from the update thread being interrupted (its job was stopped) rather than from a failure:
 * the update must then stop instead of recording a failure or falling back to another download.
 */
internal fun Throwable.isInterruption(): Boolean = this is InterruptedException ||
    this is java.nio.channels.ClosedByInterruptException ||
    (this is java.io.InterruptedIOException && this !is java.net.SocketTimeoutException)

internal fun canDownloadScheduleOnMobile(limit: Long, bytes: Long) = bytes in 0 until limit

/**
 * Catalogue v2: each block is identified by the SHA-256 of its rows and published as xz. Line patches turn a block
 * of an earlier publication into a newer one; an app several publications behind follows a chain of them, and any
 * block without a usable chain is downloaded in full (or all at once through the snapshot).
 */
internal class TecScheduleUpdates(
    private val directory: File,
    /** Key that must have signed the catalogue; tests use their own. */
    private val signingKey: PublicKey? = null,
    /** Reads a published file instead of the network; used by tests and benchmarks. */
    private val source: ((url: String) -> InputStream)? = null,
) {
    // Blocks are kept exactly as downloaded (xz): no recompression, about a third of the size of gzip.
    private val blocks = File(directory, "schedule-blocks-v3")

    /** Called with the size of each downloaded piece, for progress reporting. */
    var transferred: (Long) -> Unit = {}

    class Manifest(
        val version: String,
        val published: LocalDate,
        val size: Int,
        val tables: List<Table>,
        val snapshot: Content?,
        val patches: List<Patch> = emptyList(),
        /** Every block file back to back, for downloads of most of the catalogue in one request. */
        val pack: Content? = null,
    ) {
        val blocks = tables.flatMap(Table::blocks).distinct()
    }
    class Table(val name: String, val blocks: List<Block>)
    data class Content(val hash: String, val size: Int)
    /** [raw] is the block's rows; [xzSize] the size of its full download. */
    data class Block(val raw: Content, val xzSize: Int)
    data class Patch(val from: String, val to: String, val file: Content)

    sealed class Step(val block: Block) {
        abstract val bytes: Long
        class Full(block: Block) : Step(block) {
            override val bytes get() = block.xzSize.toLong()
        }
        /** Applies [patches] in order to the cached block [base]. */
        class Chain(block: Block, val base: String, val patches: List<Patch>) : Step(block) {
            override val bytes get() = patches.sumOf { it.file.size.toLong() }
        }
    }
    class Plan(val steps: List<Step>) {
        val bytes = steps.sumOf(Step::bytes)
        val blocks = steps.map(Step::block)
    }

    fun manifest(base: String, network: Network): Manifest {
        val contents = tecGet("$base/$SIGNED_MANIFEST", "application/json", network = network, revalidate = true) { response, _ ->
            response.inputStream.use { it.readNBytesCompat(SIGNED_MANIFEST_LIMIT) }
        }
        return parseSignedManifest(contents)
    }

    /** A signed catalogue file (see [ScheduleSigning]): refused unless signed by the publication key. */
    fun parseSignedManifest(contents: ByteArray, today: LocalDate = LocalDate.now(tecZone)): Manifest =
        parseManifest(ScheduleSigning.open(contents, signingKey ?: ScheduleSigning.publicKey), today)

    fun parseManifest(contents: ByteArray, today: LocalDate = LocalDate.now(tecZone)): Manifest {
        val json = JSONObject(contents.toString(Charsets.UTF_8))
        if (json.getInt("version") != 2) throw IOException("Version du catalogue GTFS inconnue")
        val published = LocalDate.parse(json.getString("published"))
        // A future date would become the installed one and make every later publication look older.
        if (!isTrustedPublication(published, today)) throw IOException("Catalogue GTFS daté dans le futur")
        val files = json.getJSONArray("files")
        val names = mutableSetOf<String>()
        val mandatory = setOf("routes.txt", "stops.txt", "trips.txt", "stop_times.txt")
        val allowed = mandatory + setOf("calendar.txt", "calendar_dates.txt", "shapes.txt")
        var total = 0L
        var expandedTotal = 0L
        val known = mutableMapOf<String, Block>()
        val tables = List(files.length()) { index ->
            val table = files.getJSONObject(index)
            val name = table.getString("name")
            if (name !in allowed || !names.add(name)) throw IOException("Table GTFS invalide")
            val entries = table.getJSONArray("blocks")
            if (entries.length() == 0) throw IOException("Table GTFS vide")
            Table(name, List(entries.length()) { blockIndex ->
                val entry = entries.getJSONObject(blockIndex)
                val block = Block(entry.content(RAW_BLOCK_LIMIT.toLong()), entry.size("xz", BLOCK_LIMIT.toLong()))
                val previous = known.putIfAbsent(block.raw.hash, block)
                if (previous != null && previous != block) throw IOException("Bloc GTFS incohérent")
                total += block.xzSize
                expandedTotal += block.raw.size
                if (total > TOTAL_LIMIT) throw IOException("Catalogue GTFS trop volumineux")
                if (expandedTotal > EXPANDED_LIMIT) throw IOException("Catalogue GTFS décompressé trop volumineux")
                block
            })
        }
        if (!names.containsAll(mandatory) || ("calendar.txt" !in names && "calendar_dates.txt" !in names)) {
            throw IOException("Catalogue GTFS incomplet")
        }
        val snapshot = json.optJSONObject("snapshot")?.content(TOTAL_LIMIT)
        val patchEntries = json.optJSONArray("patches")
        val patches = List(patchEntries?.length() ?: 0) { index ->
            val entry = patchEntries!!.getJSONObject(index)
            val from = entry.getString("from")
            val to = entry.getString("to")
            if (!from.matches(CONTENT_HASH) || !to.matches(CONTENT_HASH)) throw IOException("Correctif GTFS invalide")
            Patch(from, to, entry.content(BLOCK_LIMIT.toLong()))
        }
        val pack = json.optJSONObject("pack")?.content(TOTAL_LIMIT)
        return Manifest(digest(contents), published, contents.size, tables, snapshot, patches, pack)
    }

    private fun JSONObject.content(limit: Long): Content {
        val hash = getString("sha256")
        if (!hash.matches(CONTENT_HASH)) throw IOException("Contenu GTFS invalide")
        return Content(hash, size("size", limit))
    }

    private fun JSONObject.size(key: String, limit: Long): Int {
        val size = getLong(key)
        if (size !in 1L..limit) throw IOException("Taille GTFS invalide")
        return size.toInt()
    }

    /**
     * What is missing locally, each block through its cheapest route: a patch chain or the full block.
     * Cached blocks were checked when saved; [verify] decodes them all again (after a failed import).
     */
    fun plan(manifest: Manifest, verify: Boolean = false): Plan {
        val buffer = ByteArray(64 * 1024)
        val missing = manifest.blocks.filterNot { block ->
            val file = blockFile(block.raw.hash)
            if (verify) isCached(file, block.raw, buffer) else file.isFile && file.length() > 0
        }
        if (missing.isEmpty()) return Plan(emptyList())
        val cached = blocks.list()?.mapNotNullTo(mutableSetOf()) { name ->
            name.removeSuffix(".xz").takeIf { name.endsWith(".xz") && it.matches(CONTENT_HASH) }
        }.orEmpty()
        val byTarget = manifest.patches.groupBy(Patch::to)
        return Plan(missing.map { block ->
            chain(block.raw.hash, cached, byTarget)
                ?.takeIf { (_, patches) -> patches.sumOf { it.file.size.toLong() } < block.xzSize }
                ?.let { (base, patches) -> Step.Chain(block, base, patches) }
                ?: Step.Full(block)
        })
    }

    /** Shortest patch chain from a cached block to [target], walking patches backwards. */
    private fun chain(target: String, cached: Set<String>, byTarget: Map<String, List<Patch>>): Pair<String, List<Patch>>? {
        val reachedBy = mutableMapOf<String, Patch>()
        var frontier = listOf(target)
        repeat(MAX_CHAIN) {
            val next = mutableListOf<String>()
            for (hash in frontier) for (patch in byTarget[hash].orEmpty()) {
                if (patch.from == target || patch.from in reachedBy) continue
                reachedBy[patch.from] = patch
                if (patch.from in cached) {
                    val steps = generateSequence(patch) { step -> step.to.takeIf { it != target }?.let(reachedBy::get) }
                    return patch.from to steps.toList()
                }
                next += patch.from
            }
            if (next.isEmpty()) return null
            frontier = next
        }
        return null
    }

    /** Runs [step]. A patch chain that fails leaves nothing behind and returns false: download the full block. */
    fun fetch(base: String, network: Network?, step: Step): Boolean = when (step) {
        is Step.Full -> {
            saveBlock(blockFile(step.block.raw.hash)) { partial ->
                downloadContent("$base/blocks/${step.block.raw.hash}.xz", "application/x-xz", network,
                    step.block.xzSize, null, partial)
                checkXz(partial, step.block.raw)
            }
            true
        }
        is Step.Chain -> try {
            var raw = readBlock(step.base)
            for (patch in step.patches) {
                val compressed = ByteArrayOutputStream()
                downloadContent("$base/patches/${patch.file.hash}.xz", "application/x-xz", network,
                    patch.file.size, patch.file.hash, null, compressed)
                val instructions = XZInputStream(compressed.toByteArray().inputStream(), XZ_MEMORY_LIMIT_KIB)
                    .use { it.readNBytesCompat(RAW_BLOCK_LIMIT * 2) }
                raw = applyPatch(raw, instructions)
                if (hex(sha256(raw)) != patch.to) throw IOException("Correctif GTFS incohérent")
            }
            store(step.block.raw, raw)
            true
        } catch (_: IOException) {
            false
        }
    }

    fun downloadPack(base: String, network: Network?, pack: Content, target: File) {
        downloadContent("$base/packs/${pack.hash}.xz", "application/x-xz", network, pack.size, pack.hash, target)
    }

    /**
     * Splits a downloaded pack into its block files and keeps the [needed] ones (each checked).
     * [checked] receives the raw size of each kept block once it has been decoded and verified.
     */
    fun installPack(pack: File, manifest: Manifest, needed: Collection<Block>, checked: (Long) -> Unit = {}) {
        val wanted = needed.mapTo(HashSet()) { it.raw.hash }
        val buffer = ByteArray(64 * 1024)
        pack.inputStream().buffered(256 * 1024).use { input ->
            for (block in manifest.blocks.distinctBy { it.raw.hash }) {
                if (block.raw.hash in wanted) {
                    saveBlock(blockFile(block.raw.hash)) { partial ->
                        partial.outputStream().buffered().use { output -> input.copyExactly(block.xzSize.toLong(), buffer, output) }
                        checkXz(partial, block.raw, buffer)
                    }
                    checked(block.raw.size.toLong())
                } else {
                    input.copyExactly(block.xzSize.toLong(), buffer, null)
                }
            }
            if (input.read() != -1) throw IOException("Paquet GTFS trop volumineux")
        }
    }

    private fun InputStream.copyExactly(size: Long, buffer: ByteArray, output: OutputStream?) {
        var remaining = size
        while (remaining > 0) {
            val count = read(buffer, 0, minOf(remaining, buffer.size.toLong()).toInt())
            if (count <= 0) throw IOException("Paquet GTFS tronqué")
            output?.write(buffer, 0, count)
            remaining -= count
        }
    }

    fun prune(manifest: Manifest) {
        val keep = manifest.blocks.mapTo(mutableSetOf()) { blockFile(it.raw.hash).name }
        blocks.listFiles()?.forEach { if (it.name !in keep) it.delete() }
        File(directory, "schedule-blocks-v1").deleteRecursively()
        File(directory, "schedule-blocks-v2").deleteRecursively()
    }

    /** A table's rows read straight from the cached blocks, or null when the catalogue has no such table. */
    fun openTable(manifest: Manifest, name: String): InputStream? {
        val table = manifest.tables.firstOrNull { it.name == name } ?: return null
        val files = table.blocks.map { blockFile(it.raw.hash) }.iterator()
        return java.io.SequenceInputStream(object : java.util.Enumeration<InputStream> {
            override fun hasMoreElements() = files.hasNext()
            override fun nextElement(): InputStream =
                XZInputStream(files.next().inputStream().buffered(64 * 1024), XZ_MEMORY_LIMIT_KIB)
        })
    }

    fun assemble(manifest: Manifest, archive: File) {
        var expanded = 0L
        val buffer = ByteArray(64 * 1024)
        ZipOutputStream(archive.outputStream().buffered()).use { zip ->
            zip.setLevel(1)
            for (table in manifest.tables) {
                zip.putNextEntry(ZipEntry(table.name))
                for (block in table.blocks) {
                    blockFile(block.raw.hash).inputStream().buffered().use { source ->
                        XZInputStream(source, XZ_MEMORY_LIMIT_KIB).use { input ->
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

    private fun isCached(file: File, content: Content, buffer: ByteArray): Boolean {
        if (!file.isFile) return false
        try {
            checkXz(file, content, buffer)
            return true
        } catch (_: IOException) {
            if (!file.delete() && file.exists()) throw IOException("Impossible de retirer un bloc GTFS corrompu")
            return false
        }
    }

    private fun readBlock(hash: String): ByteArray {
        val raw = blockFile(hash).inputStream().buffered().use { source ->
            XZInputStream(source, XZ_MEMORY_LIMIT_KIB).use { it.readNBytesCompat(RAW_BLOCK_LIMIT + 1) }
        }
        if (raw.size > RAW_BLOCK_LIMIT || hex(sha256(raw)) != hash) throw IOException("Bloc GTFS local invalide")
        return raw
    }

    /** Checks that an xz file holds exactly [content]. */
    private fun checkXz(file: File, content: Content, buffer: ByteArray = ByteArray(64 * 1024)) {
        file.inputStream().buffered().use { source ->
            XZInputStream(source, XZ_MEMORY_LIMIT_KIB).use { input ->
                input.copyVerified(content, buffer)
                if (input.read() != -1) throw IOException("Taille du contenu GTFS invalide")
            }
        }
    }

    /** Saves rows rebuilt locally (patched blocks); few per update, so a small, fast xz preset is enough. */
    internal fun store(content: Content, raw: ByteArray) {
        if (raw.size != content.size || hex(sha256(raw)) != content.hash) throw IOException("Bloc GTFS invalide")
        saveBlock(blockFile(content.hash)) { partial ->
            XZOutputStream(partial.outputStream().buffered(), LZMA2Options(LOCAL_XZ_PRESET)).use { it.write(raw) }
        }
    }

    private fun downloadContent(
        url: String, accept: String, network: Network?, size: Int, hash: String?, target: File?,
        memory: OutputStream? = null,
    ) {
        val local = source
        if (local != null) return local(url).use { copyDownload(it, size, hash, target, memory) }
        var attempt = 0
        while (true) {
            try {
                tecGet(url, accept, network = network, identityEncoding = true) { response, unchanged ->
                    val length = response.getHeaderFieldLong("Content-Length", -1)
                    if (unchanged || (length >= 0 && length != size.toLong())) {
                        throw IOException("Taille annoncée du contenu GTFS invalide")
                    }
                    (memory as? java.io.ByteArrayOutputStream)?.reset()
                    response.inputStream.use { input -> copyDownload(input, size, hash, target, memory) }
                }
                return
            } catch (error: TecHttpException) {
                // GitHub Pages sometimes answers 429 or 5xx under load: wait a little and try again. This runs on
                // a background thread; ScheduleUpdateJob interrupts it when the job is stopped, which ends the wait.
                if (attempt >= RETRY_DELAYS_MS.size || (error.status != 429 && error.status < 500)) throw error
                Thread.sleep(RETRY_DELAYS_MS[attempt++])
            }
        }
    }

    private fun copyDownload(input: InputStream, size: Int, hash: String?, target: File?, memory: OutputStream?) {
        (memory ?: checkNotNull(target).outputStream().buffered()).use { output ->
            val checksum = MessageDigest.getInstance("SHA-256")
            val buffer = ByteArray(64 * 1024)
            var remaining = size
            while (remaining > 0) {
                val count = input.read(buffer, 0, minOf(remaining, buffer.size))
                if (count <= 0) throw IOException("Contenu GTFS tronqué")
                checksum.update(buffer, 0, count)
                output.write(buffer, 0, count)
                remaining -= count
                transferred(count.toLong())
            }
            if (input.read() != -1) throw IOException("Contenu GTFS trop volumineux")
            if (hash != null && hex(checksum.digest()) != hash) throw IOException("Empreinte GTFS invalide")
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

    private fun blockFile(hash: String) = File(blocks, "$hash.xz")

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

    companion object {
        private val CONTENT_HASH = Regex("[a-f0-9]{64}")
        private fun sha256(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(bytes)
        private fun digest(bytes: ByteArray): String = hex(sha256(bytes))
        private fun hex(bytes: ByteArray): String = buildString(bytes.size * 2) {
            val digits = "0123456789abcdef"
            for (byte in bytes) {
                val value = byte.toInt() and 0xff
                append(digits[value ushr 4])
                append(digits[value and 0x0f])
            }
        }

        /**
         * Line patch: "=n" copies n base lines, "-n" skips n base lines, "+n" inserts the n following lines.
         * Every base line must be consumed.
         */
        internal fun applyPatch(base: ByteArray, patch: ByteArray): ByteArray {
            if (patch.size < PATCH_HEADER.size || !PATCH_HEADER.indices.all { patch[it] == PATCH_HEADER[it] }) {
                throw IOException("Correctif GTFS inconnu")
            }
            val baseLines = lineStarts(base, 0)
            val ops = lineStarts(patch, PATCH_HEADER.size)
            val output = ByteArrayOutputStream(base.size + patch.size)
            var position = 0
            var index = 0
            while (index < ops.size - 1) {
                val text = String(patch, ops[index], ops[index + 1] - ops[index], Charsets.US_ASCII).trimEnd('\n')
                index++
                val count = text.drop(1).toIntOrNull()?.takeIf { it >= 0 } ?: throw IOException("Correctif GTFS invalide")
                when (text.firstOrNull()) {
                    '=' -> {
                        // Compared without adding: a huge count must not wrap around to a negative index.
                        if (count > baseLines.size - 1 - position) throw IOException("Correctif GTFS hors du bloc")
                        if (count > 0) {
                            val start = baseLines[position]
                            output.write(base, start, baseLines[position + count] - start)
                        }
                        position += count
                    }
                    '-' -> {
                        // Compared without adding: a huge count must not wrap around to a negative index.
                        if (count > baseLines.size - 1 - position) throw IOException("Correctif GTFS hors du bloc")
                        position += count
                    }
                    '+' -> {
                        if (count > ops.size - 1 - index) throw IOException("Correctif GTFS tronqué")
                        if (count > 0) {
                            val start = ops[index]
                            output.write(patch, start, ops[index + count] - start)
                        }
                        index += count
                    }
                    else -> throw IOException("Opération de correctif GTFS inconnue")
                }
                if (output.size() > RAW_BLOCK_LIMIT) throw IOException("Bloc GTFS corrigé trop volumineux")
            }
            if (position != baseLines.size - 1) throw IOException("Correctif GTFS incomplet")
            return output.toByteArray()
        }

        /** Offsets where each line starts, followed by the end offset; a last line without newline counts too. */
        private fun lineStarts(data: ByteArray, from: Int): IntArray {
            val starts = ArrayList<Int>()
            var start = from
            for (i in from until data.size) {
                if (data[i] == '\n'.code.toByte()) {
                    starts += start
                    start = i + 1
                }
            }
            if (start < data.size) starts += start
            starts += data.size
            return starts.toIntArray()
        }
    }
}

private fun java.io.InputStream.readNBytesCompat(limit: Int): ByteArray {
    val output = java.io.ByteArrayOutputStream()
    copyLimitedTo(output, limit.toLong())
    return output.toByteArray()
}
