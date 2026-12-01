package be.letecplus

import android.app.Activity
import android.content.Context
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentDialog
import androidx.activity.addCallback
import androidx.core.view.ViewCompat
import be.letecplus.tec.NearbyStop
import be.letecplus.tec.JourneyPlace
import be.letecplus.tec.SchedulePreparation
import be.letecplus.tec.StopBoard
import be.letecplus.tec.StopDeparture
import be.letecplus.tec.TecMode
import be.letecplus.tec.TecPoint
import be.letecplus.tec.TecStop
import be.letecplus.tec.tecZone
import java.text.NumberFormat
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

internal fun NearbyStop.formatDistance(context: Context): String {
    val metres = (distanceKm * 1000).roundToInt()
    if (metres < 1000) return context.getString(R.string.nearby_distance_m, metres)
    val km = NumberFormat.getNumberInstance(Locale.FRANCE).apply { maximumFractionDigits = 1 }.format(distanceKm)
    return context.getString(R.string.nearby_distance_km, km)
}

internal class NearbyStopsDialog(
    activity: Activity,
    initial: NearbyStop?,
    savedStop: TecStop?,
    private val center: TecPoint,
    state: Bundle?,
    private val preparation: StateFlow<SchedulePreparation>,
    private val loadStops: suspend () -> List<NearbyStop>?,
    private val loadBoard: suspend (NearbyStop) -> StopBoard?,
    private val isFavorite: (NearbyStop) -> Boolean,
    private val toggleFavorite: (NearbyStop) -> Boolean,
    private val plan: (TecStop, asOrigin: Boolean) -> Unit,
    private val openDeparture: (StopDeparture) -> Unit,
    closed: () -> Unit,
) : ComponentDialog(activity, R.style.AppTheme) {
    private val ui = TransitUi(activity)
    private val scope = MainScope()
    private var work: Job? = null
    private var selected = initial
    private var pendingStop = savedStop
    private val backToList = state?.getBoolean("back_to_list") ?: (initial == null && savedStop == null)
    private var list: List<NearbyStop>? = null
    private var listScroll = state?.getInt("list_scroll") ?: 0
    private var loading: TextView? = null
    private val title = ui.text("", 25, ui.ink, true)
    private val content = ui.column().apply { setPadding(ui.dp(16), ui.dp(6), ui.dp(16), ui.dp(20)) }
    private val scroll = ScrollView(activity).apply { addView(content) }

    init {
        setOnDismissListener { scope.cancel(); closed() }
        onBackPressedDispatcher.addCallback(this) { back() }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val page = ui.column().apply {
            setBackgroundColor(ui.paper)
            addView(ui.pageHeader(title, ::back))
            addView(scroll, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        }
        fitTransitPage(page)
        scope.launch { preparation.collect { loading?.setText(progressText(it)) } }
        refresh()
    }

    fun setForeground(active: Boolean) {
        if (!isShowing) return
        if (active) refresh() else work?.cancel()
    }

    /** New timetables are installed: reload the departures shown, keeping the selected stop. */
    fun scheduleUpdated() {
        if (isShowing && selected != null) refresh()
    }

    fun browsingState() = Bundle().apply {
        val stop = selected?.main ?: pendingStop
        stop?.let { putBundle("stop", JourneyPlace(it.name, it.point, it).toState()) }
        putDouble("lat", center.latitude)
        putDouble("lon", center.longitude)
        putBoolean("back_to_list", backToList)
        putInt("list_scroll", if (selected == null) scroll.scrollY else listScroll)
    }

    private fun refresh() {
        work?.cancel()
        loading = null
        val stop = selected
        if (stop != null) showStop(stop) else showList()
    }

    private fun back() {
        if (selected != null && backToList) {
            selected = null
            refresh()
        } else dismiss()
    }

    private fun showList() = with(ui) {
        title.setText(R.string.explorer_nearby)
        content.removeAllViews()
        content.addView(text(context.getString(R.string.nearby_radius), 15, muted), block(5))
        val result = column()
        content.addView(result, block(16))
        work = scope.launch {
            if (list == null) {
                showLoading(result)
                list = loadStops()
                loading = null
            }
            val savedStop = pendingStop
            if (savedStop != null) {
                pendingStop = null
                selected = list?.firstOrNull { area -> area.platforms.any { it.id == savedStop.id } }
                    ?: NearbyStop(savedStop, 0.0, listOf(savedStop))
                refresh()
                return@launch
            }
            val areas = list
            result.removeAllViews()
            when {
                areas == null -> unavailable(result) { refresh() }
                areas.isEmpty() -> result.addView(note(R.string.nearby_empty))
                else -> {
                    result.background = shape(white, 18, line)
                    result.clipToOutline = true
                    areas.forEachIndexed { index, area ->
                        if (index > 0) result.addView(rule(), MATCH_PARENT, dp(1))
                        val distance = area.formatDistance(context)
                        val platforms = platformsText(area)
                        result.addView(row().apply {
                            background = ripple(Color.TRANSPARENT, 0)
                            minimumHeight = dp(62)
                            setPaddingRelative(dp(12), dp(10), dp(10), dp(10))
                            addView(icon(R.drawable.ic_explorer_pin, primary).apply { background = shape(soft, 12) }, dp(36), dp(36))
                            addView(column().apply {
                                addView(text(area.main.name, 16, ink, true))
                                addView(text(platforms, 13, muted), block(3))
                            }, grow().apply { marginStart = dp(10); marginEnd = dp(6) })
                            addView(text(distance, 14, primary, true))
                            addView(icon(R.drawable.ic_tec_search_chevron, muted), dp(20), dp(24))
                            transitAction(listOf(area.main.name, distance, platforms).joinToString(". ")) {
                                listScroll = scroll.scrollY
                                selected = area
                                refresh()
                            }
                        })
                    }
                }
            }
            scroll.post { scroll.scrollTo(0, listScroll) }
        }
    }

    private fun showStop(area: NearbyStop) = with(ui) {
        title.setText(R.string.tec_trip_stop)
        content.removeAllViews()
        scroll.scrollTo(0, 0)
        content.addView(column().apply {
            addView(row().apply {
                addView(column().apply {
                    addView(text(area.main.name, 25, ink, true).apply { ViewCompat.setAccessibilityHeading(this, true) })
                    addView(text(platformsText(area), 14, muted), block(4))
                }, grow().apply { marginEnd = dp(10) })
                val star = iconButton(R.drawable.ic_tec_favorite, R.string.tec_favorite_stop_add) {}
                fun update(saved: Boolean) {
                    star.setImageResource(if (saved) R.drawable.ic_tec_favorite_filled else R.drawable.ic_tec_favorite)
                    star.setColorFilter(if (saved) primary else muted)
                    star.background = ripple(if (saved) lime else white, 16, if (saved) null else line)
                    star.isSelected = saved
                    star.contentDescription = context.getString(if (saved) R.string.tec_favorite_stop_remove else R.string.tec_favorite_stop_add)
                    star.tooltipText = star.contentDescription
                }
                update(isFavorite(area))
                star.setOnClickListener { update(toggleFavorite(area)) }
                addView(star, dp(48), dp(48))
            })
            // Two equal outlined actions with icons: a filled button next to a light one read as tabs.
            addView(row().apply {
                addView(journeyAction(R.string.nearby_from, R.drawable.ic_journey_board) { plan(area.main, true) }, grow())
                addView(journeyAction(R.string.nearby_arrive, R.drawable.ic_journey_alight) { plan(area.main, false) },
                    grow().apply { marginStart = dp(8) })
            }, block(14))
        })
        content.addView(rule(), LinearLayout.LayoutParams(MATCH_PARENT, dp(1)).apply { topMargin = dp(18) })
        val result = column()
        content.addView(row().apply {
            addView(text(context.getString(R.string.nearby_departures), 21, ink, true).apply {
                ViewCompat.setAccessibilityHeading(this, true)
            }, grow())
            addView(iconButton(R.drawable.ic_refresh_departures, R.string.nearby_refresh) {
                work?.cancel()
                startBoard(area, result)
            }, dp(48), dp(48))
        }, block(16))
        content.addView(text(context.getString(R.string.nearby_period), 14, muted), block(4))
        content.addView(result, block(12))
        startBoard(area, result)
    }

    private fun startBoard(area: NearbyStop, result: LinearLayout) {
        showLoading(result)
        work = scope.launch {
            var previous: StopBoard? = null
            while (isActive) {
                val board = loadBoard(area)
                loading = null
                if (board == null || previous != board) {
                    result.removeAllViews()
                    when {
                        board == null -> unavailable(result) { refresh() }
                        !board.covered -> result.addView(note(R.string.tec_schedule_outdated))
                        board.departures.isEmpty() -> result.addView(note(R.string.nearby_departures_empty))
                        else -> drawDepartures(result, board.departures)
                    }
                    previous = board
                }
                if (board == null) break
                delay(60_000)
            }
        }
    }

    private fun drawDepartures(result: LinearLayout, entries: List<StopDeparture>) = with(ui) {
        result.background = shape(white, 18, line)
        result.clipToOutline = true
        val today = LocalDate.now(tecZone)
        for ((index, entry) in entries.withIndex()) {
            if (index > 0) result.addView(rule(), MATCH_PARENT, dp(1))
            val hour = HOUR.format(entry.time)
            val clock = if (entry.time.atZone(tecZone).toLocalDate() == today) hour else context.getString(R.string.nearby_tomorrow, hour)
            val direction = entry.direction.ifBlank { context.getString(R.string.nearby_direction_missing) }
            result.addView(row().apply {
                minimumHeight = dp(56)
                background = ripple(Color.TRANSPARENT, 0)
                setPaddingRelative(dp(12), dp(9), dp(10), dp(9))
                addView(text(entry.line, 15, white, true).apply {
                    minimumWidth = dp(38)
                    gravity = Gravity.CENTER
                    setPadding(dp(7), dp(6), dp(7), dp(6))
                    background = shape(if (entry.mode == TecMode.METRO) context.getColor(R.color.journey_metro) else forest, 8)
                })
                addView(text(direction, 15, ink, true), grow().apply { marginStart = dp(10); marginEnd = dp(8) })
                addView(text(clock, 16, primary, true))
                addView(icon(R.drawable.ic_tec_search_chevron, muted), dp(18), dp(24))
                transitAction(context.getString(R.string.tec_departure_row, clock, entry.line, direction)) { openDeparture(entry) }
            })
        }
    }

    private fun progressText(state: SchedulePreparation) = when (state) {
        SchedulePreparation.WAITING_FOR_WIFI -> R.string.tec_schedule_waiting_wifi
        SchedulePreparation.DOWNLOADING -> R.string.tec_schedule_downloading
        SchedulePreparation.IMPORTING -> R.string.tec_schedule_importing
        SchedulePreparation.IDLE -> R.string.tec_schedule_loading
    }

    private fun showLoading(result: LinearLayout) {
        result.removeAllViews()
        loading = note(progressText(preparation.value)).also { result.addView(it) }
    }

    private fun unavailable(result: LinearLayout, retry: () -> Unit) {
        val resource = if (preparation.value == SchedulePreparation.WAITING_FOR_WIFI) R.string.tec_schedule_waiting_wifi
            else R.string.tec_schedule_unavailable
        result.addView(note(resource))
        result.addView(action(R.string.nearby_retry, ui.soft, ui.ink, retry), ui.block(6))
    }

    private fun platformsText(area: NearbyStop) = context.resources.getQuantityString(
        R.plurals.nearby_platforms, area.platforms.size, area.platforms.size)

    private fun note(resource: Int) = with(ui) {
        text(context.getString(resource), 15, muted).apply {
            setPadding(dp(15), dp(14), dp(15), dp(14))
            background = shape(white, 16, line)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
    }

    /** Opens the journey planner; styled as a button (icon and outline), not as a tab. */
    private fun journeyAction(label: Int, icon: Int, run: () -> Unit) = with(ui) {
        action(label, white, primary, run).apply {
            background = ripple(white, 12, line)
            setCompoundDrawablesRelativeWithIntrinsicBounds(icon, 0, 0, 0)
            compoundDrawablePadding = dp(6)
            compoundDrawableTintList = android.content.res.ColorStateList.valueOf(primary)
            setPadding(dp(12), dp(5), dp(12), dp(5))
            maxLines = 2
        }
    }

    private fun action(label: Int, fill: Int, color: Int, run: () -> Unit) = with(ui) {
        Button(context).apply {
            setText(label)
            isAllCaps = false
            textSize = 15f
            setTextColor(color)
            minimumHeight = dp(48)
            minHeight = dp(48)
            minWidth = 0
            setPadding(dp(8), dp(5), dp(8), dp(5))
            stateListAnimator = null
            background = ripple(fill, 12)
            setOnClickListener { run() }
        }
    }

    private companion object {
        val HOUR: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm", Locale.FRANCE).withZone(tecZone)
    }
}
