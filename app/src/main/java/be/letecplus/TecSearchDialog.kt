package be.letecplus

import android.app.Activity
import android.app.AlertDialog
import android.app.Dialog
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Bundle
import android.text.InputType
import android.util.LruCache
import android.view.Gravity
import android.view.KeyEvent
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.TimePicker
import androidx.annotation.StringRes
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import androidx.core.widget.doAfterTextChanged
import be.letecplus.tec.FavoriteJourney
import be.letecplus.tec.JourneyPlace
import be.letecplus.tec.SchedulePreparation
import be.letecplus.tec.TecHttpException
import be.letecplus.tec.TecJourney
import be.letecplus.tec.TecLineSearchIndex
import be.letecplus.tec.TecMode
import be.letecplus.tec.TecPlaceResult
import be.letecplus.tec.TecSearchCatalog
import be.letecplus.tec.TecSearchLine
import be.letecplus.tec.TecStop
import be.letecplus.tec.TecStopSearchIndex
import be.letecplus.tec.TecTripKey
import be.letecplus.tec.TecVehicle
import be.letecplus.tec.normalizeTecSearch
import be.letecplus.tec.rankTecPlaceSuggestions
import be.letecplus.tec.searchTecPlaces
import be.letecplus.tec.tecZone
import java.io.IOException
import java.time.Instant
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal sealed interface DepartureLocation {
    data class Found(val place: JourneyPlace) : DepartureLocation
    data class Unavailable(@StringRes val message: Int, @StringRes val settingsAction: Int? = null) : DepartureLocation
}

