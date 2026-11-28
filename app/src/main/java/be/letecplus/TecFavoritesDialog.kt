package be.letecplus

import android.app.Activity
import android.app.Dialog
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.annotation.StringRes
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import be.letecplus.tec.FavoriteJourney
import be.letecplus.tec.FavoriteLine
import be.letecplus.tec.TecMode
import be.letecplus.tec.TecStop
import kotlin.math.roundToInt

internal class TecFavoritesDialog(
    private val activity: Activity,
    private val onLine: (FavoriteLine) -> Unit,
    private val onJourney: (FavoriteJourney) -> Unit,
    private val onStop: (TecStop) -> Unit,
    private val removeLine: (FavoriteLine) -> Unit,
    private val removeJourney: (FavoriteJourney) -> Unit,
    private val removeStop: (TecStop) -> Unit,
    private val editAlert: (FavoriteJourney) -> Unit,
    closed: () -> Unit,
) : Dialog(activity, R.style.AppTheme) {
    private val ink = activity.getColor(R.color.explorer_text)
    private val muted = activity.getColor(R.color.explorer_muted)
    private val primary = activity.getColor(R.color.transit_primary)
    private val paper = activity.getColor(R.color.explorer_background)
    private val border = activity.getColor(R.color.explorer_line)
    private val lineList = card()
    private val journeyList = card()
    private val stopList = card()
    private var shownLines: List<FavoriteLine>? = null
    private var shownJourneys: List<FavoriteJourney>? = null
    private var shownAlerts: Map<String, String>? = null
    private var shownStops: List<TecStop>? = null

    init {
        setTitle(R.string.tec_favorites)
        setOnDismissListener { closed() }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val page = column().apply {
            setBackgroundColor(paper)
            addView(TransitUi(activity).pageHeader(text(25, ink, bold = true).apply { setText(R.string.tec_favorites) }, ::dismiss))
            addView(ScrollView(activity).apply {
                addView(column().apply {
                    setPadding(dp(16), dp(12), dp(16), dp(24))
                    addView(section(R.string.tec_favorite_stops, stopList))
                    addView(section(R.string.tec_favorite_lines, lineList), LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
                        .apply { topMargin = dp(16) })
                    addView(section(R.string.tec_favorite_journeys, journeyList), LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
                        .apply { topMargin = dp(16) })
                })
            }, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        }
        fitTransitPage(page)
    }

    fun render(
        lines: List<FavoriteLine>, journeys: List<FavoriteJourney>, stops: List<TecStop>,
        alerts: Map<String, String> = emptyMap(),
    ) {
        if (shownStops != stops) {
            shownStops = stops
            stopList.removeAllViews()
            if (stops.isEmpty()) stopList.addView(emptyText(R.string.tec_favorite_stops_empty))
            stops.forEach { stop ->
                appendRow(stopList, FavoriteRow(stop.name, activity.getString(R.string.nearby_departures),
                    R.string.tec_favorite_stop_remove, open = { onStop(stop) }, remove = { removeStop(stop) }))
            }
        }
        if (shownLines != lines) {
            shownLines = lines
            lineList.removeAllViews()
            if (lines.isEmpty()) lineList.addView(emptyText(R.string.tec_favorite_lines_empty))
            lines.forEach { line ->
                val label = activity.getString(R.string.tec_line_filter, line.label)
                val mode = activity.getString(if (line.mode == TecMode.METRO) R.string.tec_search_metro else R.string.tec_search_bus)
                val detail = (listOf(mode) + line.directions.filter(String::isNotBlank).distinct().take(2)).joinToString(" · ")
                appendRow(lineList, FavoriteRow(label, detail, R.string.tec_favorite_line_remove,
                    open = { onLine(line) }, remove = { removeLine(line) }))
            }
        }
        if (shownJourneys != journeys || shownAlerts != alerts) {
            shownJourneys = journeys
            shownAlerts = alerts
            journeyList.removeAllViews()
            if (journeys.isEmpty()) journeyList.addView(emptyText(R.string.tec_favorite_journeys_empty))
            journeys.forEach { journey ->
                val alert = alerts[journey.key].orEmpty()
                val bell = iconButton(
                    if (alert.isEmpty()) R.drawable.ic_journey_alert else R.drawable.ic_journey_alert_on,
                    listOf(activity.getString(R.string.journey_alert_edit), journey.title, alert)
                        .filter(String::isNotBlank).joinToString(". "),
                    primary,
                ) { editAlert(journey) }
                appendRow(journeyList, FavoriteRow(journey.title, alert, R.string.tec_favorite_journey_remove,
                    open = { onJourney(journey) }, remove = { removeJourney(journey) }, extra = bell))
            }
        }
    }

    private fun section(@StringRes title: Int, list: LinearLayout) = column().apply {
        addView(text(15, primary, bold = true).apply {
            setText(title)
            setPadding(dp(4), dp(8), dp(4), dp(8))
            ViewCompat.setAccessibilityHeading(this, true)
        })
        addView(list, MATCH_PARENT, WRAP_CONTENT)
    }

    private fun card() = column().apply {
        background = GradientDrawable().apply {
            setColor(Color.WHITE)
            cornerRadius = dp(14).toFloat()
            setStroke(dp(1), border)
        }
        clipToOutline = true
    }

    private fun appendRow(list: LinearLayout, row: FavoriteRow) {
        if (list.childCount > 0) list.addView(View(activity).apply { setBackgroundColor(border) }, MATCH_PARENT, dp(1))
        list.addView(row, MATCH_PARENT, WRAP_CONTENT)
    }

    private fun emptyText(@StringRes resource: Int) = text(14, muted).apply {
        setText(resource)
        setPadding(dp(16), dp(14), dp(16), dp(14))
    }

    private fun iconButton(icon: Int, description: String, tint: Int, action: () -> Unit) = ImageButton(activity).apply {
        setImageResource(icon)
        setColorFilter(tint)
        scaleType = ImageView.ScaleType.CENTER
        contentDescription = description
        tooltipText = description
        background = ripple()
        setOnClickListener { action() }
    }

    private fun ripple() = RippleDrawable(ColorStateList.valueOf(0x20214FE2), null, GradientDrawable().apply {
        setColor(Color.WHITE)
        cornerRadius = dp(10).toFloat()
    })

    private fun column() = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }

    private fun text(size: Int, color: Int, bold: Boolean = false) = TextView(activity).apply {
        textSize = size.toFloat()
        setTextColor(color)
        if (bold) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    }

    private fun dp(value: Int) = (value * activity.resources.displayMetrics.density).roundToInt()

    private inner class FavoriteRow(
        private val title: String,
        private val detail: String,
        @StringRes removeAction: Int,
        open: () -> Unit,
        remove: () -> Unit,
        extra: View? = null,
    ) : LinearLayout(activity) {
        private val openArea = LinearLayout(activity).apply {
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(52)
            background = ripple()
            isFocusable = true
            setOnClickListener { open() }
            ViewCompat.setAccessibilityDelegate(this, object : AccessibilityDelegateCompat() {
                override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
                    super.onInitializeAccessibilityNodeInfo(host, info)
                    info.className = Button::class.java.name
                }
            })
            addView(column().apply {
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                setPaddingRelative(dp(16), dp(10), dp(8), dp(10))
                addView(text(17, ink, bold = true).apply { text = title })
                if (detail.isNotBlank()) addView(text(13, muted).apply { text = detail })
            }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            addView(ImageView(activity).apply {
                setImageResource(R.drawable.ic_tec_search_chevron)
                setColorFilter(muted)
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, dp(18), dp(18))
            setPaddingRelative(0, 0, dp(8), 0)
        }

        init {
            gravity = Gravity.CENTER_VERTICAL
            openArea.contentDescription = listOf(title, detail).filter(String::isNotBlank).joinToString(". ")
            addView(openArea, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            extra?.let { addView(it, dp(48), dp(48)) }
            val removalDescription = listOf(activity.getString(removeAction), title, detail)
                .filter(String::isNotBlank).joinToString(". ")
            addView(iconButton(R.drawable.ic_tec_favorite_filled, removalDescription, primary, remove), dp(48), dp(48))
        }
    }
}
