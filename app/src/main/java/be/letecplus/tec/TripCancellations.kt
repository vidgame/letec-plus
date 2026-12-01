package be.letecplus.tec

private val CANCELLED_TRIPS = Regex(
    """annulations?\s+(?:d[eu]s?\s+|de\s+la\s+)?(?:voyages?|courses?)\s*(?:n\s*[°o]\.?\s*)?(\d+(?:\s*(?:,|et|&|/)\s*\d+)*)""",
    RegexOption.IGNORE_CASE,
)

/**
 * TEC trip numbers named by a cancellation alert such as "Annulation voyage 22 - ligne 60" or
 * "Annulation des voyages 19 et 23", or an empty list when the alert is about something else.
 */
internal fun cancelledTripNumbers(message: String): List<String> =
    CANCELLED_TRIPS.findAll(message).flatMap { match -> Regex("""\d+""").findAll(match.groupValues[1]).map { it.value } }
        .map { it.trimStart('0').ifEmpty { "0" } }.distinct().toList()
