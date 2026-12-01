package be.letecplus.tec

import android.net.Network
import be.letecplus.BuildConfig
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException

internal const val TEC_SOURCE_PAGE = "https://data.belgianmobility.io/fr/data.html?agency=tec"
internal const val TEC_STATIC_URL =
    "https://opendata-discovery-gtfs-static.api.production.belgianmobility.io/api/gtfs/feed/tec/static"
private const val PUBLIC_HOST = "api-management-discovery-production.azure-api.net"
private val apiBaseUrl = BuildConfig.LETEC_API_BASE_URL
internal val usesTecRelay = apiBaseUrl.isNotEmpty()
internal const val tecScheduleUpdateUrl = "https://vidgame.github.io/letec-horaires/schedule/v2"

internal fun tecLiveUrl(endpoint: String): String = if (usesTecRelay) {
    "$apiBaseUrl/v1/tec/$endpoint"
} else {
    "https://$PUBLIC_HOST/api/gtfs/feed/tec/rt/$endpoint?format=protobuf"
}

internal class TecHttpException(val status: Int, val retryAt: Instant?) : IOException("HTTP $status")

internal fun <T> tecGet(
    url: String,
    accept: String,
    etag: String? = null,
    lastModified: String? = null,
    revalidate: Boolean = false,
    timeoutMillis: Int? = null,
    network: Network? = null,
    identityEncoding: Boolean = false,
    read: (HttpURLConnection, Boolean) -> T,
): T {
    val address = URL(url)
    val connection = (network?.openConnection(address) ?: address.openConnection()) as HttpURLConnection
    try {
        connection.connectTimeout = timeoutMillis ?: 10_000
        connection.readTimeout = timeoutMillis ?: 20_000
        connection.instanceFollowRedirects = false
        connection.setRequestProperty("Accept", accept)
        if (identityEncoding) connection.setRequestProperty("Accept-Encoding", "identity")
        if (revalidate) {
            connection.useCaches = false
            connection.setRequestProperty("Cache-Control", "no-cache")
        }
        etag?.let { connection.setRequestProperty("If-None-Match", it) }
        lastModified?.let { connection.setRequestProperty("If-Modified-Since", it) }
        val status = connection.responseCode
        if (status != HttpURLConnection.HTTP_OK && status != HttpURLConnection.HTTP_NOT_MODIFIED) {
            val retry = connection.getHeaderField("Retry-After")
            val retryAt = retry?.toLongOrNull()?.takeIf { it in 0..86_400 }?.let(Instant.now()::plusSeconds)
                ?: httpDate(retry)
            throw TecHttpException(status, retryAt)
        }
        return read(connection, status == HttpURLConnection.HTTP_NOT_MODIFIED)
    } finally {
        connection.disconnect()
    }
}

internal fun httpDate(value: String?): Instant? {
    if (value == null) return null
    return try {
        ZonedDateTime.parse(value, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant()
    } catch (_: DateTimeParseException) {
        null
    }
}

internal fun InputStream.copyLimitedTo(output: OutputStream, limit: Long) {
    val buffer = ByteArray(64 * 1024)
    var total = 0L
    while (true) {
        val size = read(buffer)
        if (size == -1) return
        total += size
        if (total > limit) throw IOException("Flux TEC trop volumineux")
        output.write(buffer, 0, size)
    }
}
