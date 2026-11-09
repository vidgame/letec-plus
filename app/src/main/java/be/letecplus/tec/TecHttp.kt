package be.letecplus.tec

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
private const val SUBSCRIPTION_HOST = "api-management-opendata-production.azure-api.net"
private const val PUBLIC_HOST = "api-management-discovery-production.azure-api.net"
internal val hasTecSubscription = BuildConfig.BMC_API_KEY.isNotEmpty()

internal fun tecLiveUrl(endpoint: String, subscribed: Boolean): String {
    val host = if (subscribed) SUBSCRIPTION_HOST else PUBLIC_HOST
    return "https://$host/api/gtfs/feed/tec/rt/$endpoint?format=protobuf"
}

internal class TecHttpException(val status: Int, val retryAt: Instant?) : IOException("HTTP $status")

internal fun <T> tecGet(
    url: String,
    accept: String,
    etag: String? = null,
    lastModified: String? = null,
    revalidate: Boolean = false,
    timeoutMillis: Int? = null,
    read: (HttpURLConnection, Boolean) -> T,
): T {
    val endpoint = URL(url)
    val connection = endpoint.openConnection() as HttpURLConnection
    try {
        connection.connectTimeout = timeoutMillis ?: 10_000
        connection.readTimeout = timeoutMillis ?: 20_000
        connection.instanceFollowRedirects = false
        connection.setRequestProperty("Accept", accept)
        if (revalidate) {
            connection.useCaches = false
            connection.setRequestProperty("Cache-Control", "no-cache")
        }
        if (hasTecSubscription && endpoint.protocol == "https" && endpoint.host == SUBSCRIPTION_HOST) {
            connection.setRequestProperty("bmc-partner-key", BuildConfig.BMC_API_KEY)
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
