package be.letecplus.tec

import java.time.LocalDate
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScheduleStaleTest {
    private val today = LocalDate.of(2026, 12, 1)

    @Test fun recentScheduleIsNotStale() {
        assertFalse(isScheduleStale(today.minusDays(6), null, today))
    }

    @Test fun weekOldScheduleIsStaleWhenNewerOrUnknown() {
        assertTrue(isScheduleStale(today.minusDays(7), null, today))
        assertTrue(isScheduleStale(today.minusDays(10), today.minusDays(1), today))
    }

    @Test fun oldScheduleIsNotStaleWhenItIsTheLatestPublished() {
        assertFalse(isScheduleStale(today.minusDays(10), today.minusDays(10), today))
    }
}
