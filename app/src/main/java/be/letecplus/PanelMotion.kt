package be.letecplus

import kotlin.math.abs
import kotlin.math.roundToInt

/** How the line timetable shares the screen with the map. */
internal enum class LineTimetableLayout { SPLIT, TIMETABLE, MAP }

/**
 * Rules of the trip panel, which slides between its preview ([progress] 0) and the full screen (1).
 * Plain Kotlin so they can be tested; [ExplorerScreen] applies them to its views.
 */
internal object TripPanelMotion {
    /** Progress after a drag of [distance] pixels (positive downwards) started at [origin], over [travel] pixels. */
    fun dragged(origin: Float, distance: Float, travel: Int): Float =
        (origin - distance / travel.coerceAtLeast(1)).coerceIn(0f, 1f)

    /**
     * Whether the panel ends expanded once released: a fast fling wins, otherwise the nearest end. A drag that
     * was cancelled ([velocity] null) returns to [target].
     */
    fun settlesExpanded(velocity: Float?, flingVelocity: Float, progress: Float, target: Boolean): Boolean = when {
        velocity == null -> target
        abs(velocity) > flingVelocity -> velocity < 0
        else -> progress >= 0.5f
    }

    /** Size in pixels between the [collapsed] preview and the [full] size. */
    fun size(collapsed: Int, full: Int, progress: Float): Int =
        (collapsed * (1f - progress) + full * progress).roundToInt()

    /** Shorter animation when the panel is already close to where it goes. */
    fun durationMillis(from: Float, to: Float): Long = (130 + abs(to - from) * 130).toLong()
}

/** Rules of the line timetable pane, dragged between the map only, the split view and the timetable only. */
internal object LineTimetableMotion {
    fun dragged(start: Float, distance: Float, fullSize: Float): Float =
        (start - distance).coerceIn(0f, fullSize)

    /**
     * Layout and size the pane settles on once released: the stop nearest to where the fling would carry it,
     * or back to [current] when the drag was cancelled ([velocity] null).
     */
    fun settle(
        current: LineTimetableLayout, size: Float, splitSize: Float, fullSize: Float, velocity: Float?,
    ): Pair<LineTimetableLayout, Float> {
        val targets = listOf(
            LineTimetableLayout.MAP to 0f,
            LineTimetableLayout.SPLIT to splitSize,
            LineTimetableLayout.TIMETABLE to fullSize,
        )
        if (velocity == null) return targets.first { it.first == current }
        val projected = (size - velocity * 0.09f).coerceIn(0f, fullSize)
        return targets.minBy { abs(it.second - projected) }
    }

    /**
     * Heights left to the header and its rule above a pane of [size] (portrait only): the timetable pushes the
     * header out as it grows towards [fullSize], the rule last.
     */
    fun headerRoom(size: Float, fullSize: Float, headerHeight: Int, ruleHeight: Int): Pair<Int, Int> {
        val room = (fullSize - size).roundToInt()
        return (room - ruleHeight).coerceIn(0, headerHeight) to room.coerceIn(0, ruleHeight)
    }
}
