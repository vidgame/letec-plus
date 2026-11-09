package be.letecplus

import android.content.Context
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.ViewConfiguration
import android.widget.ScrollView
import kotlin.math.abs

internal class TripSwipe(
    context: Context,
    private val begin: (expand: Boolean) -> Boolean,
    private val move: (distance: Float) -> Unit,
    private val end: (velocity: Float?) -> Unit,
) {
    private val threshold = ViewConfiguration.get(context).scaledTouchSlop
    private var startX = 0f
    private var startY = 0f
    private var startedAtTop = false
    private var canStart = false
    private var captured = false
    private var tracker: VelocityTracker? = null

    fun handle(event: MotionEvent, atTop: Boolean): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                tracker?.recycle()
                tracker = VelocityTracker.obtain()
                startX = event.rawX
                startY = event.rawY
                startedAtTop = atTop
                canStart = true
                captured = false
                track(event)
            }
            MotionEvent.ACTION_MOVE -> {
                val distance = event.rawY - startY
                track(event)
                if (canStart && abs(distance) > threshold && abs(distance) > abs(event.rawX - startX)) {
                    canStart = false
                    captured = (distance < 0 || startedAtTop) && begin(distance < 0)
                }
                if (captured && tracker != null) move(distance)
            }
            MotionEvent.ACTION_POINTER_DOWN -> {
                canStart = false
                finish(cancelled = true)
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                track(event)
                finish(cancelled = event.actionMasked == MotionEvent.ACTION_CANCEL)
                val handled = captured
                captured = false
                return handled
            }
        }
        return captured
    }

    private fun track(event: MotionEvent) {
        val active = tracker ?: return
        // The sheet moves under the finger, so velocity must use screen coordinates.
        val movement = MotionEvent.obtain(event)
        movement.offsetLocation(event.rawX - event.x, event.rawY - event.y)
        active.addMovement(movement)
        movement.recycle()
    }

    private fun finish(cancelled: Boolean) {
        val active = tracker ?: return
        if (captured) {
            active.computeCurrentVelocity(1000)
            end(active.yVelocity.takeUnless { cancelled })
        }
        active.recycle()
        tracker = null
    }
}

internal class TripScrollView(context: Context, private val swipe: TripSwipe) : ScrollView(context) {
    private var resizing = false

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) resizing = false
        if (swipe.handle(event, atTop = !canScrollVertically(-1))) {
            if (!resizing) {
                // Cancel the row press or scroll before the pane begins resizing.
                val cancel = MotionEvent.obtain(event)
                cancel.action = MotionEvent.ACTION_CANCEL
                super.dispatchTouchEvent(cancel)
                cancel.recycle()
                resizing = true
            }
            return true
        }
        return super.dispatchTouchEvent(event)
    }
}
