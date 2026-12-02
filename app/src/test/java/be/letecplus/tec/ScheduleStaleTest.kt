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

    /** Issue #22: an installed date in the future is not trusted and must be replaced. */
    @Test fun scheduleDatedInTheFutureIsStaleAndNotTrusted() {
        assertTrue(isScheduleStale(LocalDate.of(2099, 12, 31), null, today))
        assertFalse(isScheduleStale(today.plusDays(2), null, today))
        assertTrue(isTrustedPublication(today.plusDays(2), today))
        assertFalse(isTrustedPublication(today.plusDays(3), today))
    }
}
