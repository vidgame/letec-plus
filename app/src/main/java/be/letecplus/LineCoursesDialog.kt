package be.letecplus

import android.app.Activity
import android.app.AlertDialog
import android.app.DatePickerDialog
import android.app.Dialog
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.drawable.ColorDrawable
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.BaseAdapter
import android.widget.Button
import android.widget.HorizontalScrollView
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.doOnLayout
import androidx.core.view.isVisible
import be.letecplus.tec.TecLineCourse
import be.letecplus.tec.TecLineDay
import be.letecplus.tec.TecTripKey
import be.letecplus.tec.cancelledTripNumbers
import be.letecplus.tec.TecTripStop
import be.letecplus.tec.normalizeTecSearch
import be.letecplus.tec.tecZone
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Calendar
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

internal class LineCoursesDialog(
    private val activity: Activity,
    private val line: String,
    initialDay: LocalDate,
    private val load: suspend (LocalDate) -> TecLineDay?,
    private val loadAlerts: suspend (LocalDate) -> List<String>?,
    /** Trips of the day the live feed reports as cancelled. */
    private val loadCancelled: suspend (LocalDate) -> Set<TecTripKey> = { emptySet() },
    private val loadStops: suspend (TecTripKey) -> List<TecTripStop>,
    private val dayChanged: (LocalDate) -> Unit,
    private val select: (TecLineCourse, TecTripStop?) -> Unit,
    beginResize: (Boolean) -> Boolean,
    moveResize: (Float) -> Unit,
    endResize: (Float?) -> Unit,
    close: () -> Unit,
    private val closed: () -> Unit,
    initialDirectionKey: String? = null,
    initialDepartureKey: TecTripKey? = null,
    private val directionChanged: (String?) -> Unit = {},
    /** The departure whose stops are listed, so the map can draw that trip's own route (or null for none). */
    private val departureChanged: (TecTripKey?) -> Unit = {},
    initialFavorite: Boolean = false,
    toggleFavorite: (() -> Boolean)? = null,
) {
    private val scope = MainScope()
    private var loading: Job? = null
    private var stopsLoading: Job? = null
    private var alertMessages = emptyList<String>()
    private var cancelledKeys = emptySet<TecTripKey>()
    private var day = initialDay
    private var firstDay: LocalDate? = null
    private var lastDay: LocalDate? = null
    private val primary = activity.getColor(R.color.transit_primary)
    private val ink = activity.getColor(R.color.explorer_text)
    private val muted = activity.getColor(R.color.explorer_muted)
    private val rule = activity.getColor(R.color.explorer_line)
    private val white = Color.WHITE
    private val paleBlue = activity.getColor(R.color.explorer_lime)
    private val surface = activity.getColor(R.color.explorer_background)
    private val hourWidth = maxOf(dp(58), (text(14, primary, true).paint.measureText("00:00") + dp(4)).roundToInt())
    private var directionKey = initialDirectionKey
    private var availableDirections = emptyList<Direction>()
    private val directionLabels = mutableMapOf<String, String>()
    private var dayCourses = emptyList<DirectedCourse>()
    private var directionsLoading = true
    private var departureToRestore = initialDepartureKey
    private var selectedCourse: TecLineCourse? = null
        set(value) {
            val changed = field?.key != value?.key
            field = value
            if (changed) departureChanged(value?.key)
        }
    val displayedDeparture get() = selectedCourse?.key ?: departureToRestore
    private var stops = emptyList<TecTripStop>()
    private val date = actionButton(ink, ::showCalendar).apply {
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val previous = arrow(R.string.line_courses_previous) { showDay(day.minusDays(1)) }
    private val next = arrow(R.string.line_courses_next, reverse = true) { showDay(day.plusDays(1)) }
    private val directionPicker = actionButton(ink, ::showDirectionPicker).apply {
        gravity = Gravity.START or Gravity.CENTER_VERTICAL
        textSize = 17f
        setPaddingRelative(dp(14), dp(8), dp(8), dp(8))
        setCompoundDrawablesRelativeWithIntrinsicBounds(0, 0, R.drawable.ic_tec_search_chevron, 0)
        compoundDrawableTintList = ColorStateList.valueOf(primary)
        compoundDrawablePadding = dp(4)
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val swap = iconButton(R.drawable.ic_journey_swap, R.string.line_courses_direction_change, primary, ::changeDirection).apply {
        background = RippleDrawable(ColorStateList.valueOf(0x20214FE2), rounded(white, 12), null)
    }
    private val directionsCard = LinearLayout(activity).apply {
        gravity = Gravity.CENTER_VERTICAL
        setPaddingRelative(0, dp(4), dp(6), dp(4))
        background = rounded(paleBlue, 16)
        addView(directionPicker, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        addView(swap, LinearLayout.LayoutParams(dp(48), dp(48)))
    }
    private val status = text(14, muted).apply {
        setPadding(dp(16), dp(12), dp(16), dp(12))
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val alertsButton = actionButton(activity.getColor(R.color.trip_late), ::showAlerts).apply {
        isVisible = false
        minHeight = dp(52)
        gravity = Gravity.CENTER_VERTICAL or Gravity.START
        setPaddingRelative(dp(16), dp(8), dp(16), dp(8))
        setCompoundDrawablesRelativeWithIntrinsicBounds(android.R.drawable.ic_dialog_alert, 0, 0, 0)
        compoundDrawableTintList = ColorStateList.valueOf(activity.getColor(R.color.trip_late))
        compoundDrawablePadding = dp(12)
        maxLines = 2
        background = RippleDrawable(ColorStateList.valueOf(0x22000000), rounded(0xFFFFEED6.toInt(), 12), null)
    }
    private val departureChips = LinearLayout(activity).apply { setPaddingRelative(dp(16), 0, dp(16), 0) }
    private val departureStrip = HorizontalScrollView(activity).apply {
        isHorizontalScrollBarEnabled = false
        addView(departureChips)
    }
    private val departure = text(14, muted, true).apply {
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        setPaddingRelative(dp(16), dp(8), 0, dp(8))
        ViewCompat.setAccessibilityHeading(this, true)
    }
    private val tripActions = LinearLayout(activity).apply {
        gravity = Gravity.CENTER_VERTICAL
        setPaddingRelative(0, 0, dp(8), 0)
        addView(departure, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
    }
    private val stopsHeader = LinearLayout(activity).apply {
        gravity = Gravity.CENTER_VERTICAL
        setPaddingRelative(dp(16), dp(6), dp(16), dp(6))
        setBackgroundColor(surface)
        addView(text(13, muted, true).apply { setText(R.string.line_courses_time) }, LinearLayout.LayoutParams(hourWidth, WRAP_CONTENT))
        addView(text(13, muted, true).apply { setText(R.string.line_courses_stop) }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply {
            marginStart = dp(28)
        })
        ViewCompat.setAccessibilityHeading(this, true)
    }
    private val adapter = object : BaseAdapter() {
        override fun getCount() = stops.size
        override fun getItem(position: Int) = stops[position]
        override fun getItemId(position: Int) = position.toLong()
        override fun areAllItemsEnabled() = false
        override fun isEnabled(position: Int) = getItem(position).point != null
        override fun getView(position: Int, convertView: View?, parent: ViewGroup): View =
            ((convertView as? StopRow) ?: StopRow()).apply { bind(getItem(position), position == 0, position == stops.lastIndex) }
    }
    private val list = object : ListView(activity) {
        private var resizing = false
        private val swipe = TripSwipe(activity, beginResize, moveResize, endResize)

        override fun dispatchTouchEvent(event: MotionEvent): Boolean {
            if (event.actionMasked == MotionEvent.ACTION_DOWN) resizing = false
            if (!swipe.handle(event, atTop = !canScrollVertically(-1))) return super.dispatchTouchEvent(event)
            if (!resizing) {
                val cancel = MotionEvent.obtain(event)
                cancel.action = MotionEvent.ACTION_CANCEL
                super.dispatchTouchEvent(cancel)
                cancel.recycle()
                resizing = true
            }
            return true
        }
    }.apply {
        divider = null
        isVerticalFadingEdgeEnabled = false
        itemsCanFocus = true
        setOnItemClickListener { _, _, index, _ ->
            stops.getOrNull(index - headerViewsCount)?.let { openTrip(it) }
        }
    }

    val view: View get() = list

    init {
        list.setBackgroundColor(white)
        list.addHeaderView(LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            addView(LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL
                setBackgroundColor(surface)
                addView(LinearLayout(activity).apply {
                    gravity = Gravity.CENTER_VERTICAL
                    setPaddingRelative(dp(16), dp(4), dp(8), dp(4))
                    addView(text(18, white, true).apply {
                        text = line
                        gravity = Gravity.CENTER
                        minWidth = dp(48)
                        setPaddingRelative(dp(10), dp(7), dp(10), dp(7))
                        background = rounded(primary, 12)
                        contentDescription = activity.getString(R.string.tec_line_filter, line)
                    })
                    addView(text(17, ink, true).apply {
                        setText(R.string.line_courses_title)
                        setPaddingRelative(dp(10), 0, dp(4), 0)
                        ViewCompat.setAccessibilityHeading(this, true)
                    }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                    toggleFavorite?.let { toggle ->
                        addView(ImageButton(activity).apply {
                            background = ripple()
                            scaleType = android.widget.ImageView.ScaleType.CENTER
                            showFavorite(initialFavorite)
                            setOnClickListener { showFavorite(toggle()) }
                        }, LinearLayout.LayoutParams(dp(48), dp(48)))
                    }
                    addView(actionButton(primary, close).apply { setText(R.string.tec_close) },
                        LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
                })
                addView(directionsCard, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                    setMargins(dp(16), dp(4), dp(16), dp(14))
                })
            })
            addView(divider())
            addView(LinearLayout(activity).apply {
                gravity = Gravity.CENTER_VERTICAL
                setPaddingRelative(dp(16), dp(5), dp(8), dp(3))
                addView(text(16, ink, true).apply {
                    setText(R.string.line_courses_departures)
                    ViewCompat.setAccessibilityHeading(this, true)
                }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                addView(previous, LinearLayout.LayoutParams(dp(48), dp(48)))
                addView(date, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
                addView(next, LinearLayout.LayoutParams(dp(48), dp(48)))
            })
            addView(departureStrip, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { bottomMargin = dp(10) })
            addView(alertsButton, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                setMargins(dp(16), dp(4), dp(16), dp(8))
            })
            addView(tripActions)
            addView(status)
            addView(stopsHeader)
        }, null, false)
        list.adapter = adapter
        showDay(initialDay)
    }

    fun dismiss() {
        scope.cancel()
        closed()
    }

    private fun ImageButton.showFavorite(favorite: Boolean) {
        setImageResource(if (favorite) R.drawable.ic_tec_favorite_filled else R.drawable.ic_tec_favorite)
        setColorFilter(if (favorite) primary else ink)
        contentDescription = activity.getString(if (favorite) R.string.tec_favorite_line_remove else R.string.tec_favorite_line_add)
        tooltipText = contentDescription
        isSelected = favorite
    }

    /** Courses of the shown day that are cancelled, in departure order. */
    private class AlertSummary(val cancelled: Set<TecTripKey>, val messages: List<String>)

    /**
     * TEC alerts like "Annulation voyage 22 - ligne 60" name the trip by its number, which riders do not know:
     * when every number matches a course of the day, the alert becomes a struck-through course instead.
     */
    private fun alertSummary(): AlertSummary {
        val courses = dayCourses.map(DirectedCourse::course)
        val cancelled = mutableSetOf<TecTripKey>()
        val messages = mutableListOf<String>()
        for (message in alertMessages) {
            val numbers = cancelledTripNumbers(message)
            val matches = numbers.map { number -> courses.filter { it.shortName?.trimStart('0') == number } }
            if (numbers.isNotEmpty() && matches.all(List<TecLineCourse>::isNotEmpty)) {
                matches.flatten().mapTo(cancelled) { it.key }
            } else messages += message
        }
        return AlertSummary(cancelled, messages)
    }

    private fun allCancelled() = cancelledKeys + alertSummary().cancelled

    private fun cancelledCourses(): List<TecLineCourse> {
        val keys = allCancelled()
        return dayCourses.map(DirectedCourse::course).filter { it.key in keys }.distinctBy { it.key }.sortedBy { it.departure }
    }

    private fun cancelledSummary(courses: List<TecLineCourse>): String {
        val times = courses.map { lineCourseTime(activity, it.departure, day) }
        val shown = times.take(4).joinToString(", ") + if (times.size > 4) "…" else ""
        return activity.resources.getQuantityString(R.plurals.line_courses_cancelled, courses.size, shown)
    }

    private fun updateAlertsButton() {
        val cancelled = cancelledCourses()
        val messages = alertSummary().messages
        alertsButton.isVisible = messages.isNotEmpty() || cancelled.isNotEmpty()
        alertsButton.text = when {
            cancelled.isNotEmpty() -> cancelledSummary(cancelled)
            messages.size == 1 -> messages.first().lineSequence().first()
            else -> activity.resources.getQuantityString(R.plurals.line_courses_alert_count, messages.size, messages.size)
        }
    }

    /** Strikes through the departure chips of cancelled courses. */
    private fun markCancelled() {
        val keys = allCancelled()
        for (index in 0 until departureChips.childCount) {
            val chip = departureChips.getChildAt(index) as? Button ?: continue
            val cancelled = chip.tag in keys
            chip.paintFlags = if (cancelled) chip.paintFlags or Paint.STRIKE_THRU_TEXT_FLAG
                else chip.paintFlags and Paint.STRIKE_THRU_TEXT_FLAG.inv()
            val base = chip.getTag(R.id.line_course_description) as? String ?: continue
            chip.contentDescription = if (cancelled) activity.getString(R.string.line_courses_cancelled_one, base) else base
            chip.tooltipText = chip.contentDescription
        }
    }

    private fun showAlerts() {
        val cancelled = cancelledCourses()
        val messages = alertSummary().messages
        if (messages.isEmpty() && cancelled.isEmpty()) return
        val panel = Dialog(activity, R.style.AppTheme)
        val surface = 0xFFF3F5F9.toInt()
        val yellow = 0xFFFFDB62.toInt()
        val content = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            background = rounded(surface, 26)
            clipToOutline = true
            val header = LinearLayout(activity).apply {
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(20), dp(18), dp(12), dp(14))
                addView(text(19, ink, true).apply {
                    text = line
                    gravity = Gravity.CENTER
                    minWidth = dp(46)
                    setPadding(dp(8), dp(8), dp(8), dp(8))
                    background = rounded(yellow, 12)
                })
                addView(LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                    setPaddingRelative(dp(12), 0, 0, 0)
                    addView(text(22, ink, true).apply {
                        setText(R.string.tec_line_alerts)
                        ViewCompat.setAccessibilityHeading(this, true)
                    })
                    addView(text(13, muted).apply {
                        text = day.format(DATE).replaceFirstChar { it.titlecase(Locale.FRANCE) }
                    })
                }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                addView(ImageButton(activity).apply {
                    setImageResource(R.drawable.ic_explorer_close)
                    setColorFilter(ink)
                    contentDescription = activity.getString(R.string.tec_close)
                    background = ripple()
                    setOnClickListener { panel.dismiss() }
                }, LinearLayout.LayoutParams(dp(48), dp(48)))
            }
            addView(header)
            addView(ScrollView(activity).apply {
                addView(LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(dp(16), 0, dp(16), dp(18))
                    if (cancelled.isNotEmpty()) {
                        addView(alertCard(cancelled.joinToString("\n", activity.getString(R.string.line_courses_cancelled_title) + "\n") {
                            lineCourseTime(activity, it.departure, day) + " → " + it.destination
                        }, yellow))
                    }
                    messages.forEach { addView(alertCard(it, yellow)) }
                })
            }, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        }
        panel.setContentView(content)
        panel.show()
        panel.window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            addFlags(android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            setDimAmount(0.46f)
            val frame = android.graphics.Rect()
            activity.window.decorView.getWindowVisibleDisplayFrame(frame)
            val width = frame.width().takeIf { it > dp(64) } ?: activity.resources.displayMetrics.widthPixels
            val height = frame.height().takeIf { it > dp(120) } ?: activity.resources.displayMetrics.heightPixels
            setLayout(minOf(dp(520), width - dp(24)), minOf(dp(580), height - dp(24)))
        }
    }

    private fun alertCard(message: String, yellow: Int): View = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(16), dp(14), dp(16), dp(16))
        background = rounded(white, 16)
        layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(10) }
        val heading = message.substringBefore('\n')
        val parts = heading.split('|').map(String::trim).filter(String::isNotBlank)
        val title = if (parts.size >= 3) parts[1] else heading
        val detail = message.substringAfter('\n', "").trim()
        addView(text(17, ink, true).apply {
            text = title
            ViewCompat.setAccessibilityHeading(this, true)
            val icon = activity.getDrawable(android.R.drawable.ic_dialog_alert)?.mutate()
            icon?.setTint(0xFF694900.toInt())
            icon?.setBounds(0, 0, dp(22), dp(22))
            setCompoundDrawablesRelative(icon, null, null, null)
            compoundDrawablePadding = dp(8)
            setPadding(dp(8), dp(5), dp(8), dp(5))
            background = rounded(yellow, 9)
            layoutParams = LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT)
        })
        if (parts.size >= 3) addView(text(13, muted, true).apply {
            text = (listOf(parts.first()) + parts.drop(2)).joinToString(" · ")
            setPadding(0, dp(10), 0, 0)
        })
        if (detail.isNotEmpty()) addView(text(15, ink).apply {
            text = detail
            setPadding(0, dp(9), 0, 0)
            setLineSpacing(dp(3).toFloat(), 1f)
        })
    }

    private fun rounded(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
    }

    /** New timetables are installed: reload the shown day, keeping the direction and the selected departure. */
    fun reload() {
        departureToRestore = displayedDeparture
        firstDay = null
        lastDay = null
        showDay(day)
    }

    private fun showDay(target: LocalDate) {
        if (firstDay?.let { target < it } == true || lastDay?.let { target > it } == true) return
        loading?.cancel()
        clearStops()
        selectedCourse = null
        departureChips.removeAllViews()
        departureStrip.isVisible = false
        tripActions.isVisible = false
        alertMessages = emptyList()
        cancelledKeys = emptySet()
        alertsButton.isVisible = false
        day = target
        dayChanged(day)
        date.text = SHORT_DATE.format(day)
        date.contentDescription = activity.getString(R.string.line_courses_pick_date, day.format(DATE))
        updateArrows()
        status.setText(R.string.line_courses_loading)
        status.isVisible = true
        directionsLoading = true
        bindDirections()
        loading = scope.launch {
            launch {
                alertMessages = loadAlerts(target).orEmpty()
                updateAlertsButton()
            }
            launch {
                cancelledKeys = loadCancelled(target)
                markCancelled()
                updateAlertsButton()
            }
            val data = load(target)
            if (data == null) {
                availableDirections = emptyList()
                dayCourses = emptyList()
                directionsLoading = false
                bindDirections()
                status.setText(R.string.tec_schedule_unavailable)
                return@launch
            }
            firstDay = data.firstDay
            lastDay = data.lastDay
            val available = target.coerceIn(data.firstDay, data.lastDay)
            if (available != target) {
                showDay(available)
                return@launch
            }
            updateArrows()
            indexDirections(data.courses)
            if (directionKey == null) {
                preferredDeparture(dayCourses.map(DirectedCourse::course), departureToRestore)?.let { course ->
                    setDirection(dayCourses.first { it.course == course }.direction)
                }
            }
            directionsLoading = false
            bindDirections()
            showCourses(departureToRestore)
            departureToRestore = null
        }
    }

    private fun indexDirections(courses: List<TecLineCourse>) {
        val terminals = courses.map { normalizeTecSearch(it.destination) }
        val known = mutableMapOf<String, MutableSet<Int>>()
        courses.forEachIndexed { index, course ->
            val terminal = terminals[index]
            val id = course.directionId
            if (terminal.isNotEmpty() && id != null) known.getOrPut(terminal) { mutableSetOf() }.add(id)
        }
        dayCourses = courses.mapIndexed { index, course ->
            val terminal = terminals[index]
            val id = course.directionId ?: known[terminal]?.singleOrNull()
            val key = when {
                id != null -> "gtfs:$id"
                terminal.isNotEmpty() -> "terminal:$terminal"
                else -> UNKNOWN_DIRECTION
            }
            DirectedCourse(course, key)
        }

        val selectedTerminal = directionKey?.takeIf { it.startsWith("terminal:") }?.removePrefix("terminal:")
        val importedId = selectedTerminal?.let { known[it]?.singleOrNull() }
        if (importedId != null) {
            setDirection("gtfs:$importedId")
        }

        val groups = dayCourses.groupBy(DirectedCourse::direction)
        val destinationCounts = groups.mapValues { (_, entries) ->
            entries.map { it.course.destination.trim() }.filter(String::isNotEmpty).groupBy(::normalizeTecSearch)
                .values.sortedByDescending { it.size }
        }
        val shared = destinationCounts.values.flatMap { groupsByName -> groupsByName.map { normalizeTecSearch(it.first()) } }
            .groupingBy { it }.eachCount()
        availableDirections = destinationCounts.map { (key, names) ->
            val unique = names.firstOrNull { shared[normalizeTecSearch(it.first())] == 1 }?.firstOrNull()
            val name = unique ?: names.firstOrNull()?.firstOrNull()
            val id = key.removePrefix("gtfs:").toIntOrNull()
            val label = when {
                name != null && (unique != null || id == null) -> activity.getString(R.string.line_courses_direction_to, name)
                name != null && id != null -> activity.getString(R.string.line_courses_direction_to_number, name, id + 1)
                id != null -> activity.getString(R.string.line_courses_direction_number, id + 1)
                else -> activity.getString(R.string.line_courses_direction_unknown)
            }
            Direction(key, label)
        }.sortedWith(compareBy<Direction> { it.key == UNKNOWN_DIRECTION }.thenBy { it.key })
        availableDirections.forEach { directionLabels[it.key] = it.label }
    }

    private fun directionChoices(): List<Direction> {
        val key = directionKey?.takeUnless { it == ALL_DIRECTIONS } ?: return availableDirections
        if (availableDirections.any { it.key == key }) return availableDirections
        val label = directionLabels[key] ?: when {
            key.startsWith("terminal:") -> activity.getString(R.string.line_courses_direction_to,
                key.removePrefix("terminal:").replaceFirstChar { it.titlecase(Locale.FRANCE) })
            key == UNKNOWN_DIRECTION -> activity.getString(R.string.line_courses_direction_unknown)
            else -> activity.getString(R.string.line_courses_direction_selected)
        }
        return availableDirections + Direction(key, label)
    }

    private fun bindDirections() {
        val choices = directionChoices()
        directionsCard.isVisible = choices.isNotEmpty()
        if (choices.isEmpty()) return
        val active = choices.firstOrNull { it.key == directionKey }
        directionPicker.text = active?.label ?: activity.getString(R.string.line_courses_direction_all)
        directionPicker.isEnabled = !directionsLoading
        swap.isVisible = choices.size > 1
        swap.isEnabled = !directionsLoading
        val target = oppositeDirection(choices)
        swap.contentDescription = target?.let { activity.getString(R.string.line_courses_direction_switch_to, it.label) }
            ?: activity.getString(R.string.line_courses_direction_change)
        swap.tooltipText = swap.contentDescription
    }

    private fun oppositeDirection(choices: List<Direction>): Direction? {
        val paired = choices.filter { it.key != UNKNOWN_DIRECTION }
        if (paired.size != 2 || paired.none { it.key == directionKey }) return null
        return paired.first { it.key != directionKey }
    }

    private fun changeDirection() {
        val target = oppositeDirection(directionChoices())
        if (target == null) showDirectionPicker() else chooseDirection(target.key)
    }

    private fun showDirectionPicker() {
        val choices = directionChoices() + Direction(ALL_DIRECTIONS, activity.getString(R.string.line_courses_direction_all))
        AlertDialog.Builder(activity)
            .setTitle(R.string.line_courses_direction_heading)
            .setSingleChoiceItems(choices.map { it.label }.toTypedArray(), choices.indexOfFirst { it.key == directionKey }) { dialog, index ->
                chooseDirection(choices[index].key)
                dialog.dismiss()
            }
            .setNegativeButton(R.string.tec_close, null)
            .show()
    }

    private fun chooseDirection(key: String) {
        if (directionKey == key || directionsLoading) return
        val keep = selectedCourse?.key
        setDirection(key)
        bindDirections()
        showCourses(keep)
    }

    private fun setDirection(key: String) {
        directionKey = key
        directionChanged(key)
    }

    private fun showCourses(preferredKey: TecTripKey?) {
        val all = directionKey == null || directionKey == ALL_DIRECTIONS
        val courses = dayCourses.filter { all || it.direction == directionKey }.map(DirectedCourse::course)
        departureChips.removeAllViews()
        departureStrip.isVisible = courses.isNotEmpty()
        val current = preferredDeparture(courses, preferredKey)
        if (current == null) {
            selectedCourse = null
            tripActions.isVisible = false
            clearStops()
            status.isVisible = true
            status.setText(if (all) R.string.line_courses_empty else R.string.line_courses_direction_empty)
            return
        }

        // The direction header names the usual destination: only other destinations are shown on the chips.
        val usual = courses.groupingBy { normalizeTecSearch(it.destination) }.eachCount().maxByOrNull { it.value }?.key
        val times = courses.groupingBy { lineCourseTime(activity, it.departure, day) }.eachCount()
        var activeChip: Button? = null
        courses.forEach { course ->
            val time = lineCourseTime(activity, course.departure, day)
            val chip = departureChip(course, time, normalizeTecSearch(course.destination) != usual, times.getValue(time) > 1)
            departureChips.addView(chip, LinearLayout.LayoutParams(WRAP_CONTENT, MATCH_PARENT).apply { marginEnd = dp(8) })
            if (course.key == current.key) activeChip = chip
        }
        markCancelled()
        updateAlertsButton()
        selectDeparture(current, checkNotNull(activeChip), alignStart = true)
    }

    private fun preferredDeparture(courses: List<TecLineCourse>, preferredKey: TecTripKey?): TecLineCourse? {
        val now = Instant.now()
        return courses.firstOrNull { it.key == preferredKey }
            ?: if (day == now.atZone(tecZone).toLocalDate()) {
                courses.firstOrNull { it.departure >= now } ?: courses.lastOrNull()
            } else courses.firstOrNull()
    }

    private fun departureChip(course: TecLineCourse, time: String, showDestination: Boolean, showOrigin: Boolean): Button {
        return actionButton(ink).apply {
            val details = buildList {
                if (showDestination && course.destination.isNotBlank()) add("→ " + course.destination)
                if (showOrigin && course.origin.isNotBlank()) add(activity.getString(R.string.line_courses_origin, course.origin))
            }
            text = android.text.SpannableStringBuilder(time).apply {
                for (detail in details) {
                    append("\n")
                    val start = length
                    append(detail)
                    setSpan(android.text.style.AbsoluteSizeSpan(12, true), start, length, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                }
            }
            maxLines = 1 + details.size
            ellipsize = android.text.TextUtils.TruncateAt.END
            maxWidth = dp(128)
            textSize = 15f
            minWidth = dp(70)
            setPaddingRelative(dp(12), dp(8), dp(12), dp(8))
            contentDescription = listOf(time, course.destination, course.origin.takeIf(String::isNotBlank)?.let {
                activity.getString(R.string.line_courses_origin, it)
            }).filterNotNull().filter(String::isNotBlank).joinToString(", ")
            tooltipText = contentDescription
            tag = course.key
            setTag(R.id.line_course_description, contentDescription.toString())
            setOnClickListener { selectDeparture(course, this) }
        }
    }

    private fun selectDeparture(course: TecLineCourse, chip: Button, alignStart: Boolean = false) {
        for (index in 0 until departureChips.childCount) {
            val option = departureChips.getChildAt(index) as Button
            val active = option === chip
            option.isSelected = active
            option.setTextColor(if (active) white else ink)
            option.background = RippleDrawable(ColorStateList.valueOf(if (active) 0x44FFFFFF else 0x20214FE2),
                rounded(if (active) primary else surface, 12), null)
        }
        departureChips.doOnLayout {
            if (alignStart && chip.parent === departureChips && chip.isSelected) {
                val gap = dp(16)
                val offset = if (departureStrip.layoutDirection == View.LAYOUT_DIRECTION_RTL) {
                    chip.right + gap - departureStrip.width
                } else chip.left - gap
                departureStrip.scrollTo(offset, 0)
            }
        }

        val alreadySelected = selectedCourse?.key == course.key
        selectedCourse = course
        tripActions.isVisible = true
        val destination = course.destination.takeIf(String::isNotBlank)?.let {
            activity.getString(R.string.line_courses_direction_to, it)
        }
        departure.text = when {
            destination != null && destination != directionPicker.text -> destination
            course.origin.isNotBlank() -> activity.getString(R.string.line_courses_origin, course.origin)
            else -> activity.getString(R.string.line_course_scheduled)
        }
        if (alreadySelected && (stops.isNotEmpty() || stopsLoading?.isActive == true)) return
        clearStops()
        status.setText(R.string.line_courses_loading_stops)
        status.isVisible = true
        stopsLoading = scope.launch {
            stops = loadStops(course.key)
            status.isVisible = stops.isEmpty()
            status.setText(R.string.tec_trip_missing)
            stopsHeader.isVisible = stops.isNotEmpty()
            adapter.notifyDataSetChanged()
        }
    }

    private fun clearStops() {
        stopsLoading?.cancel()
        stops = emptyList()
        stopsHeader.isVisible = false
        adapter.notifyDataSetChanged()
    }

    private fun openTrip(stop: TecTripStop) {
        val course = selectedCourse ?: return
        dismiss()
        select(course, stop)
    }

    private fun showCalendar() {
        val minimum = firstDay ?: return
        val maximum = lastDay ?: return
        DatePickerDialog(activity, { _, year, month, date -> showDay(LocalDate.of(year, month + 1, date)) },
            day.year, day.monthValue - 1, day.dayOfMonth).apply {
            fun milliseconds(date: LocalDate) = Calendar.getInstance().apply {
                clear()
                set(date.year, date.monthValue - 1, date.dayOfMonth)
            }.timeInMillis
            datePicker.minDate = milliseconds(minimum)
            datePicker.maxDate = milliseconds(maximum)
            show()
        }
    }

    private fun actionButton(color: Int, action: (() -> Unit)? = null) = Button(activity).apply {
        isAllCaps = false
        minWidth = 0
        minHeight = dp(48)
        maxLines = 3
        ellipsize = TextUtils.TruncateAt.END
        textSize = 14f
        setTypeface(typeface, Typeface.BOLD)
        setPaddingRelative(dp(10), dp(6), dp(10), dp(6))
        backgroundTintList = null
        stateListAnimator = null
        setTextColor(color)
        background = ripple()
        action?.let { setOnClickListener { it() } }
    }

    private fun updateArrows() {
        date.isEnabled = firstDay != null && lastDay != null
        previous.isEnabled = firstDay?.let { day > it } == true
        next.isEnabled = lastDay?.let { day < it } == true
        previous.alpha = if (previous.isEnabled) 1f else 0.35f
        next.alpha = if (next.isEnabled) 1f else 0.35f
    }

    private fun arrow(description: Int, reverse: Boolean = false, action: () -> Unit) =
        iconButton(R.drawable.ic_tec_search_back, description, ink, action).apply { if (reverse) rotation = 180f }

    private fun iconButton(icon: Int, description: Int, color: Int, action: () -> Unit) = ImageButton(activity).apply {
        setImageResource(icon)
        setColorFilter(color)
        contentDescription = activity.getString(description)
        tooltipText = contentDescription
        background = ripple()
        scaleType = android.widget.ImageView.ScaleType.CENTER
        setOnClickListener { action() }
    }

    private fun ripple() = RippleDrawable(ColorStateList.valueOf(0x20214FE2), null, GradientDrawable().apply {
        cornerRadius = dp(10).toFloat()
        setColor(white)
    })

    private fun divider() = View(activity).apply {
        setBackgroundColor(rule)
        layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, dp(1))
    }

    private fun text(size: Int, color: Int, bold: Boolean = false) = TextView(activity).apply {
        textSize = size.toFloat()
        setTextColor(color)
        if (bold) setTypeface(typeface, Typeface.BOLD)
    }

    private fun dp(value: Int) = (value * activity.resources.displayMetrics.density).roundToInt()

    private inner class StopRow : LinearLayout(activity) {
        private val time = text(14, primary, true)
        private val name = text(16, ink)
        private val marker = StopMarker()
        private val chevron = android.widget.ImageView(activity).apply {
            setImageResource(R.drawable.ic_tec_search_chevron)
            setColorFilter(muted)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }

        init {
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(52)
            setPaddingRelative(dp(16), 0, dp(12), 0)
            addView(time, LinearLayout.LayoutParams(hourWidth, WRAP_CONTENT))
            addView(marker, LinearLayout.LayoutParams(dp(22), MATCH_PARENT))
            name.setPaddingRelative(dp(6), dp(10), dp(6), dp(10))
            addView(name, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            addView(chevron, LinearLayout.LayoutParams(dp(24), dp(24)))
        }

        fun bind(stop: TecTripStop, first: Boolean, last: Boolean) {
            time.text = stop.scheduled?.let { lineCourseTime(activity, it, day) }
                ?: activity.getString(R.string.tec_trip_missing_time)
            name.text = stop.name
            name.typeface = if (first || last) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
            chevron.isVisible = stop.point != null
            marker.bind(first, last)
        }
    }

    private inner class StopMarker : View(activity) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private var first = false
        private var last = false

        fun bind(first: Boolean, last: Boolean) {
            this.first = first
            this.last = last
            invalidate()
        }

        override fun onDraw(canvas: Canvas) {
            val x = width / 2f
            val y = height / 2f
            paint.color = paleBlue
            paint.strokeWidth = dp(3).toFloat()
            canvas.drawLine(x, if (first) y else 0f, x, if (last) y else height.toFloat(), paint)
            paint.color = primary
            canvas.drawCircle(x, y, dp(if (first || last) 6 else 5).toFloat(), paint)
            if (!first && !last) {
                paint.color = white
                canvas.drawCircle(x, y, dp(3).toFloat(), paint)
            }
        }
    }

    private data class DirectedCourse(val course: TecLineCourse, val direction: String)
    private data class Direction(val key: String, val label: String)

    private companion object {
        const val ALL_DIRECTIONS = "all"
        const val UNKNOWN_DIRECTION = "unknown"
        val DATE: DateTimeFormatter = DateTimeFormatter.ofPattern("EEEE d MMMM yyyy", Locale.FRANCE)
        val SHORT_DATE: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM", Locale.FRANCE)
    }
}

private val courseClock = DateTimeFormatter.ofPattern("HH:mm", Locale.FRANCE)

internal fun lineCourseTime(activity: Activity, time: Instant, day: LocalDate): String {
    val local = time.atZone(tecZone)
    val hour = courseClock.format(local)
    val offset = ChronoUnit.DAYS.between(day, local.toLocalDate())
    return if (offset == 0L) hour else activity.getString(R.string.line_courses_day_offset, hour, offset)
}
