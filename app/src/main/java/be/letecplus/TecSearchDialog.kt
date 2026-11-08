package be.letecplus

import android.app.Activity
import android.app.DatePickerDialog
import android.app.Dialog
import android.app.TimePickerDialog
import android.content.DialogInterface
import android.graphics.drawable.GradientDrawable
import android.text.InputType
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.doAfterTextChanged
import be.letecplus.tec.JourneyPlace
import be.letecplus.tec.SchedulePreparation
import be.letecplus.tec.TecJourney
import be.letecplus.tec.TecMode
import be.letecplus.tec.TecSearchCatalog
import be.letecplus.tec.TecSearchLine
import be.letecplus.tec.TecStop
import be.letecplus.tec.tecZone
import java.text.Normalizer
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal class TecSearchDialog(
    private val activity: Activity,
    openJourney: Boolean,
    private val position: JourneyPlace?,
    private val pin: JourneyPlace?,
    private val schedulePreparation: StateFlow<SchedulePreparation>,
    private val load: suspend () -> TecSearchCatalog?,
    private val plan: suspend (JourneyPlace, JourneyPlace, Instant, (Boolean) -> Unit) -> List<TecJourney>?,
    private val selectLine: (String?) -> Unit,
    private val showJourneyMap: (TecJourney) -> Unit,
    onClosed: () -> Unit,
) : Dialog(activity, android.R.style.Theme_Material_Light_NoActionBar) {
    private val scope = MainScope()
    private var planning: Job? = null
    private var scheduleProgressLabel: TextView? = null
    private val ink = activity.getColor(R.color.explorer_text)
    private val muted = activity.getColor(R.color.explorer_muted)
    private val lime = activity.getColor(R.color.explorer_lime)
    private val soft = activity.getColor(R.color.explorer_soft_green)
    private val paper = activity.getColor(R.color.explorer_background)
    private val white = android.graphics.Color.WHITE
    private var catalog: TecSearchCatalog? = null
    private var catalogLoading = true
    private var stops = emptyList<Pair<TecStop, String>>()
    private var journey = openJourney
    private var query = ""
    private var from: JourneyPlace? = null
    private var to: JourneyPlace? = pin.takeIf { openJourney }
    private var chosenTime: Instant? = null
    private var startActive = true
    private var filling = false
    private lateinit var lineResults: LinearLayout
    private lateinit var origin: EditText
    private lateinit var destination: EditText
    private lateinit var suggestions: LinearLayout
    private lateinit var results: LinearLayout
    private val body = column()
    private val scroll = ScrollView(activity).apply {
        isFillViewport = true
        addView(body)
    }
    private val linesTab = button(R.string.tec_search_lines) { switch(false) }
    private val journeyTab = button(R.string.tec_search_journey) { switch(true) }

    init {
        val root = column().apply {
            setBackgroundColor(paper)
            isFocusableInTouchMode = true
            addView(LinearLayout(activity).apply {
                gravity = android.view.Gravity.CENTER_VERTICAL
                addView(label(activity.getString(R.string.tec_search_title), 26, ink, true),
                    LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                addView(button(R.string.tec_close) { dismiss() })
            })
            addView(LinearLayout(activity).apply {
                addView(linesTab, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                addView(journeyTab, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(8) })
            }, margin(top = 12, bottom = 8))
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
            view.setPadding(area.left + dp(16), area.top + dp(12), area.right + dp(16), maxOf(area.bottom, keyboard.bottom))
            insets
        }
        setOnDismissListener {
            scope.cancel()
            onClosed()
        }
        renderTab()
        root.requestFocus()
        scope.launch {
            schedulePreparation.collect {
                scheduleProgressLabel?.setText(scheduleProgressText())
                if (catalogLoading) {
                    if (journey) showSuggestions() else showLines(lineResults)
                }
            }
        }
        scope.launch {
            catalog = load()
            stops = withContext(Dispatchers.Default) {
                catalog?.stops.orEmpty().map { it to normalized(it.name) }.sortedBy { it.second }
            }
            catalogLoading = false
            if (journey) showSuggestions() else showLines(lineResults)
        }
    }

    private fun switch(next: Boolean) {
        if (journey == next) return
        planning?.cancel()
        scheduleProgressLabel = null
        hideKeyboard()
        journey = next
        renderTab()
    }

    private fun renderTab() {
        linesTab.isSelected = !journey
        journeyTab.isSelected = journey
        linesTab.background = surface(if (journey) soft else lime)
        journeyTab.background = surface(if (journey) lime else soft)
        body.removeAllViews()
        scroll.scrollTo(0, 0)
        if (journey) showJourneyForm() else showLineForm()
    }

    private fun showLineForm() {
        val input = field(R.string.tec_search_line_query).apply { setText(query) }
        val list = column()
        lineResults = list
        body.addView(label(activity.getString(R.string.tec_search_lines_hint), 14, muted), margin(bottom = 8))
        body.addView(input, margin(bottom = 10))
        body.addView(list)
        input.doAfterTextChanged {
            query = it.toString()
            showLines(list)
        }
        showLines(list)
    }

    private fun showLines(list: LinearLayout) {
        list.removeAllViews()
        val data = catalog ?: run {
            list.addView(message(if (catalogLoading) scheduleProgressText() else R.string.tec_schedule_unavailable))
            return
        }
        val text = normalized(query)
        val matches = data.lines.asSequence().filter { line ->
            val label = normalized(line.label)
            label.startsWith(text) || line.directions.any { normalized(it).contains(text) }
        }.sortedWith(compareBy<TecSearchLine> { normalized(it.label) != text }
            .thenBy { !normalized(it.label).startsWith(text) }
            .thenBy { it.label.takeWhile(Char::isDigit).toIntOrNull() ?: Int.MAX_VALUE }
            .thenBy { it.label }).toList()
        list.addView(button(R.string.tec_line_all) { chooseLine(null) }, margin(bottom = 10))
        if (matches.isEmpty()) list.addView(message(R.string.tec_line_empty))
        matches.take(if (text.isBlank()) 40 else 60).forEach { line ->
            val type = activity.getString(if (line.mode == TecMode.METRO) R.string.tec_search_metro else R.string.tec_search_bus)
            val directions = line.directions.firstOrNull { normalized(it).contains(text) }.takeIf { text.isNotBlank() }
                ?: line.directions.take(2).joinToString(" · ")
            list.addView(choice("$type ${line.label}", directions) { chooseLine(line.label) }, margin(bottom = 6))
        }
        if (matches.size > (if (text.isBlank()) 40 else 60)) list.addView(message(R.string.tec_search_refine))
    }

    private fun chooseLine(line: String?) {
        hideKeyboard()
        selectLine(line)
        dismiss()
    }

    private fun showJourneyForm() {
        origin = field(R.string.tec_journey_origin_hint).apply { setText(from?.name) }
        destination = field(R.string.tec_journey_destination_hint).apply { setText(to?.name) }
        suggestions = column()
        results = column()
        val time = button(R.string.tec_journey_now) { chooseTime() }.apply { text = departureLabel() }
        body.addView(label(activity.getString(R.string.tec_journey_origin), 13, ink, true), margin(top = 4, bottom = 4))
        body.addView(origin, margin(bottom = 4))
        if (position != null) body.addView(button(R.string.my_location) { selectPlace(true, position) }, margin(bottom = 6))
        body.addView(label(activity.getString(R.string.tec_journey_destination), 13, ink, true), margin(top = 6, bottom = 4))
        body.addView(destination)
        if (pin != null) body.addView(button(R.string.tec_journey_pin) { selectPlace(false, pin) }, margin(top = 4))
        body.addView(suggestions, margin(top = 8))
        body.addView(time, margin(top = 8))
        body.addView(button(R.string.tec_journey_calculate, lime) { calculate() }, margin(top = 8))
        body.addView(results, margin(top = 12, bottom = 16))
        watchPlace(origin, true)
        watchPlace(destination, false)
        showSuggestions()
    }

    private fun watchPlace(input: EditText, start: Boolean) {
        input.setOnFocusChangeListener { _, focused ->
            if (focused && !filling) {
                startActive = start
                showSuggestions()
            }
        }
        input.doAfterTextChanged {
            if (!filling) {
                startActive = start
                if (start) from = null else to = null
                resetResults()
                showSuggestions()
            }
        }
    }

    private fun showSuggestions() {
        suggestions.removeAllViews()
        if (catalog == null) {
            suggestions.addView(message(if (catalogLoading) scheduleProgressText() else R.string.tec_schedule_unavailable))
            return
        }
        if ((if (startActive) from else to) != null) return
        val input = if (startActive) origin else destination
        val text = normalized(input.text.toString())
        if (text.length < 2) return
        val words = text.split(' ')
        val matches = stops.asSequence().filter { (_, name) -> words.all { it in name } }
            .sortedBy { (_, name) -> if (name == text) 0 else if (name.startsWith(text)) 1 else 2 }
            .distinctBy { (stop, _) -> stop.name }
            .take(6).toList()
        if (matches.isEmpty()) suggestions.addView(message(R.string.tec_journey_no_stop))
        matches.forEach { (stop, _) ->
            suggestions.addView(choice(stop.name, "") {
                selectPlace(startActive, JourneyPlace(stop.name, stop.point, stop))
            }, margin(bottom = 4))
        }
    }

    private fun selectPlace(start: Boolean, place: JourneyPlace) {
        filling = true
        if (start) {
            from = place
            origin.setText(place.name)
            destination.requestFocus()
            startActive = false
        } else {
            to = place
            destination.setText(place.name)
            startActive = false
            hideKeyboard()
        }
        filling = false
        resetResults()
        showSuggestions()
    }

    private fun chooseTime() {
        hideKeyboard()
        val now = Instant.now().atZone(tecZone)
        val initial = (chosenTime ?: now.toInstant()).atZone(tecZone)
        DatePickerDialog(activity, { _, year, month, day ->
            TimePickerDialog(activity, { _, hour, minute ->
                chosenTime = LocalDate.of(year, month + 1, day).atTime(LocalTime.of(hour, minute)).atZone(tecZone).toInstant()
                resetResults()
                renderTab()
            }, initial.hour, initial.minute, true).show()
        }, initial.year, initial.monthValue - 1, initial.dayOfMonth).apply {
            datePicker.minDate = System.currentTimeMillis()
            setButton(DialogInterface.BUTTON_NEUTRAL, activity.getText(R.string.tec_journey_now)) { _, _ ->
                chosenTime = null
                resetResults()
                renderTab()
            }
        }.show()
    }

    private fun departureLabel() = chosenTime?.let { activity.getString(R.string.tec_journey_depart_at, date.format(it)) }
        ?: activity.getString(R.string.tec_journey_now)

    private fun resetResults() {
        planning?.cancel()
        scheduleProgressLabel = null
        results.removeAllViews()
    }

    private fun scheduleProgressText() = when (schedulePreparation.value) {
        SchedulePreparation.IDLE -> R.string.tec_schedule_loading
        SchedulePreparation.DOWNLOADING -> R.string.tec_schedule_downloading
        SchedulePreparation.IMPORTING -> R.string.tec_schedule_importing
    }

    private fun calculate() {
        if (planning?.isActive == true) return
        resetResults()
        val start = from
        val end = to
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
        suggestions.removeAllViews()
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
                options == null -> results.addView(message(R.string.tec_journey_schedule_missing))
                options.isEmpty() -> results.addView(message(R.string.tec_journey_no_route))
                else -> showOptions(options)
            }
            scroll.post { scroll.smoothScrollTo(0, results.top) }
        }
    }

    private fun showOptions(options: List<TecJourney>) {
        results.addView(label(activity.resources.getQuantityString(R.plurals.tec_journey_options_count,
            options.size, options.size), 18, ink, bold = true).apply {
            ViewCompat.setAccessibilityHeading(this, true)
        }, margin(bottom = 9))
        options.forEachIndexed { index, option ->
            results.addView(JourneyOptionCard(activity, option, index) {
                hideKeyboard()
                showJourneyMap(option)
            }, margin(bottom = 12))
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
        background = surface(white)
        setPadding(dp(12), dp(10), dp(12), dp(10))
        minHeight = dp(50)
    }

    private fun choice(title: String, subtitle: String, action: () -> Unit) = column().apply {
        background = surface(white)
        setPadding(dp(12), dp(8), dp(12), dp(8))
        minimumHeight = dp(48)
        gravity = android.view.Gravity.CENTER_VERTICAL
        isFocusable = true
        setOnClickListener { action() }
        addView(label(title, 15, ink, true))
        if (subtitle.isNotBlank()) addView(label(subtitle, 13, muted), margin(top = 2))
    }

    private fun message(resource: Int) = label(activity.getString(resource), 14, muted)
    private fun label(value: String, size: Int, color: Int, bold: Boolean = false) = TextView(activity).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(color)
        if (bold) setTypeface(typeface, android.graphics.Typeface.BOLD)
    }
    private fun button(resource: Int, color: Int = soft, action: () -> Unit) = Button(activity).apply {
        setText(resource)
        setTextColor(ink)
        isAllCaps = false
        minimumHeight = dp(48)
        background = surface(color)
        setPadding(dp(12), 0, dp(12), 0)
        setOnClickListener { action() }
    }
    private fun surface(color: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(14).toFloat()
    }
    private fun column() = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    private fun margin(top: Int = 0, bottom: Int = 0) = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
        topMargin = dp(top)
        bottomMargin = dp(bottom)
    }
    private fun dp(value: Int) = (value * activity.resources.displayMetrics.density).roundToInt()

    private companion object {
        val date: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE d MMM · HH:mm", Locale.FRANCE).withZone(tecZone)
        val marks = Regex("\\p{M}+")
        val spaces = Regex("\\s+")
        fun normalized(text: String) = marks.replace(Normalizer.normalize(text.trim(), Normalizer.Form.NFD), "")
            .lowercase(Locale.ROOT).replace(spaces, " ")
    }
}