internal class TecSearchDialog(
    private val activity: Activity,
    openJourney: Boolean,
    private val position: JourneyPlace?,
    private val pin: JourneyPlace?,
    private val schedulePreparation: StateFlow<SchedulePreparation>,
    prefilledFrom: JourneyPlace?,
    prefilledTo: JourneyPlace?,
    restored: Bundle?,
    private val locateDeparture: suspend () -> DepartureLocation,
    private val openLocationSettings: () -> Unit,
    private val load: suspend () -> TecSearchCatalog?,
    private val plan: suspend (JourneyPlace, JourneyPlace, Instant, (Boolean) -> Unit) -> List<TecJourney>?,
    private val selectLine: (TecSearchLine?) -> Unit,
    private val isLineFavorite: (String) -> Boolean,
    private val toggleLineFavorite: (TecSearchLine) -> Boolean,
    savedJourney: FavoriteJourney?,
    private val isJourneyFavorite: (FavoriteJourney) -> Boolean,
    private val toggleJourneyFavorite: (FavoriteJourney) -> Boolean,
    private val showJourneyMap: (TecJourney) -> Unit,
    private val positions: () -> Map<TecTripKey, TecVehicle>,
    onClosed: () -> Unit,
) : Dialog(activity, R.style.AppTheme) {
    private val scope = MainScope()
    private var planning: Job? = null
    private var locatingDeparture: Job? = null
    private lateinit var departureLocationFeedback: LinearLayout
    private var positionRefresh: Job? = null
    private var scheduleProgressLabel: TextView? = null
    private val ink = activity.getColor(R.color.explorer_text)
    private val muted = activity.getColor(R.color.explorer_muted)
    private val accent = activity.getColor(R.color.explorer_lime)
    private val primary = activity.getColor(R.color.transit_primary)
    private val rule = activity.getColor(R.color.explorer_line)
    private val paper = activity.getColor(R.color.explorer_background)
    private val white = Color.WHITE
    private var catalogLoading = true
    private var stopIndex: TecStopSearchIndex? = null
    private var lineIndex: TecLineSearchIndex? = null
    private var journey = restored?.getBoolean("journey") ?: openJourney
    private var query = restored?.getString("query").orEmpty()
    private var visibleLineCount = 40
    private val placeCache = LruCache<String, List<TecPlaceResult>>(32)
    private val nearbyPosition = position?.takeIf { it.point.nearServiceArea }
    private val origin = PlaceField(null, R.string.my_location,
        if (restored != null) restored.readPlace("origin") else savedJourney?.from ?: prefilledFrom ?: nearbyPosition,
        showShortcut = { !isCurrentLocation(it) },
    )
    private val destination = PlaceField(pin, R.string.tec_journey_pin,
        if (restored != null) restored.readPlace("destination") else savedJourney?.to ?: prefilledTo ?: pin.takeIf { openJourney })
    private var chosenTime = restored?.takeIf { it.containsKey("time") }?.getLong("time")?.let(Instant::ofEpochSecond)
    private var calculated = false
    private lateinit var lineResults: LinearLayout
    private lateinit var results: LinearLayout
    private val body = column().apply { setPadding(dp(16), dp(16), dp(16), 0) }
    private val scroll = ScrollView(activity).apply {
        isFillViewport = true
        addView(body)
    }
    private val linesTab = button(R.string.tec_search_lines, Color.TRANSPARENT) { switch(false) }
    private val journeyTab = button(R.string.tec_search_journey, Color.TRANSPARENT) { switch(true) }
    private val title = label(activity.getString(R.string.tec_search_title), 25, ink, true).apply {
        ViewCompat.setAccessibilityHeading(this, true)
    }

    init {
        restored?.getString("origin_text")?.let { origin.text = it }
        restored?.getString("destination_text")?.let { destination.text = it }
        val root = column().apply {
            setBackgroundColor(paper)
            isFocusableInTouchMode = true
            val ui = TransitUi(activity)
            addView(ui.pageHeader(title, ::dismiss))
            addView(ui.row().apply {
                setPadding(dp(4), dp(4), dp(4), dp(4))
                background = surface(ui.soft, radius = 16)
                addView(journeyTab, ui.grow())
                addView(linesTab, ui.grow())
            }, margin(top = 4).apply { marginStart = dp(16); marginEnd = dp(16) })
            addView(scroll, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        }
        setContentView(root)
        window?.let { win ->
            WindowCompat.setDecorFitsSystemWindows(win, false)
            WindowCompat.getInsetsController(win, root).isAppearanceLightStatusBars = true
            WindowCompat.getInsetsController(win, root).isAppearanceLightNavigationBars = true
            win.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or
                WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val area = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(area.left, area.top, area.right, maxOf(area.bottom, keyboard.bottom))
            insets
        }
        setOnDismissListener {
            scope.cancel()
            onClosed()
        }
        renderTab()
        root.requestFocus()
        if (journey && (savedJourney != null || restored?.getBoolean("calculated") == true)) {
            root.post { if (isShowing) calculate() }
        } else if (journey && restored != null) {
            searchPlace(origin)
            searchPlace(destination)
        }
        scope.launch {
            schedulePreparation.collect {
                scheduleProgressLabel?.setText(scheduleProgressText())
                if (catalogLoading) {
                    if (journey) showSuggestions() else showLines(lineResults)
                }
            }
        }
        scope.launch {
            val loaded = load()
            if (loaded != null) {
                val busLabel = activity.getString(R.string.tec_search_bus)
                val metroLabel = activity.getString(R.string.tec_search_metro)
                val (stops, lines) = withContext(Dispatchers.Default) {
                    TecStopSearchIndex(loaded.stops) to TecLineSearchIndex(loaded.lines, busLabel, metroLabel)
                }
                stopIndex = stops
                lineIndex = lines
            }
            catalogLoading = false
            if (journey) showSuggestions() else showLines(lineResults)
        }
    }

    fun browsingState() = Bundle().apply {
        putBoolean("journey", journey)
        putString("query", query.take(512))
        putString("origin_text", origin.text.take(512))
        putString("destination_text", destination.text.take(512))
        putBundle("origin", origin.selection?.toState())
        putBundle("destination", destination.selection?.toState())
        putBundle("pin", pin?.toState())
        chosenTime?.let { putLong("time", it.epochSecond) }
        putBoolean("calculated", calculated)
    }

    private fun switch(next: Boolean) {
        if (journey == next) return
        planning?.cancel()
        positionRefresh?.cancel()
        scheduleProgressLabel = null
        hideKeyboard()
        if (!next) {
            locatingDeparture?.cancel()
            origin.cancelStopSearch()
            destination.cancelStopSearch()
        }
        journey = next
        renderTab()
    }

    private fun renderTab() {
        linesTab.isSelected = !journey
        journeyTab.isSelected = journey
        linesTab.setTextColor(if (journey) muted else primary)
        journeyTab.setTextColor(if (journey) primary else muted)
        linesTab.background = ripple(if (journey) Color.TRANSPARENT else white)
        journeyTab.background = ripple(if (journey) white else Color.TRANSPARENT)
        body.removeAllViews()
        scroll.scrollTo(0, 0)
        if (journey) showJourneyForm() else showLineForm()
    }

    private fun showLineForm() {
        val input = field(R.string.tec_search_line_query).apply { setText(query) }
        val list = column().apply {
            background = surface(white, rule)
            clipToOutline = true
        }
        lineResults = list
        body.addView(LinearLayout(activity).apply {
            gravity = Gravity.CENTER_VERTICAL
            background = surface(white, rule)
            setPadding(dp(14), 0, dp(10), 0)
            addView(icon(R.drawable.ic_explorer_search, muted), LinearLayout.LayoutParams(dp(20), dp(20)))
            addView(input, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(12) })
        }, margin(bottom = 8))
        body.addView(message(R.string.tec_search_lines_hint), margin(bottom = 14))
        body.addView(list)
        input.doAfterTextChanged {
            query = it.toString()
            visibleLineCount = 40
            showLines(list)
        }
        showLines(list)
    }

    private fun showLines(list: LinearLayout) {
        list.removeAllViews()
        val index = lineIndex
        if (index == null) {
            list.addView(listMessage(
                if (catalogLoading || schedulePreparation.value == SchedulePreparation.WAITING_FOR_WIFI) {
                    scheduleProgressText()
                } else R.string.tec_schedule_unavailable,
            ))
            return
        }
        val matches = index.search(query)
        list.addView(button(R.string.tec_line_all, Color.TRANSPARENT) { chooseLine(null) }.apply {
            setTextColor(primary)
            gravity = Gravity.START or Gravity.CENTER_VERTICAL
            setPadding(dp(16), 0, dp(16), 0)
        })
        if (matches.isEmpty()) list.addView(listMessage(R.string.tec_line_empty))
        matches.take(visibleLineCount).forEach { (line, directions) ->
            val type = activity.getString(if (line.mode == TecMode.METRO) R.string.tec_search_metro else R.string.tec_search_bus)
            list.addView(divider())
            list.addView(LinearLayout(activity).apply {
                gravity = Gravity.CENTER_VERTICAL
                addView(lineChoice(line.label, type, directions.joinToString(" · ")) { chooseLine(line) },
                    LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                addView(lineFavoriteButton(line), LinearLayout.LayoutParams(dp(48), dp(48)).apply { marginEnd = dp(6) })
            })
        }
        if (matches.size > visibleLineCount) {
            list.addView(button(R.string.tec_search_more_lines) {
                visibleLineCount += 40
                showLines(list)
            })
        }
    }

    private fun chooseLine(line: TecSearchLine?) {
        hideKeyboard()
        selectLine(line)
        dismiss()
    }

    private fun lineFavoriteButton(line: TecSearchLine): ImageButton {
        val favorite = iconButton(R.drawable.ic_tec_favorite, R.string.tec_favorite_line_add, Color.TRANSPARENT) {}
        fun update(saved: Boolean) {
            val description = if (saved) R.string.tec_favorite_line_remove else R.string.tec_favorite_line_add
            favorite.contentDescription = activity.getString(R.string.tec_favorite_line_action,
                activity.getString(description), line.label)
            favorite.isSelected = saved
            favorite.setImageDrawable(tintedIcon(
                if (saved) R.drawable.ic_tec_favorite_filled else R.drawable.ic_tec_favorite,
                if (saved) primary else muted, 22,
            ))
        }
        update(isLineFavorite(line.routeId))
        favorite.setOnClickListener { update(toggleLineFavorite(line)) }
        return favorite
    }

    private fun showJourneyForm() {
        results = column()
        val time = button(R.string.tec_journey_now, Color.TRANSPARENT) {}.apply {
            text = departureLabel()
            setOnClickListener { chooseTime(this) }
            gravity = Gravity.START or Gravity.CENTER_VERTICAL
            setPadding(dp(14), 0, dp(14), 0)
            setCompoundDrawablesRelative(
                tintedIcon(R.drawable.ic_journey_clock, primary, 20), null,
                tintedIcon(R.drawable.ic_tec_search_chevron, muted, 18), null,
            )
            compoundDrawablePadding = dp(12)
        }
        body.addView(column().apply {
            background = surface(white, rule)
            clipToOutline = true
            addView(LinearLayout(activity).apply {
                gravity = Gravity.TOP
                setPadding(dp(12), dp(4), dp(10), dp(4))
                addView(column().apply {
                    bindPlace(this, origin, R.string.tec_journey_origin, R.string.tec_journey_origin_hint, first = true)
                    addView(divider(), LinearLayout.LayoutParams(MATCH_PARENT, dp(1)).apply { marginStart = dp(28) })
                    bindPlace(this, destination, R.string.tec_journey_destination, R.string.tec_journey_destination_hint, first = false)
                }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                addView(iconButton(R.drawable.ic_journey_swap, R.string.tec_journey_swap, accent, primary) { swapPlaces() },
                    LinearLayout.LayoutParams(dp(48), dp(48)).apply {
                        marginStart = dp(6)
                        topMargin = dp(42)
                    })
            })
            addView(divider())
            addView(time)
        })
        body.addView(button(R.string.tec_journey_calculate, primary) { calculate() }.apply {
            setTextColor(white)
            minHeight = dp(54)
            textSize = 16f
        }, margin(top = 12))
        body.addView(results, margin(top = 20, bottom = 16))
        showSuggestions()
    }

    private fun bindPlace(parent: LinearLayout, place: PlaceField, title: Int, hint: Int, first: Boolean) {
        val input = field(hint).apply {
            id = View.generateViewId()
            setText(place.text)
        }
        val clear = iconButton(
            R.drawable.ic_explorer_close,
            if (first) R.string.tec_journey_clear_origin else R.string.clear_destination,
            Color.TRANSPARENT,
            muted,
        ) {
            input.requestFocus()
            input.text.clear()
            activity.getSystemService(InputMethodManager::class.java)
                .showSoftInput(input, InputMethodManager.SHOW_IMPLICIT)
        }.apply { isVisible = place.text.isNotEmpty() }
        place.input = input
        place.suggestions = column()
        parent.addView(FrameLayout(activity).apply {
            val fields = column().apply {
                addView(label(activity.getString(title), 12, muted, true).apply { labelFor = input.id }, margin(top = 8))
                addView(LinearLayout(activity).apply {
                    gravity = Gravity.CENTER_VERTICAL
                    minimumHeight = dp(48)
                    addView(input, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                    addView(clear, LinearLayout.LayoutParams(dp(48), dp(48)))
                })
                place.shortcut = if (first) addDepartureLocationAction(this) else place.quickPlace?.let { quick ->
                    button(place.quickLabel, accent) { selectPlace(place, quick) }.apply { setTextColor(primary) }
                        .also { addView(it, margin(bottom = 6)) }
                }
                addView(place.suggestions)
            }
            addView(fields, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { marginStart = dp(28) })
            addView(View(activity).apply { setBackgroundColor(rule) },
                FrameLayout.LayoutParams(dp(2), dp(if (first) 42 else 29), Gravity.START or Gravity.TOP).apply {
                    marginStart = dp(8)
                    if (first) topMargin = dp(28)
                })
            addView(View(activity).apply {
                background = surface(if (first) white else primary, if (first) primary else null,
                    radius = if (first) 12 else 3, strokeWidth = 2)
            }, FrameLayout.LayoutParams(dp(12), dp(12), Gravity.START or Gravity.TOP).apply {
                marginStart = dp(3)
                topMargin = dp(23)
            })
        })
        place.updateShortcut()
        input.imeOptions = EditorInfo.IME_ACTION_SEARCH
        input.setOnEditorActionListener { _, action, event ->
            val enter = event?.keyCode == KeyEvent.KEYCODE_ENTER || event?.keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER
            if (action != EditorInfo.IME_ACTION_SEARCH && !(action == EditorInfo.IME_NULL && event == null) && !enter) {
                return@setOnEditorActionListener false
            }
            if (event == null || event.action == KeyEvent.ACTION_UP) hideKeyboard()
            true
        }
        input.doAfterTextChanged { value ->
            clear.isVisible = !value.isNullOrEmpty()
            val text = value.toString()
            if (text == place.text) return@doAfterTextChanged
            if (first) cancelDepartureLocation()
            place.text = text
            place.showAllSuggestions = false
            place.selection = null
            place.request?.cancel()
            place.lookup = null
            place.clearStopMatches()
            place.updateShortcut()
            resetResults()
            showSuggestions(place)
            searchPlace(place, debounce = true)
        }
    }

    private fun swapPlaces() {
        cancelDepartureLocation()
        val oldOrigin = origin.selection
        val oldOriginText = origin.text
        origin.setPlace(destination.selection, destination.text)
        destination.setPlace(oldOrigin, oldOriginText)
        hideKeyboard()
        resetResults()
        showSuggestions()
        searchPlace(origin)
        searchPlace(destination)
    }

    private fun addDepartureLocationAction(parent: LinearLayout): Button {
        val action = button(R.string.tec_journey_use_position, accent) {}.apply {
            setTextColor(primary)
            gravity = Gravity.START or Gravity.CENTER_VERTICAL
            setPaddingRelative(dp(10), dp(4), dp(10), dp(4))
            setCompoundDrawablesRelative(tintedIcon(R.drawable.ic_explorer_locate, primary, 19), null, null, null)
            compoundDrawablePadding = dp(8)
        }
        val feedback = column().apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        departureLocationFeedback = feedback
        parent.addView(action, margin(bottom = 6))
        parent.addView(feedback)
        action.setOnClickListener {
            hideKeyboard()
            feedback.removeAllViews()
            action.isEnabled = false
            action.setText(R.string.location_searching)
            locatingDeparture = scope.launch {
                try {
                    when (val location = locateDeparture()) {
                        is DepartureLocation.Found -> selectPlace(origin, location.place)
                        is DepartureLocation.Unavailable -> {
                            feedback.addView(label(activity.getString(location.message), 13, muted), margin(bottom = 6))
                            location.settingsAction?.let { settings ->
                                feedback.addView(button(settings, Color.TRANSPARENT, openLocationSettings).apply {
                                    setTextColor(primary)
                                })
                            }
                        }
                    }
                } finally {
                    action.setText(R.string.tec_journey_use_position)
                    action.isEnabled = true
                }
            }
        }
        return action
    }

    private fun cancelDepartureLocation() {
        locatingDeparture?.cancel()
        departureLocationFeedback.removeAllViews()
    }

    private fun showSuggestions() {
        showSuggestions(origin)
        showSuggestions(destination)
    }

    private fun showSuggestions(place: PlaceField) {
        val suggestions = place.suggestions
        suggestions.removeAllViews()
        if (place.selection != null) return
        val text = normalizeTecSearch(place.text)
        if (text.length < 2) return
        val here = position?.point
        val lookup = place.lookup
        val places = lookup?.result?.getOrNull().orEmpty()
        val stopMatches = place.stopMatches
        if (stopMatches == null) searchStops(place, text)
        val stopResults = stopMatches.orEmpty().map { stop ->
            TecPlaceResult(JourneyPlace(stop.name, stop.point, stop), activity.getString(R.string.tec_trip_stop))
        }
        if (lookup != null) {
            when {
                lookup.result == null -> suggestions.addView(message(R.string.tec_place_loading), margin(bottom = 6))
                lookup.result.isFailure -> {
                    suggestions.addView(message(R.string.tec_place_unavailable), margin(bottom = 6))
                    suggestions.addView(button(R.string.map_retry) { searchPlace(place) }, margin(bottom = 6))
                }
                places.isEmpty() && stopResults.isEmpty() &&
                    (stopMatches != null || !catalogLoading && stopIndex == null) ->
                    suggestions.addView(message(R.string.tec_place_empty), margin(bottom = 6))
            }
        }
        val matchingPlaces = rankTecPlaceSuggestions(text, places, here).take(7)
        val ordered = rankTecPlaceSuggestions(text, matchingPlaces + stopResults, here)
        val visible = if (place.showAllSuggestions) ordered else ordered.take(INITIAL_SUGGESTION_COUNT)
        visible.forEach { (result, address) ->
            suggestions.addView(divider())
            val symbol = if (result.stop == null) R.drawable.ic_explorer_pin else R.drawable.ic_tec_bus
            suggestions.addView(placeChoice(symbol, result.name, address) {
                val name = if (result.stop != null || address.isBlank()) result.name else "${result.name} · $address"
                if (place === origin) cancelDepartureLocation()
                selectPlace(place, result.copy(name = name))
            })
        }
        if (visible.any { it.place.stop == null }) {
            suggestions.addView(message(R.string.tec_place_attribution), margin(bottom = 8))
        }
        if (ordered.size > visible.size) {
            suggestions.addView(button(R.string.tec_place_more, Color.TRANSPARENT) {
                place.showAllSuggestions = true
                showSuggestions(place)
            }.apply { setTextColor(primary) })
        }
    }

    private fun searchStops(place: PlaceField, query: String) {
        val index = stopIndex ?: return
        if (place.stopRequest?.isActive == true) return
        val here = position?.point
        place.stopRequest = scope.launch {
            val matches = withContext(Dispatchers.Default) {
                val context = currentCoroutineContext()
                index.search(query, here) { context.ensureActive() }
            }
            place.stopMatches = matches
            if (journey) showSuggestions(place)
        }
    }

    private fun searchPlace(place: PlaceField, debounce: Boolean = false) {
        val query = place.text.trim().take(120)
        if (query.length < 3 || place.selection != null || place.request?.isActive == true) return
        placeCache.get(query)?.let { cached ->
            place.lookup = PlaceLookup(Result.success(cached))
            if (journey) showSuggestions(place)
            return
        }
        place.request = scope.launch {
            if (debounce) delay(150)
            place.lookup = PlaceLookup()
            if (journey) showSuggestions(place)
            val result = try {
                Result.success(lookupPlace(query))
            } catch (error: IOException) {
                Result.failure(error)
            }
            ensureActive()
            result.getOrNull()?.let { placeCache.put(query, it) }
            place.lookup = PlaceLookup(result)
            if (journey) showSuggestions(place)
        }
    }

    private suspend fun lookupPlace(query: String): List<TecPlaceResult> {
        try {
            return withContext(Dispatchers.IO) { searchTecPlaces(query) }
        } catch (error: IOException) {
            if (error is TecHttpException && (error.status < 500 || error.retryAt != null)) throw error
            delay(400)
            return withContext(Dispatchers.IO) { searchTecPlaces(query) }
        }
    }

    private fun selectPlace(field: PlaceField, place: JourneyPlace) {
        field.setPlace(place, place.name)
        if (field === origin) destination.input.requestFocus() else hideKeyboard()
        resetResults()
        showSuggestions(field)
    }

    private fun chooseTime(departureButton: Button) {
        hideKeyboard()
        val now = Instant.now().atZone(tecZone)
        val initial = (chosenTime ?: now.toInstant()).atZone(tecZone)
        val today = now.toLocalDate()
        val tomorrow = today.plusDays(1)
        var day = maxOf(initial.toLocalDate(), today)
        val dayLabel = label("", 16, ink, bold = true).apply {
            gravity = Gravity.CENTER
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        val previous = iconButton(R.drawable.ic_tec_search_chevron, R.string.tec_journey_previous_day, accent, primary) {}.apply {
            scaleX = -1f
        }
        fun updateDay() {
            dayLabel.text = when (day) {
                today -> activity.getString(R.string.tec_journey_today)
                tomorrow -> activity.getString(R.string.tec_journey_tomorrow)
                else -> departureDay.format(day)
            }
            previous.isEnabled = day > today
            previous.alpha = if (previous.isEnabled) 1f else 0.4f
        }
        previous.setOnClickListener {
            day = day.minusDays(1)
            updateDay()
        }
        val next = iconButton(R.drawable.ic_tec_search_chevron, R.string.tec_journey_next_day, accent, primary) {
            day = day.plusDays(1)
            updateDay()
        }
        updateDay()
        fun applyDeparture(value: Instant?) {
            chosenTime = value
            departureButton.text = departureLabel()
            resetResults()
        }
        val content = column().apply {
            isFocusableInTouchMode = true
            setPadding(dp(16), dp(12), dp(16), 0)
            addView(LinearLayout(activity).apply {
                gravity = Gravity.CENTER_VERTICAL
                addView(previous, LinearLayout.LayoutParams(dp(48), dp(48)))
                addView(dayLabel, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                addView(next, LinearLayout.LayoutParams(dp(48), dp(48)))
            })
        }
        val timePicker = (LayoutInflater.from(activity).inflate(R.layout.journey_departure_time, content, false) as TimePicker).apply {
            setIs24HourView(true)
            hour = initial.hour
            minute = initial.minute
        }
        content.addView(timePicker)
        content.requestFocus()
        val dialog = AlertDialog.Builder(activity)
            .setTitle(R.string.tec_journey_departure_time)
            .setView(content)
            .setNeutralButton(R.string.tec_journey_now_short) { _, _ -> applyDeparture(null) }
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton(android.R.string.ok) { _, _ ->
                timePicker.clearFocus()
                val time = LocalTime.of(timePicker.hour, timePicker.minute)
                applyDeparture(day.atTime(time).atZone(tecZone).toInstant())
            }
            .create()
        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN or WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        dialog.show()
    }

    private fun departureLabel() = chosenTime?.let { activity.getString(R.string.tec_journey_depart_at, date.format(it)) }
        ?: activity.getString(R.string.tec_journey_now)

    private fun resetResults() {
        calculated = false
        planning?.cancel()
        positionRefresh?.cancel()
        scheduleProgressLabel = null
        results.removeAllViews()
    }

    private fun scheduleProgressText() = when (schedulePreparation.value) {
        SchedulePreparation.IDLE -> R.string.tec_schedule_loading
        SchedulePreparation.WAITING_FOR_WIFI -> R.string.tec_schedule_waiting_wifi
        SchedulePreparation.DOWNLOADING -> R.string.tec_schedule_downloading
        SchedulePreparation.IMPORTING -> R.string.tec_schedule_importing
    }

    private fun calculate() {
        if (planning?.isActive == true) return
        resetResults()
        val start = origin.selection
        val end = destination.selection
        if (start == null || end == null) {
            results.addView(message(R.string.tec_journey_choose_places))
            return
        }
        if (start.point == end.point) {
            results.addView(message(R.string.tec_journey_same_place))
            return
        }
        val departure = chosenTime ?: Instant.now()
        if (departure.isBefore(Instant.now().minusSeconds(60))) {
            results.addView(message(R.string.tec_journey_past))
            return
        }
        hideKeyboard()
        calculated = true
        val progress = message(R.string.tec_journey_loading)
        results.addView(progress)
        planning = scope.launch {
            val options = try {
                plan(start, end, departure) { preparing ->
                    scheduleProgressLabel = progress.takeIf { preparing }
                    progress.setText(if (preparing) scheduleProgressText() else R.string.tec_journey_loading)
                }
            } catch (_: TimeoutCancellationException) {
                progress.setText(R.string.tec_journey_timeout)
                return@launch
            }
            results.removeAllViews()
            when {
                options == null -> results.addView(message(
                    if (schedulePreparation.value == SchedulePreparation.WAITING_FOR_WIFI) {
                        R.string.tec_schedule_waiting_wifi
                    } else R.string.tec_journey_schedule_missing,
                ))
                options.isEmpty() -> results.addView(message(R.string.tec_journey_no_route))
                else -> {
                    results.addView(journeyFavoriteButton(FavoriteJourney(savedPlace(start), savedPlace(end))), margin(bottom = 12))
                    showOptions(options)
                }
            }
            scroll.post { scroll.smoothScrollTo(0, results.top) }
        }
    }

    private fun isCurrentLocation(place: JourneyPlace?) =
        place != null && place.stop == null && place.name == activity.getString(R.string.my_location)

    private fun savedPlace(place: JourneyPlace): JourneyPlace =
        if (isCurrentLocation(place)) {
            place.copy(name = activity.getString(R.string.tec_favorite_saved_position))
        } else place

    private fun journeyFavoriteButton(journey: FavoriteJourney) =
        button(R.string.tec_favorite_journey_add) {}.apply {
            fun update(saved: Boolean) {
                isSelected = saved
                setText(if (saved) R.string.tec_favorite_journey_remove else R.string.tec_favorite_journey_add)
                val icon = if (saved) R.drawable.ic_tec_favorite_filled else R.drawable.ic_tec_favorite
                setCompoundDrawablesRelative(tintedIcon(icon, primary, 20), null, null, null)
                compoundDrawablePadding = dp(8)
            }
            update(isJourneyFavorite(journey))
            setOnClickListener { update(toggleJourneyFavorite(journey)) }
        }

    private fun showOptions(options: List<TecJourney>) {
        results.addView(label(activity.resources.getQuantityString(R.plurals.tec_journey_options_count,
            options.size, options.size), 18, ink, bold = true).apply {
            ViewCompat.setAccessibilityHeading(this, true)
        }, margin(bottom = 9))
        val recommended = options.first()
        val fastest = options.minBy { it.arrival }
        val leastWalking = options.minBy { it.walkingMetres }
        val fewestRides = options.filter { it.rides > 0 }.minByOrNull { it.rides }
        val cards = options.mapIndexed { index, option ->
            val distinction = when {
                index == 0 && options.size > 1 -> R.string.tec_journey_best
                option === fastest && option.arrival < recommended.arrival -> R.string.tec_journey_earliest_arrival
                option === fewestRides && option.rides < recommended.rides -> R.string.tec_journey_fewer_transfers
                option === leastWalking && option.walkingMetres < recommended.walkingMetres -> R.string.tec_journey_less_walking
                option.rides > 1 && option.transferMargin >= recommended.transferMargin + 60 -> R.string.tec_journey_more_transfer_time
                else -> 0
            }
            JourneyOptionCard(activity, option, recommended = index == 0, distinction = distinction) {
                hideKeyboard()
                showJourneyMap(option)
            }.also { results.addView(it, margin(bottom = 12)) }
        }
        if (options.any { it.rides > 0 }) {
            positionRefresh = scope.launch {
                while (true) {
                    val currentPositions = positions()
                    cards.forEach { it.updatePositions(currentPositions) }
                    delay(5_000)
                }
            }
        }
        results.addView(message(R.string.tec_journey_walk_hint))
    }

    private fun hideKeyboard() = activity.getSystemService(InputMethodManager::class.java)
        .hideSoftInputFromWindow(scroll.windowToken, 0)

    private fun field(hint: Int) = EditText(activity).apply {
        setSingleLine()
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        setHint(hint)
        setTextColor(ink)
        setHintTextColor(muted)
        textSize = 16f
        background = null
        setPadding(0, 0, dp(2), dp(4))
        minHeight = dp(46)
    }

    private fun lineChoice(number: String, type: String, direction: String, action: () -> Unit) = choiceRow(action).apply {
        setPadding(dp(14), dp(10), dp(14), dp(10))
        addView(label(number, 15, primary, true).apply {
            background = surface(accent, radius = 8)
            gravity = Gravity.CENTER
            minWidth = dp(38)
            setPadding(dp(8), dp(5), dp(8), dp(5))
        })
        addView(choiceText(type, direction), LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(12) })
        addView(icon(R.drawable.ic_tec_search_chevron, muted), LinearLayout.LayoutParams(dp(18), dp(18)).apply {
            marginStart = dp(8)
        })
    }

    private fun placeChoice(symbol: Int, title: String, subtitle: String, action: () -> Unit) = choiceRow(action).apply {
        setPadding(0, dp(8), dp(6), dp(8))
        addView(icon(symbol, primary.takeUnless { symbol == R.drawable.ic_tec_bus }),
            LinearLayout.LayoutParams(dp(18), dp(18)))
        addView(choiceText(title, subtitle), LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(9) })
    }

    private fun choiceRow(action: () -> Unit) = LinearLayout(activity).apply {
        background = ripple(Color.TRANSPARENT)
        minimumHeight = dp(48)
        gravity = android.view.Gravity.CENTER_VERTICAL
        isFocusable = true
        setOnClickListener { action() }
    }

    private fun choiceText(title: String, subtitle: String) = column().apply {
        addView(label(title, 15, ink, true))
        if (subtitle.isNotBlank()) addView(label(subtitle, 13, muted), margin(top = 2))
    }

    private fun divider() = View(activity).apply {
        setBackgroundColor(rule)
        layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, dp(1))
    }

    private fun message(resource: Int) = label(activity.getString(resource), 14, muted)
    private fun listMessage(resource: Int) = message(resource).apply { setPadding(dp(14), dp(12), dp(14), dp(12)) }
    private fun label(value: String, size: Int, color: Int, bold: Boolean = false) = TextView(activity).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(color)
        if (bold) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    }
    private fun button(resource: Int, color: Int = accent, action: () -> Unit) = Button(activity).apply {
        setText(resource)
        setTextColor(ink)
        isAllCaps = false
        textSize = 14f
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        minimumHeight = dp(48)
        minHeight = dp(48)
        stateListAnimator = null
        background = ripple(color)
        setPadding(dp(12), 0, dp(12), 0)
        setOnClickListener { action() }
    }

    private fun iconButton(resource: Int, description: Int, fill: Int, tint: Int = ink, action: () -> Unit) =
        ImageButton(activity).apply {
            setImageDrawable(tintedIcon(resource, tint, 22))
            scaleType = ImageView.ScaleType.CENTER
            contentDescription = activity.getString(description)
            stateListAnimator = null
            background = ripple(fill)
            setPadding(0, 0, 0, 0)
            setOnClickListener { action() }
        }

    private fun icon(resource: Int, tint: Int?) = ImageView(activity).apply {
        setImageResource(resource)
        tint?.let(::setColorFilter)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    private fun tintedIcon(resource: Int, tint: Int, size: Int) = activity.getDrawable(resource)?.mutate()?.apply {
        setTint(tint)
        setBounds(0, 0, dp(size), dp(size))
    }

    private fun ripple(color: Int) = RippleDrawable(ColorStateList.valueOf(0x20324B78), surface(color), surface(white))
    private fun surface(color: Int, border: Int? = null, radius: Int = 12, strokeWidth: Int = 1) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
        border?.let { setStroke(dp(strokeWidth), it) }
    }
    private fun column() = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    private fun margin(top: Int = 0, bottom: Int = 0) = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
        topMargin = dp(top)
        bottomMargin = dp(bottom)
    }
    private fun dp(value: Int) = (value * activity.resources.displayMetrics.density).roundToInt()

    private class PlaceField(
        val quickPlace: JourneyPlace?,
        val quickLabel: Int,
        initialPlace: JourneyPlace?,
        private val showShortcut: (JourneyPlace?) -> Boolean = { it != quickPlace },
    ) {
        var selection = initialPlace
        var text = selection?.name.orEmpty()
        var request: Job? = null
        var lookup: PlaceLookup? = null
        var stopRequest: Job? = null
        var stopMatches: List<TecStop>? = null
        var showAllSuggestions = false
        var shortcut: View? = null
        lateinit var input: EditText
        lateinit var suggestions: LinearLayout

        fun setPlace(place: JourneyPlace?, value: String) {
            request?.cancel()
            request = null
            lookup = null
            clearStopMatches()
            showAllSuggestions = false
            selection = place
            text = value
            input.setText(value)
            updateShortcut()
        }

        fun updateShortcut() {
            shortcut?.isVisible = showShortcut(selection)
        }

        fun cancelStopSearch() {
            stopRequest?.cancel()
            stopRequest = null
        }

        fun clearStopMatches() {
            cancelStopSearch()
            stopMatches = null
        }
    }

    private data class PlaceLookup(val result: Result<List<TecPlaceResult>>? = null)

    private companion object {
        const val INITIAL_SUGGESTION_COUNT = 4
        val departureDay: DateTimeFormatter = DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.FRANCE)
        val date: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE d MMM · HH:mm", Locale.FRANCE).withZone(tecZone)
    }
}
