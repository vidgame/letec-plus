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
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import be.letecplus.tec.FavoriteBus
import be.letecplus.tec.FavoriteLine
import be.letecplus.tec.TecMode
import kotlin.math.roundToInt

internal class TecFavoritesDialog(
    private val activity: Activity,
    private val onLine: (FavoriteLine) -> Unit,
    private val onBus: (FavoriteBus) -> Unit,
    private val removeLine: (FavoriteLine) -> Unit,
    private val removeBus: (FavoriteBus) -> Unit,
    closed: () -> Unit,
) : Dialog(activity, R.style.AppTheme) {
    private val ink = activity.getColor(R.color.explorer_text)
    private val muted = activity.getColor(R.color.explorer_muted)
    private val primary = activity.getColor(R.color.transit_primary)
    private val paper = activity.getColor(R.color.explorer_background)
    private val border = activity.getColor(R.color.explorer_line)
    private val liveColor = activity.getColor(R.color.trip_on_time)
    private val lineList = card()
    private val busList = card()
    private var shownLines: List<FavoriteLine>? = null
    private var shownBuses: List<FavoriteBus>? = null
    private var busRows = emptyMap<String, FavoriteRow>()

    init {
        setTitle(R.string.tec_favorites)
        setOnDismissListener { closed() }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val page = column().apply {
            setBackgroundColor(paper)
            addView(LinearLayout(activity).apply {
                gravity = Gravity.CENTER_VERTICAL
                setBackgroundColor(Color.WHITE)
                addView(iconButton(R.drawable.ic_tec_search_back, activity.getString(R.string.tec_close), ink) {
                    dismiss()
                }, LinearLayout.LayoutParams(dp(56), dp(56)))
                addView(text(22, ink, bold = true).apply {
                    setText(R.string.tec_favorites)
                    ViewCompat.setAccessibilityHeading(this, true)
                })
            })
            addView(ScrollView(activity).apply {
                addView(column().apply {
                    setPadding(dp(16), dp(12), dp(16), dp(24))
                    addView(section(R.string.tec_favorite_lines, lineList))
                    addView(section(R.string.tec_favorite_buses, busList), LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
                        .apply { topMargin = dp(16) })
                })
            }, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        }
        setContentView(page)
        window?.let {
            it.setLayout(MATCH_PARENT, MATCH_PARENT)
            WindowCompat.setDecorFitsSystemWindows(it, false)
            WindowCompat.getInsetsController(it, page).apply {
                isAppearanceLightStatusBars = true
                isAppearanceLightNavigationBars = true
            }
        }
        ViewCompat.setOnApplyWindowInsetsListener(page) { view, insets ->
            val area = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(area.left, area.top, area.right, area.bottom)
            insets
        }
    }

    fun render(lines: List<FavoriteLine>, buses: List<FavoriteBus>, liveBuses: Set<String>, refreshing: Boolean) {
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
        if (shownBuses != buses) {
            shownBuses = buses
            busList.removeAllViews()
            if (buses.isEmpty()) busList.addView(emptyText(R.string.tec_favorite_buses_empty))
            busRows = buses.associate { bus ->
                val title = activity.getString(R.string.tec_favorite_bus_id, bus.displayId)
                val line = bus.line.takeIf(String::isNotBlank)?.let { activity.getString(R.string.tec_line_filter, it) }.orEmpty()
                val route = listOf(line, bus.headsign).filter(String::isNotBlank).joinToString(" · ")
                val detail = if (route.isBlank()) "" else activity.getString(R.string.tec_favorite_bus_last_route, route)
                val row = FavoriteRow(title, detail, R.string.tec_favorite_bus_remove,
                    open = { onBus(bus) }, remove = { removeBus(bus) })
                appendRow(busList, row)
                bus.vehicleId to row
            }
        }
        busRows.forEach { (id, row) ->
            val live = id in liveBuses
            val status = when {
                live -> R.string.tec_favorite_bus_live
                refreshing -> R.string.tec_favorite_bus_refreshing
                else -> R.string.tec_favorite_bus_unavailable
            }
            row.showStatus(status, live)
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
    ) : LinearLayout(activity) {
        private val status = text(13, muted).apply { visibility = View.GONE }
        private var currentStatus: Int? = null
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
                addView(status)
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
            updateDescription()
            addView(openArea, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            val removalDescription = listOf(activity.getString(removeAction), title, detail)
                .filter(String::isNotBlank).joinToString(". ")
            addView(iconButton(R.drawable.ic_tec_favorite_filled, removalDescription, primary, remove), dp(48), dp(48))
        }

        fun showStatus(@StringRes resource: Int, live: Boolean) {
            if (currentStatus == resource) return
            currentStatus = resource
            status.setText(resource)
            status.setTextColor(if (live) liveColor else muted)
            status.visibility = View.VISIBLE
            updateDescription()
        }

        private fun updateDescription() {
            openArea.contentDescription = listOf(title, detail, status.text).filter(CharSequence::isNotBlank).joinToString(". ")
        }
    }
}
