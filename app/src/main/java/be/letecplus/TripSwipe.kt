package be.letecplus

import android.content.Context
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.widget.ScrollView
import kotlin.math.abs

internal class TripSwipe(context: Context) {
    private val threshold = 2 * ViewConfiguration.get(context).scaledTouchSlop
    private var startX = 0f
    private var startY = 0f
    private var canCollapse = false
    private var handled = false

    fun detect(event: MotionEvent, atTop: Boolean): Boolean? {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                startX = event.rawX
                startY = event.rawY
                canCollapse = atTop
                handled = false
            }
            MotionEvent.ACTION_POINTER_DOWN -> handled = true
            MotionEvent.ACTION_MOVE -> {
                val dy = event.rawY - startY
                if (!handled && abs(dy) > threshold && abs(dy) > abs(event.rawX - startX)) {
                    handled = true
                    if (dy < 0 || canCollapse) return dy < 0
                }
            }
        }
        return null
    }
}

internal class TripScrollView(context: Context, private val resize: (Boolean) -> Boolean) : ScrollView(context) {
    private val swipe = TripSwipe(context)
    private var resizing = false

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) resizing = false
        if (resizing) return true

        val expand = swipe.detect(event, atTop = !canScrollVertically(-1))
        if (expand != null && resize(expand)) {
            // Cancel the old gesture because the top of the list moves when the sheet resizes.
            val cancel = MotionEvent.obtain(event)
            cancel.action = MotionEvent.ACTION_CANCEL
            super.dispatchTouchEvent(cancel)
            cancel.recycle()
            resizing = true
            return true
        }
        return super.dispatchTouchEvent(event)
    }
}
