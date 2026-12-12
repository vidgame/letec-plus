package be.letecplus.tec

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class JourneyFollowStateTest {
    private val start = TecPoint(50.40, 4.86)
    private val boardStop = TecStop("a", "A", TecPoint(50.41, 4.86))
    private val exitStop = TecStop("b", "B", TecPoint(50.46, 4.88))
    private val board = JourneyCall(boardStop, 1_000, 1_000)
    private val exit = JourneyCall(exitStop, 2_000, 2_000)
    private val walk = JourneyLeg.Walk("Départ", "A", 500, 1_000, 1_200, start, boardStop.point)
    private val ride = JourneyLeg.Ride(JourneyTrip("27", TecMode.BUS, "B", listOf(board, exit)), board, exit)
    private val planned = TecJourney(listOf(walk, ride), rides = 1)

    private fun JourneyFollowState.locate(
        point: TecPoint, accuracy: Float = 10f, elapsed: Long, automatic: Boolean = true,
        approaching: (String) -> Boolean = { true },
    ) = onLocation(point, accuracy, elapsed, null, automatic, emptyList(), { null }, approaching)

    @Test fun followButtonStartsStopsThenClosesACompletedJourney() {
        val state = JourneyFollowState()
        assertNull(state.toggle())
        state.open(planned)
        assertFalse(state.isActive)
        assertEquals(JourneyFollowState.Toggle.START, state.toggle())
        assertFalse(state.moveTo(0))
        assertTrue(state.isActive)
        assertEquals(JourneyFollowState.Toggle.STOP, state.toggle())
        assertTrue(state.moveTo(planned.legs.size))
        assertFalse(state.isActive)
        assertEquals(JourneyFollowState.Toggle.CLOSE, state.toggle())
        state.close()
        assertFalse(state.isOpen)
    }

    @Test fun doneButtonBoardsBeforeLeavingARide() {
        val state = JourneyFollowState().apply { open(planned) }
        assertNull(state.advance())
        state.moveTo(0)
        assertEquals(JourneyFollowState.Advance.NEXT_LEG, state.advance())
        state.moveTo(1)
        assertEquals(boardStop.point, state.target)
        assertEquals(JourneyFollowState.Advance.BOARD, state.advance())
        state.board()
        assertEquals(exitStop.point, state.target)
        assertEquals(JourneyFollowState.Advance.NEXT_LEG, state.advance())
    }

    @Test fun ignoresFixesWhenNotFollowingInaccurateOrOutOfOrder() {
        val state = JourneyFollowState().apply { open(planned) }
        assertNull(state.locate(start, elapsed = 1))
        state.moveTo(0)
        assertNull(state.locate(start, accuracy = 120f, elapsed = 2))
        assertTrue(state.locate(start, elapsed = 3) != null)
        assertNull(state.locate(start, elapsed = 3))
        assertEquals(start, state.fix)
    }

    @Test fun walkEndsOnArrivalOnlyWithAutomaticProgress() {
        val state = JourneyFollowState().apply { open(planned); moveTo(0) }
        assertFalse(requireNotNull(state.locate(boardStop.point, elapsed = 1, automatic = false)).nextLeg)
        assertTrue(requireNotNull(state.locate(boardStop.point, elapsed = 2)).nextLeg)
        assertFalse(requireNotNull(state.locate(start, elapsed = 3)).nextLeg)
    }

    @Test fun alightingAlertIsRaisedOnceNearTheExitAndResetOnTheNextLeg() {
        val state = JourneyFollowState().apply { open(planned); moveTo(1); board() }
        var alerts = 0
        val count = { _: String -> alerts++; true }
        assertFalse(requireNotNull(state.locate(boardStop.point, elapsed = 1, automatic = false, approaching = count)).alightingAlertSent)
        assertTrue(requireNotNull(state.locate(exitStop.point, elapsed = 2, automatic = false, approaching = count)).alightingAlertSent)
        assertFalse(requireNotNull(state.locate(exitStop.point, elapsed = 3, automatic = false, approaching = count)).alightingAlertSent)
        assertEquals(1, alerts)
        assertTrue(state.alightingAlertSent)
        state.moveTo(1)
        assertFalse(state.alightingAlertSent)
        assertFalse(state.boarded)
    }

    @Test fun alertNotShownLeavesItPending() {
        val state = JourneyFollowState().apply { open(planned); moveTo(1); board() }
        assertFalse(requireNotNull(state.locate(exitStop.point, elapsed = 1, automatic = false) { false }).alightingAlertSent)
        assertFalse(state.alightingAlertSent)
    }

    @Test fun endingClearsTheFixAndAcceptsEarlierClocksAgain() {
        val state = JourneyFollowState().apply { open(planned); moveTo(0) }
        state.locate(start, elapsed = 50)
        assertTrue(state.moveTo(null))
        assertNull(state.fix)
        state.moveTo(0)
        assertTrue(state.locate(start, elapsed = 10) != null)
    }

    @Test fun snapshotRestoresTheActiveLeg() {
        val state = JourneyFollowState().apply { open(planned) }
        assertNull(state.snapshot(emptyList()))
        state.moveTo(1)
        state.board()
        val snapshot = requireNotNull(state.snapshot(emptyList()))
        assertEquals(1, snapshot.activeLegIndex)
        assertTrue(snapshot.boarded)
        state.moveTo(planned.legs.size)
        assertNull(state.snapshot(emptyList()))

        val restored = JourneyFollowState().apply { open(planned, snapshot) }
        assertEquals(1, restored.index)
        assertTrue(restored.boarded)
        assertEquals(exitStop.point, restored.target)
    }
}
