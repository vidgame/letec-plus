package be.letecplus.tec

import java.text.Normalizer
import java.util.Locale

private val marks = Regex("\\p{M}+")
private val spaces = Regex("\\s+")

internal fun normalizeTecSearch(text: String): String =
    marks.replace(Normalizer.normalize(text.trim(), Normalizer.Form.NFD), "")
        .lowercase(Locale.ROOT).replace(spaces, " ")

private fun searchRelevance(name: String, query: String, words: List<String>): Int = when {
    name == query -> 0
    name.startsWith(query) -> 1
    words.all { it in name } -> 2
    else -> 3
}

internal fun rankTecPlaceSuggestions(
    query: String, results: List<TecPlaceResult>, here: TecPoint?,
): List<TecPlaceResult> {
    val words = query.split(' ')
    return results.sortedWith(compareBy<TecPlaceResult> {
        searchRelevance(normalizeTecSearch(it.place.name), query, words)
    }.thenBy { here?.distanceKm(it.place.point) ?: 0.0 }.thenBy { it.place.stop == null })
}

internal class TecStopSearchIndex(stops: List<TecStop>) {
    private val entries = stops.map { it to normalizeTecSearch(it.name) }.sortedBy { it.second }

    fun search(query: String, here: TecPoint?, checkCancelled: () -> Unit): List<TecStop> {
        val words = query.split(' ')
        return entries.asSequence().mapNotNull { (stop, name) ->
            checkCancelled()
            val relevance = searchRelevance(name, query, words)
            if (relevance == 3) return@mapNotNull null
            Match(stop, relevance, here?.distanceKm(stop.point) ?: 0.0)
        }.sortedWith(compareBy<Match> { it.relevance }.thenBy { it.distance })
            .distinctBy { it.stop.name }.take(6).map { it.stop }.toList()
    }

    private data class Match(val stop: TecStop, val relevance: Int, val distance: Double)
}

internal data class TecLineMatch(val line: TecSearchLine, val directions: List<String>)

internal class TecLineSearchIndex(lines: List<TecSearchLine>, busLabel: String, metroLabel: String) {
    private val metroPrefix = normalizeTecSearch(metroLabel)
    private val modePrefixes = mapOf(normalizeTecSearch(busLabel) to TecMode.BUS, metroPrefix to TecMode.METRO)
    private val entries = lines.sortedWith(compareBy<TecSearchLine> { it.mode != TecMode.METRO }
        .thenBy { it.label.takeWhile(Char::isDigit).toIntOrNull() ?: Int.MAX_VALUE }
        .thenBy { it.label }).map { Entry(it, normalizeTecSearch(it.label), it.directions.map(::normalizeTecSearch)) }

    fun search(query: String): List<TecLineMatch> {
        val text = normalizeTecSearch(query)
        val mode = modePrefixes[text.substringBefore(' ')]
        val lineQuery = if (mode == null) text else text.substringAfter(' ', "")
        val lineNumber = lineQuery.substringBefore(' ')
        val directionQuery = lineQuery.substringAfter(' ', "")
        return entries.asSequence().filter { mode == null || it.line.mode == mode }.mapNotNull { entry ->
            val exact = entry.label == lineQuery
            val combined = entry.label == lineNumber && directionQuery.isNotEmpty()
            val direction = when {
                lineQuery.isEmpty() || exact -> -1
                combined -> entry.directions.indexOfFirst { directionQuery in it }
                else -> entry.directions.indexOfFirst { lineQuery in it }
            }
            val rank = when {
                exact || (combined && direction >= 0) -> 0
                entry.label.startsWith(lineQuery) ||
                    (mode == null && entry.line.mode == TecMode.METRO && metroPrefix.startsWith(text)) -> 1
                direction >= 0 -> 2
                else -> return@mapNotNull null
            }
            val directions = when {
                direction >= 0 -> listOf(entry.line.directions[direction])
                exact -> entry.line.directions
                else -> entry.line.directions.take(2)
            }
            rank to TecLineMatch(entry.line, directions)
        }.sortedBy { it.first }.map { it.second }.toList()
    }

    private data class Entry(val line: TecSearchLine, val label: String, val directions: List<String>)
}
