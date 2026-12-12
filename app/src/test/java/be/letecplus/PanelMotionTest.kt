package be.letecplus

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PanelMotionTest {
    @Test fun tripPanelFollowsTheFingerWithinItsBounds() {
        assertEquals(0.5f, TripPanelMotion.dragged(0f, -200f, 400), 0.001f)
        assertEquals(1f, TripPanelMotion.dragged(0.8f, -400f, 400), 0f)
        assertEquals(0f, TripPanelMotion.dragged(0.2f, 400f, 400), 0f)
        // A layout not measured yet must not divide by zero.
        assertEquals(1f, TripPanelMotion.dragged(0f, -10f, 0), 0f)
    }

    @Test fun tripPanelSettlesOnFlingThenOnTheNearestEnd() {
        assertTrue(TripPanelMotion.settlesExpanded(-2_000f, 1_000f, 0.1f, target = false))
        assertFalse(TripPanelMotion.settlesExpanded(2_000f, 1_000f, 0.9f, target = true))
        assertTrue(TripPanelMotion.settlesExpanded(-100f, 1_000f, 0.6f, target = false))
        assertFalse(TripPanelMotion.settlesExpanded(-100f, 1_000f, 0.4f, target = true))
        assertTrue(TripPanelMotion.settlesExpanded(null, 1_000f, 0.1f, target = true))
    }

    @Test fun tripPanelSizeAndDuration() {
        assertEquals(100, TripPanelMotion.size(100, 900, 0f))
        assertEquals(500, TripPanelMotion.size(100, 900, 0.5f))
        assertEquals(900, TripPanelMotion.size(100, 900, 1f))
        assertEquals(260L, TripPanelMotion.durationMillis(0f, 1f))
        assertEquals(195L, TripPanelMotion.durationMillis(0.5f, 1f))
    }

    @Test fun lineTimetableSettlesOnTheNearestStop() {
        val split = 600f
        val full = 1_200f
        assertEquals(LineTimetableLayout.SPLIT to split,
            LineTimetableMotion.settle(LineTimetableLayout.SPLIT, 650f, split, full, velocity = 0f))
        assertEquals(LineTimetableLayout.TIMETABLE to full,
            LineTimetableMotion.settle(LineTimetableLayout.SPLIT, 650f, split, full, velocity = -5_000f))
        assertEquals(LineTimetableLayout.MAP to 0f,
            LineTimetableMotion.settle(LineTimetableLayout.SPLIT, 200f, split, full, velocity = 0f))
        assertEquals(LineTimetableLayout.TIMETABLE to full,
            LineTimetableMotion.settle(LineTimetableLayout.TIMETABLE, 100f, split, full, velocity = null))
        assertEquals(0f, LineTimetableMotion.dragged(100f, 300f, full), 0f)
        assertEquals(full, LineTimetableMotion.dragged(1_100f, -300f, full), 0f)
    }

    @Test fun headerGivesWayAsTheTimetableGrows() {
        assertEquals(80 to 2, LineTimetableMotion.headerRoom(600f, 1_200f, 80, 2))
        assertEquals(40 to 2, LineTimetableMotion.headerRoom(1_158f, 1_200f, 80, 2))
        assertEquals(0 to 1, LineTimetableMotion.headerRoom(1_199f, 1_200f, 80, 2))
        assertEquals(0 to 0, LineTimetableMotion.headerRoom(1_200f, 1_200f, 80, 2))
    }
}
