package be.letecplus.tec

import org.junit.Assert.assertEquals
import org.junit.Test

class TripCancellationsTest {
    @Test fun findsTripNumbersInTecCancellationAlerts() {
        assertEquals(listOf("22"), cancelledTripNumbers("Perturbation : Annulation voyage 22 - ligne 60"))
        assertEquals(listOf("19", "23"), cancelledTripNumbers("Annulation des voyages 19 et 23 de la ligne 60"))
        assertEquals(listOf("7", "8"), cancelledTripNumbers("ANNULATION DU VOYAGE N° 07, 8"))
        assertEquals(listOf("5"), cancelledTripNumbers("Annulation course 5"))
    }

    @Test fun otherAlertsNameNoTrip() {
        assertEquals(emptyList<String>(), cancelledTripNumbers("Mellet | Arrêt déplacé | Ligne 60"))
        assertEquals(emptyList<String>(), cancelledTripNumbers("Travaux : déviation de la ligne 60 jusqu'au 12/12"))
    }
}
