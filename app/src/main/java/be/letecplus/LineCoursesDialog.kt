package be.letecplus

import android.app.Activity
import android.app.Dialog
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.BaseAdapter
import android.widget.Button
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import be.letecplus.tec.TecLineCourse
import be.letecplus.tec.TecLineDay
import be.letecplus.tec.tecZone
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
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
    private val dayChanged: (LocalDate) -> Unit,
    private val select: (TecLineCourse) -> Unit,
    showLine: () -> Unit,
    closed: () -> Unit,
) : Dialog(activity, R.style.AppTheme) {
    private val scope = MainScope()
    private var loading: Job? = null
    private var alertMessages = emptyList<String>()
    private var day = initialDay
    private var firstDay: LocalDate? = null
    private var lastDay: LocalDate? = null
    private val primary = activity.getColor(R.color.transit_primary)
    private val ink = activity.getColor(R.color.explorer_text)
    private val muted = activity.getColor(R.color.explorer_muted)
    private val rule = activity.getColor(R.color.explorer_line)
    private val white = Color.WHITE
    private val date = text(17, ink, true).apply {
        gravity = Gravity.CENTER
        ViewCompat.setAccessibilityHeading(this, true)
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val previous = arrow(R.string.line_courses_previous) { showDay(day.minusDays(1)) }
    private val next = arrow(R.string.line_courses_next, reverse = true) { showDay(day.plusDays(1)) }
    private val status = text(14, muted).apply {
        setPadding(dp(16), dp(12), dp(16), dp(12))
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val alertsButton = Button(activity).apply {
        isVisible = false
        setText(R.string.tec_line_alerts)
        setTextColor(ink)
        setTypeface(typeface, Typeface.BOLD)
        textSize = 16f
        isAllCaps = false
        minHeight = dp(52)
        gravity = Gravity.CENTER_VERTICAL or Gravity.START
        setPaddingRelative(dp(16), dp(8), dp(16), dp(8))
        setCompoundDrawablesRelativeWithIntrinsicBounds(android.R.drawable.ic_dialog_alert, 0, 0, 0)
        compoundDrawableTintList = ColorStateList.valueOf(ink)
        compoundDrawablePadding = dp(12)
        backgroundTintList = null
        stateListAnimator = null
        background = RippleDrawable(ColorStateList.valueOf(0x22000000), GradientDrawable().apply {
            setColor(0xFFFFDB62.toInt())
            cornerRadius = dp(12).toFloat()
        }, null)
        setOnClickListener { showAlerts() }
    }
    private var courses = emptyList<TecLineCourse>()
    private val adapter = object : BaseAdapter() {
        override fun getCount() = courses.size
        override fun getItem(position: Int) = courses[position]
        override fun getItemId(position: Int) = position.toLong()
        override fun getView(position: Int, convertView: View?, parent: ViewGroup): View =
            ((convertView as? CourseRow) ?: CourseRow()).apply { bind(getItem(position)) }
    }
    private val list = ListView(activity).apply {
        adapter = this@LineCoursesDialog.adapter
        divider = GradientDrawable().apply { setColor(rule) }
        dividerHeight = dp(1)
        setOnItemClickListener { _, _, index, _ ->
            val course = courses[index]
            dismiss()
            select(course)
        }
    }

    init {
        val root = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(white)
            addView(LinearLayout(activity).apply {
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(8), dp(4), dp(12), dp(4))
                addView(arrow(R.string.tec_close) { dismiss() }, LinearLayout.LayoutParams(dp(48), dp(48)))
                addView(text(21, ink, true).apply {
                    setText(activity.getString(R.string.tec_line_filter, line))
                    ViewCompat.setAccessibilityHeading(this, true)
                }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(6) })
                addView(Button(activity).apply {
                    setText(R.string.line_courses_map)
                    setTextColor(primary)
                    contentDescription = activity.getString(R.string.line_courses_show_map)
                    isAllCaps = false
                    minHeight = dp(48)
                    setPadding(dp(8), 0, dp(8), 0)
                    stateListAnimator = null
                    background = ripple()
                    setOnClickListener {
                        dismiss()
                        showLine()
                    }
                })
            })
            addView(divider())
            addView(LinearLayout(activity).apply {
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(10), dp(4), dp(10), dp(4))
                addView(previous, LinearLayout.LayoutParams(dp(48), dp(48)))
                addView(date, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                addView(next, LinearLayout.LayoutParams(dp(48), dp(48)))
            })
            addView(alertsButton, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                setMargins(dp(16), dp(8), dp(16), dp(12))
            })
            addView(divider())
            addView(status)
            addView(list, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        }
        setContentView(root)
        window?.let {
            it.setLayout(MATCH_PARENT, MATCH_PARENT)
            WindowCompat.setDecorFitsSystemWindows(it, false)
            WindowCompat.getInsetsController(it, root).isAppearanceLightStatusBars = true
            WindowCompat.getInsetsController(it, root).isAppearanceLightNavigationBars = true
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val area = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(area.left, area.top, area.right, area.bottom)
            insets
        }
        setOnDismissListener {
            scope.cancel()
            closed()
        }
        showDay(initialDay)
    }

    private fun showAlerts() {
        if (alertMessages.isEmpty()) return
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
                    alertMessages.forEach { addView(alertCard(it, yellow)) }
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
            this@LineCoursesDialog.window?.decorView?.getWindowVisibleDisplayFrame(frame)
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

    private fun showDay(target: LocalDate) {
        if (firstDay?.let { target < it } == true || lastDay?.let { target > it } == true) return
        loading?.cancel()
        alertMessages = emptyList()
        alertsButton.isVisible = false
        day = target
        dayChanged(day)
        date.text = DATE.format(day).replaceFirstChar { it.titlecase(Locale.FRANCE) }
        updateArrows()
        status.setText(R.string.line_courses_loading)
        list.isVisible = false
        loading = scope.launch {
            launch {
                alertMessages = loadAlerts(target).orEmpty()
                alertsButton.isVisible = alertMessages.isNotEmpty()
            }
            val data = load(target)
            if (data == null) {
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
            courses = data.courses
            adapter.notifyDataSetChanged()
            list.isVisible = courses.isNotEmpty()
            status.text = if (courses.isEmpty()) activity.getString(R.string.line_courses_empty)
                else activity.resources.getQuantityString(R.plurals.line_courses_count, courses.size, courses.size)
            val now = Instant.now()
            val scrollTo = if (target == now.atZone(tecZone).toLocalDate()) {
                courses.indexOfFirst { it.departure >= now }.let { if (it < 0) courses.lastIndex else it }
            } else 0
            if (courses.isNotEmpty()) list.setSelection(scrollTo.coerceAtLeast(0))
        }
    }

    private fun updateArrows() {
        previous.isEnabled = firstDay?.let { day > it } == true
        next.isEnabled = lastDay?.let { day < it } == true
        previous.alpha = if (previous.isEnabled) 1f else 0.35f
        next.alpha = if (next.isEnabled) 1f else 0.35f
    }

    private fun arrow(description: Int, reverse: Boolean = false, action: () -> Unit) = ImageButton(activity).apply {
        setImageResource(R.drawable.ic_tec_search_back)
        setColorFilter(ink)
        if (reverse) rotation = 180f
        contentDescription = activity.getString(description)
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

    private inner class CourseRow : LinearLayout(activity) {
        private val hours = text(15, primary, true)
        private val destination = text(16, ink, true)
        private val origin = text(13, muted)

        init {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(10), dp(16), dp(10))
            addView(hours)
            addView(destination)
            addView(origin)
        }

        fun bind(course: TecLineCourse) {
            hours.text = activity.getString(R.string.tec_journey_time_range,
                lineCourseTime(activity, course.departure, day), lineCourseTime(activity, course.arrival, day))
            destination.text = course.destination
            destination.isVisible = course.destination.isNotBlank()
            origin.text = activity.getString(R.string.line_courses_origin, course.origin)
            origin.isVisible = course.origin.isNotBlank()
        }
    }

    private companion object {
        val DATE: DateTimeFormatter = DateTimeFormatter.ofPattern("EEEE d MMMM yyyy", Locale.FRANCE)
    }
}

private val courseClock = DateTimeFormatter.ofPattern("HH:mm", Locale.FRANCE)

internal fun lineCourseTime(activity: Activity, time: Instant, day: LocalDate): String {
    val local = time.atZone(tecZone)
    val hour = courseClock.format(local)
    val offset = ChronoUnit.DAYS.between(day, local.toLocalDate())
    return if (offset == 0L) hour else activity.getString(R.string.line_courses_day_offset, hour, offset)
}
