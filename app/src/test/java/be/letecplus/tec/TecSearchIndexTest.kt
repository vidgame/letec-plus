package be.letecplus.tec

import org.junit.Assert.assertEquals
import org.junit.Test

class TecSearchIndexTest {
    @Test
    fun aLineAndDirectionDisambiguateDuplicateLineNumbers() {
        val namur = TecSearchLine("namur", "10", TecMode.BUS, listOf("Gare de Namur", "Jambes"))
        val liege = TecSearchLine("liege", "10", TecMode.BUS, listOf("Liège Guillemins", "Seraing"))
        val metro = TecSearchLine("metro", "M1", TecMode.METRO, listOf("Anderlues"))
        val index = TecLineSearchIndex(listOf(namur, liege, metro), "Bus", "Métro")

        assertEquals(listOf(TecLineMatch(liege, listOf("Liège Guillemins"))), index.search("bus 10 liege"))
        assertEquals(emptyList<TecLineMatch>(), index.search("10 mons"))
        assertEquals(listOf(namur, liege), index.search("10").map { it.line })
        assertEquals(listOf(metro), index.search("metro M1 anderlues").map { it.line })
    }

    @Test
    fun stopMatchesPreferExactNamesAndKeepTheNearestDuplicate() {
        val position = TecPoint(50.0, 4.0)
        val exact = TecStop("exact", "Église", TecPoint(50.5, 4.0))
        val near = TecStop("near", "Église Nord", TecPoint(50.01, 4.0))
        val far = TecStop("far", "Église Nord", TecPoint(50.2, 4.0))
        val inside = TecStop("inside", "Rue de l'Église", position)
        val index = TecStopSearchIndex(listOf(far, exact, near, inside))

        assertEquals(listOf(exact, near, inside), index.search(normalizeTecSearch("  EGLISE "), position) {})
    }

    @Test
    fun matchingTransitStopRanksAboveNearbyUnrelatedPlaces() {
        val here = TecPoint(50.4, 4.8)
        val stop = TecStop("namur", "NAMUR Gare des bus - Quai 1", TecPoint(50.46, 4.86))
        val transit = TecPlaceResult(JourneyPlace(stop.name, stop.point, stop), "Arrêt")
        val unrelated = TecPlaceResult(JourneyPlace("Ancienne gare de Pavillon", here), "Florennes")
        assertEquals(listOf(transit, unrelated), rankTecPlaceSuggestions("namur gare", listOf(unrelated, transit), here))
    }
}
