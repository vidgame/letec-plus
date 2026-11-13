package be.letecplus

import android.animation.ValueAnimator
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.SpannableString
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.animation.DecelerateInterpolator
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.LinearLayout.LayoutParams
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.animation.doOnEnd
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.core.view.doOnLayout
import androidx.core.view.doOnNextLayout
import androidx.core.view.isVisible
import androidx.core.view.updateLayoutParams
import be.letecplus.tec.TecStop
import kotlin.math.abs
import kotlin.math.roundToInt
import org.maplibre.android.maps.MapView

internal data class TripPanelRow(
    val stop: String,
    val planned: String,
    val live: String,
    val current: Boolean = false,
    val liveDetail: String? = null,
    val delaySeconds: Long? = null,
    val highlighted: Boolean = false,
    val mapStop: TecStop? = null,
)
internal data class TripPanelModel(
    val title: String,
    val direction: String,
    val status: String,
    val source: String,
    val hasTrace: Boolean,
    val rows: List<TripPanelRow> = emptyList(),
    val stopPassages: Boolean = false,
    val returnsToCourses: Boolean = false,
    val alerts: String = "",
    val busFavorite: Boolean? = null,
)

internal class ExplorerScreen(
    private val context: Context,
    private val mapView: MapView,
    onZoomIn: () -> Unit,
    onZoomOut: () -> Unit,
    onLocate: () -> Unit,
    onClear: () -> Unit,
    onPlan: () -> Unit,
    onRetry: () -> Unit,
    onLocationSettings: () -> Unit,
    onTecToggle: () -> Unit,
    onTecLineSearch: () -> Unit,
    onTecSource: () -> Unit,
    private val onFavorites: () -> Unit,
    private val onSettings: () -> Unit,
    onTripClose: () -> Unit,
    onTripFit: () -> Unit,
    onTripFavorite: () -> Unit,
    private val onTripStop: (TecStop) -> Unit,
    onJourneyOptions: () -> Unit,
    onJourneyClose: () -> Unit,
    onJourneyFollow: () -> Unit,
    onJourneyNext: () -> Unit,
    private val onTripLayoutChanged: () -> Unit,
) {
    enum class MapState { LOADING, READY, UNAVAILABLE }

    private val forest = context.getColor(R.color.explorer_forest)
    private val primary = context.getColor(R.color.transit_primary)
    private val lime = context.getColor(R.color.explorer_lime)
    private val ink = context.getColor(R.color.explorer_text)
    private val muted = context.getColor(R.color.explorer_muted)
    private val line = context.getColor(R.color.explorer_line)
    private val softGreen = context.getColor(R.color.explorer_soft_green)
    private val paper = context.getColor(R.color.explorer_background)
    private val white = Color.WHITE
    private val config = context.resources.configuration
    private val wide = config.screenWidthDp >= 600 && config.screenHeightDp < 500

    val root = column()
    private val body = column()
    val isTripExpanded get() = tripProgress == 1f
    private var tripProgress = 0f
    private var collapsedTripSize = 0
    private var collapsedMapWidth = 0
    private var collapsedMapHeight = 0
    private var tripAnimation: ValueAnimator? = null
    private var tripTargetExpanded = false
    private var tripDragOrigin = 0f
    private var tripDragging = false
    private val destinationTitle = label(18, ink, emphasis = true)
    private val clear = iconButton(R.drawable.ic_explorer_close, R.string.clear_destination, softGreen, onClear)
    private val planToDestination = actionButton(
        R.string.plan_to_destination, primary, white, startIcon = R.drawable.ic_transit_route, action = onPlan
    )
    private val plan = actionButton(
        R.string.tec_journey_open, primary, white, startIcon = R.drawable.ic_transit_route, action = onPlan,
    ).apply { textSize = 16f }
    private val locationStatus = label(13, forest, emphasis = true)
    private val locationSettings = actionButton(R.string.location_settings, white, forest, action = onLocationSettings)
    private val locationPanel = column().apply {
        background = surface(softGreen, 0)
        setPadding(dp(16), dp(9), dp(16), dp(9))
        addView(locationStatus)
        addView(locationSettings, rowParams(top = 6, width = WRAP_CONTENT))
        isVisible = false
    }

    private val mapLoading = LinearLayout(context).apply {
        gravity = Gravity.CENTER_VERTICAL
        background = surface(white, 24)
        setPadding(dp(14), dp(10), dp(14), dp(10))
        addView(ProgressBar(context).apply {
            indeterminateTintList = ColorStateList.valueOf(forest)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LayoutParams(dp(18), dp(18)))
        addView(label(14, ink, emphasis = true).apply {
            setText(R.string.map_loading)
        }, LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = dp(10) })
    }
    private val mapError = column().apply {
        gravity = Gravity.CENTER_HORIZONTAL
        background = surface(white, 22)
        setPadding(dp(16), dp(14), dp(16), dp(14))
        addView(label(17, ink, emphasis = true).apply { setText(R.string.map_unavailable) })
        addView(label(13, muted).apply {
            gravity = Gravity.CENTER
            setText(R.string.map_connection_hint)
        }, rowParams(top = 4, width = WRAP_CONTENT))
        addView(actionButton(R.string.map_retry, softGreen, forest, action = onRetry), rowParams(top = 10))
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        isVisible = false
    }
    private val tecToggle = actionButton(
        R.string.tec_live, white, forest, startIcon = R.drawable.ic_transit_vehicles, action = onTecToggle,
    ).apply { elevation = dp(2).toFloat() }
    private val tecGpsStatus = label(12, muted, emphasis = true).apply {
        background = surface(white, 8)
        setPadding(dp(8), dp(5), dp(8), dp(5))
        isVisible = false
    }
    private val tecLineSearch = actionButton(
        R.string.tec_line_search, softGreen, forest, startIcon = R.drawable.ic_transit_timetable, action = onTecLineSearch,
    )
    private val primaryActions = column().apply {
        setBackgroundColor(white)
        addView(divider())
        addView(LinearLayout(context).apply {
            setPadding(dp(12), dp(8), dp(12), dp(8))
            addView(plan, LayoutParams(0, MATCH_PARENT, 1.15f))
            addView(tecLineSearch, LayoutParams(0, MATCH_PARENT, 1f).apply { marginStart = dp(8) })
        })
    }
    private val mapFrame = mapSurface(mapView, onZoomIn, onZoomOut, onLocate)
    private val tripTitle = label(21, ink, emphasis = true).apply { ViewCompat.setAccessibilityHeading(this, true) }
    private val tripDirection = label(13, muted).apply {
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
    }
    private val tripStatus = label(12, muted, emphasis = true)
    private val tripAlerts = label(13, ink).apply { isVisible = false }
    private val tripSource = label(11, muted).apply {
        gravity = Gravity.CENTER_VERTICAL
        setOnClickListener { onTecSource() }
    }
    private val tripTrace = iconButton(R.drawable.ic_journey_map, R.string.tec_trip_fit, lime) {
        when {
            tripTargetExpanded -> withVisibleMap { if (lastTrip?.hasTrace == true) onTripFit() }
            !lastTrip?.rows.isNullOrEmpty() -> setTripExpanded(true)
            else -> onTripFit()
        }
    }.apply { setColorFilter(primary) }
    private val tripChevron = ImageView(context).apply {
        setImageResource(R.drawable.ic_explorer_expand)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    private val tripHeading = LinearLayout(context).apply {
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = dp(48)
        addView(column().apply {
            addView(tripTitle)
            addView(tripDirection)
        }, LayoutParams(0, WRAP_CONTENT, 1f))
        addView(tripChevron, LayoutParams(dp(20), dp(20)).apply { marginStart = dp(4) })
        setOnClickListener { setTripExpanded(!tripTargetExpanded) }
        val swipe = tripSwipe()
        setOnTouchListener { view, event ->
            swipe.handle(event, atTop = true).also { if (it) view.isPressed = false }
        }
    }
    private val tripRows = column()
    private val tripScroll = TripScrollView(context, tripSwipe()).apply { addView(tripRows) }
    private val previewHeight = dp(if (config.screenHeightDp < 650) 105 else 146)
    private val tripRowEmphasis = Typeface.create("sans-serif", Typeface.BOLD)
    private val tripTable = column().apply {
        addView(tripHeader(stopPassages = false))
        addView(tripScroll, LayoutParams(MATCH_PARENT, previewHeight))
    }
    private val tripBack = iconButton(R.drawable.ic_explorer_close, R.string.tec_trip_close, softGreen, onTripClose)
    private val tripFavorite = iconButton(R.drawable.ic_tec_favorite, R.string.tec_favorite_bus_add, softGreen, onTripFavorite)
    private val tripCard = column().apply {
        setBackgroundColor(white)
        addView(divider())
        setPadding(dp(16), 0, dp(16), dp(12))
        addView(LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(tripHeading, LayoutParams(0, WRAP_CONTENT, 1f))
            if (!wide) addView(tripFavorite, LayoutParams(dp(48), dp(48)).apply { marginStart = dp(4) })
            addView(tripTrace, LayoutParams(dp(48), dp(48)).apply { marginStart = dp(8) })
            addView(tripBack,
                LayoutParams(dp(48), dp(48)).apply { marginStart = dp(4) })
        }, rowParams(top = 8))
        if (wide) {
            addView(LinearLayout(context).apply {
                gravity = Gravity.CENTER_VERTICAL
                addView(tripStatus, LayoutParams(0, WRAP_CONTENT, 1f))
                addView(tripFavorite, LayoutParams(dp(48), dp(48)).apply { marginStart = dp(4) })
            }, rowParams(top = 4))
        } else addView(tripStatus, rowParams(top = 4))
        addView(tripAlerts, rowParams(top = 4))
        addView(tripTable, rowParams(top = 5))
        addView(tripSource, rowParams(top = 5))
        isVisible = false
    }
    private val destinationSummary = destinationCard().apply { isVisible = false }
    private val destinationArea = column().apply {
        addView(destinationSummary)
        addView(locationPanel)
    }
    private val destinationPane = if (wide) ScrollView(context).apply { addView(destinationArea) } else destinationArea
    private val journeyMapTitle = label(20, ink, emphasis = true).apply { ViewCompat.setAccessibilityHeading(this, true) }
    private val journeyMapDetails = label(14, muted)
    private val journeyStep = label(13, primary, emphasis = true)
    private val journeyInstruction = column().apply {
        addView(journeyStep)
        addView(journeyMapTitle, rowParams(top = 4))
        addView(journeyMapDetails, rowParams(top = 4))
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val journeyOptionsButton = actionButton(R.string.tec_journey_map_options, softGreen, ink, action = onJourneyOptions)
    private val journeyClose = iconButton(R.drawable.ic_explorer_close, R.string.tec_close, softGreen, onJourneyClose)
    private val favoritesShortcut = iconButton(R.drawable.ic_tec_favorite, R.string.tec_favorites, Color.TRANSPARENT, onFavorites).apply {
        setColorFilter(primary)
    }
    private val journeyFollow = actionButton(R.string.tec_follow_start, primary, white, action = onJourneyFollow)
    private val journeyNext = actionButton(R.string.tec_follow_walk_done, primary, white, action = onJourneyNext)
    private val journeyMapCard = column().apply {
        setBackgroundColor(white)
        setPadding(dp(16), 0, dp(16), dp(12))
        addView(divider())
        addView(journeyInstruction, rowParams(top = 10))
        addView(LinearLayout(context).apply {
            addView(journeyOptionsButton, LayoutParams(0, MATCH_PARENT, 1f))
            addView(journeyFollow, LayoutParams(0, MATCH_PARENT, 1f).apply { marginStart = dp(8) })
            addView(journeyNext, LayoutParams(0, MATCH_PARENT, 1.35f).apply { marginStart = dp(8) })
            addView(journeyClose, LayoutParams(dp(48), MATCH_PARENT).apply { marginStart = dp(8) })
        }, rowParams(top = 8))
        isVisible = false
    }
    private val footer = FrameLayout(context).apply {
        addView(destinationPane, FrameLayout.LayoutParams(MATCH_PARENT, if (wide) MATCH_PARENT else WRAP_CONTENT))
        addView(tripCard, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        addView(journeyMapCard, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }
    private var lastTrip: TripPanelModel? = null

    init {
        root.setBackgroundColor(white)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        root.addView(header())
        root.addView(divider())
        root.addView(body, LayoutParams(MATCH_PARENT, 0, 1f))
        root.addView(primaryActions)
        if (wide) {
            body.orientation = LinearLayout.HORIZONTAL
            body.addView(mapFrame, LayoutParams(0, MATCH_PARENT, 1.45f))
            body.addView(footer, LayoutParams(0, MATCH_PARENT, 1f))
        } else {
            body.addView(mapFrame, LayoutParams(MATCH_PARENT, 0, 1f))
            body.addView(footer, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        }
        sizeTripPane()
        updateTripHeadingAction()
        showTecLive(false)
    }

    fun showJourneyMap(title: String?, details: Int = R.string.tec_journey_map_legend, hasOptions: Boolean = true, alerts: String = "") {
        journeyMapCard.isVisible = title != null
        favoritesShortcut.isVisible = title == null
        tecToggle.isVisible = title == null
        tecGpsStatus.isVisible = false
        updateFooter()
        if (title != null) {
            journeyStep.isVisible = false
            journeyInstruction.background = null
            journeyInstruction.setPadding(0, 0, 0, 0)
            journeyMapTitle.setTextColor(ink)
            journeyMapDetails.setTextColor(muted)
            journeyMapTitle.setCompoundDrawablesRelativeWithIntrinsicBounds(0, 0, 0, 0)
            journeyMapTitle.text = title
            journeyMapDetails.text = listOf(context.getString(details), alerts).filter(String::isNotBlank).joinToString("\n")
            journeyOptionsButton.isVisible = true
            journeyClose.isVisible = hasOptions
            journeyOptionsButton.setText(if (hasOptions) R.string.tec_journey_map_options else R.string.tec_follow_close_route)
            journeyFollow.setText(R.string.tec_follow_start)
            journeyFollow.background = ripple(primary, 12)
            journeyFollow.setTextColor(white)
            journeyNext.isVisible = false
        }
    }

    fun showJourneyGuidance(step: String, instruction: JourneyInstruction) {
        val finished = instruction.action == null
        val entering = !journeyStep.isVisible || !journeyMapCard.isVisible
        if (!journeyMapCard.isVisible) {
            journeyMapCard.isVisible = true
            favoritesShortcut.isVisible = false
            tecToggle.isVisible = false
            updateFooter()
        }
        if (journeyStep.text != step) journeyStep.text = step
        journeyStep.setTextColor(white)
        journeyStep.isVisible = true
        val fill = if (instruction.urgent) 0xFF86350D.toInt() else instruction.color
        if (entering || journeyInstruction.tag != fill) {
            journeyInstruction.background = android.graphics.drawable.GradientDrawable().apply {
                cornerRadius = dp(16).toFloat()
                setColor(fill)
            }
            journeyInstruction.tag = fill
            journeyInstruction.setPadding(dp(14), dp(10), dp(14), dp(12))
        }
        journeyMapTitle.setTextColor(white)
        journeyMapDetails.setTextColor(white)
        if (entering || journeyMapTitle.tag != instruction.icon) {
            val icon = context.getDrawable(instruction.icon)?.mutate()?.apply { setTint(white) }
            journeyMapTitle.setCompoundDrawablesRelativeWithIntrinsicBounds(icon, null, null, null)
            journeyMapTitle.compoundDrawablePadding = dp(10)
            journeyMapTitle.tag = instruction.icon
        }
        if (journeyMapTitle.text != instruction.title) journeyMapTitle.text = instruction.title
        if (journeyMapDetails.text != instruction.detail) journeyMapDetails.text = instruction.detail
        journeyOptionsButton.isVisible = false
        journeyClose.isVisible = false
        if (entering || journeyNext.isVisible == finished) {
            journeyFollow.setText(if (finished) R.string.tec_follow_finish else R.string.tec_follow_stop)
            journeyFollow.background = ripple(if (finished) primary else softGreen, 12)
            journeyFollow.setTextColor(if (finished) white else ink)
        }
        instruction.action?.let {
            val label = context.getText(it)
            if (journeyNext.text != label) journeyNext.text = label
        }
        journeyNext.isVisible = !finished
    }

    fun showDestination(destination: Destination?) {
        destinationSummary.isVisible = destination != null
        if (destination != null) destinationTitle.setText(R.string.destination_selected)
        updateFooter()
    }

    fun showLocationStatus(message: CharSequence, @StringRes settingsLabel: Int = 0) {
        locationStatus.text = message
        locationSettings.isVisible = settingsLabel != 0
        if (settingsLabel != 0) locationSettings.setText(settingsLabel)
        locationPanel.isVisible = true
        updateFooter()
    }

    fun clearLocationStatus() {
        if (!locationPanel.isVisible) return
        locationPanel.isVisible = false
        updateFooter()
    }

    private fun updateFooter() {
        destinationPane.isVisible = !tripCard.isVisible && !journeyMapCard.isVisible &&
            (destinationSummary.isVisible || locationPanel.isVisible)
        footer.isVisible = destinationPane.isVisible || tripCard.isVisible || journeyMapCard.isVisible
        primaryActions.isVisible = !tripCard.isVisible && !journeyMapCard.isVisible && !destinationSummary.isVisible
    }

    fun showMapState(state: MapState) {
        mapLoading.isVisible = state == MapState.LOADING
        mapError.isVisible = state == MapState.UNAVAILABLE
    }

    val isMapUnavailable get() = mapError.isVisible

    fun showTecLive(enabled: Boolean) {
        if (!enabled) tecGpsStatus.isVisible = false
        if (tecToggle.isSelected != enabled) {
            tecToggle.isSelected = enabled
            tecToggle.background = ripple(if (enabled) primary else white, 12)
            tecToggle.setTextColor(if (enabled) white else ink)
            tecToggle.compoundDrawableTintList = ColorStateList.valueOf(if (enabled) white else ink)
        }
        val description = context.getString(if (enabled) R.string.tec_vehicles_visible else R.string.tec_vehicles_hidden)
        if (ViewCompat.getStateDescription(tecToggle) != description) ViewCompat.setStateDescription(tecToggle, description)
    }

    fun showTecGpsStatus(status: String) {
        if (tecGpsStatus.text != status) tecGpsStatus.text = status
        tecGpsStatus.isVisible = status.isNotBlank() && tecToggle.isVisible && tecToggle.isSelected
    }

    fun showTecLine(line: String?) {
        tecLineSearch.text = if (line == null) context.getString(R.string.tec_line_search)
        else context.getString(R.string.tec_line_filter, line)
    }

    fun showTecTrip(model: TripPanelModel?) {
        if (lastTrip == model) return
        val previous = lastTrip
        lastTrip = model
        tripCard.isVisible = model != null
        updateFooter()
        if (model == null) {
            if (tripProgress != 0f || tripAnimation != null || tripDragging) {
                cancelTripAnimation()
                tripDragging = false
                tripTargetExpanded = false
                finishTripMotion(0f)
            }
            return
        }
        tripTitle.text = model.title
        if (previous == null || previous.busFavorite != model.busFavorite) {
            val saved = model.busFavorite == true
            tripFavorite.isVisible = model.busFavorite != null
            tripFavorite.isSelected = saved
            tripFavorite.setImageResource(if (saved) R.drawable.ic_tec_favorite_filled else R.drawable.ic_tec_favorite)
            tripFavorite.contentDescription = context.getString(
                if (saved) R.string.tec_favorite_bus_remove else R.string.tec_favorite_bus_add,
            )
        }
        tripBack.setImageResource(if (model.returnsToCourses) R.drawable.ic_tec_search_back else R.drawable.ic_explorer_close)
        tripBack.setColorFilter(if (model.returnsToCourses) primary else ink)
        tripBack.contentDescription = context.getString(
            if (model.returnsToCourses) R.string.line_course_back_to_list else R.string.tec_trip_close,
        )
        tripDirection.text = model.direction
        tripDirection.isVisible = model.direction.isNotBlank()
        tripStatus.text = model.status
        tripAlerts.text = model.alerts
        tripAlerts.isVisible = model.alerts.isNotBlank()
        tripTrace.isVisible = model.hasTrace || model.rows.isNotEmpty()
        updateTripHeadingAction()
        tripTable.isVisible = model.rows.isNotEmpty()
        tripChevron.isVisible = tripTable.isVisible
        tripHeading.isClickable = tripTable.isVisible
        tripHeading.isFocusable = tripTable.isVisible
        tripSource.text = model.source
        tripSource.isVisible = model.source.isNotBlank()
        updateTripRows(model, previous)
    }

    private fun updateTripRows(model: TripPanelModel, previous: TripPanelModel?) {
        val columnsChanged = model.stopPassages != previous?.stopPassages
        if (columnsChanged) {
            tripTable.removeViewAt(0)
            tripTable.addView(tripHeader(model.stopPassages), 0)
            tripRows.removeAllViews()
        } else if (model.rows == previous?.rows) return
        if (tripRows.childCount > model.rows.size) {
            tripRows.removeViews(model.rows.size, tripRows.childCount - model.rows.size)
        }
        model.rows.forEachIndexed { index, row ->
            val view = tripRows.getChildAt(index) as TripRowView?
                ?: TripRowView(showLive = !model.stopPassages).also(tripRows::addView)
            view.bind(row)
        }
        val highlighted = model.rows.indexOfFirst { it.highlighted }
        val focusChanged = highlighted >= 0 && highlighted != previous?.rows?.indexOfFirst { it.highlighted }
        if (model.rows.isNotEmpty() && (columnsChanged || focusChanged || previous?.rows.isNullOrEmpty())) {
            val focus = if (highlighted >= 0) highlighted else model.rows.indexOfFirst { it.current }
            tripScroll.doOnLayout {
                if (lastTrip?.rows == model.rows && lastTrip?.stopPassages == model.stopPassages) {
                    tripScroll.scrollTo(0, tripRows.getChildAt(focus)?.top ?: 0)
                }
            }
        }
    }

    fun collapseTecTrip(): Boolean = setTripExpanded(false)

    private fun withVisibleMap(action: () -> Unit) {
        if (!setTripExpanded(false, action)) action()
    }

    private fun tripSwipe() = TripSwipe(context, ::beginTripDrag, ::dragTrip, ::endTripDrag)

    private fun beginTripDrag(expand: Boolean): Boolean {
        if (lastTrip?.rows.isNullOrEmpty() || (expand && isTripExpanded) || (!expand && tripProgress == 0f)) return false
        measureCollapsedTrip()
        cancelTripAnimation()
        tripDragOrigin = tripProgress
        tripDragging = true
        return true
    }

    private fun dragTrip(distance: Float) {
        if (!tripDragging) return
        val travel = if (wide) body.height else body.height - collapsedTripSize
        val next = (tripDragOrigin - distance / travel.coerceAtLeast(1)).coerceIn(0f, 1f)
        if (tripProgress == next) return
        tripProgress = next
        sizeTripPane()
    }

    private fun endTripDrag(velocity: Float?) {
        if (!tripDragging) return
        val expand = when {
            velocity == null -> tripTargetExpanded
            abs(velocity) > dp(650) -> velocity < 0
            else -> tripProgress >= 0.5f
        }
        setTripExpanded(expand)
    }

    private fun setTripExpanded(expanded: Boolean, afterCollapse: (() -> Unit)? = null): Boolean {
        val target = if (expanded) 1f else 0f
        if (expanded && lastTrip?.rows.isNullOrEmpty()) return false
        if (tripProgress == target && tripAnimation == null && !tripDragging) return false
        measureCollapsedTrip()
        cancelTripAnimation()
        tripDragging = false
        tripTargetExpanded = expanded
        updateTripHeadingAction()
        if (tripProgress == target) {
            finishTripMotion(target, afterCollapse)
        } else {
            val animation = ValueAnimator.ofFloat(tripProgress, target).apply {
                duration = (130 + abs(target - tripProgress) * 130).toLong()
                interpolator = DecelerateInterpolator()
                addUpdateListener {
                    tripProgress = it.animatedValue as Float
                    sizeTripPane()
                }
                doOnEnd { finishTripMotion(target, afterCollapse) }
            }
            tripAnimation = animation
            animation.start()
        }
        return true
    }

    private fun cancelTripAnimation() {
        tripAnimation?.let {
            it.removeAllListeners()
            it.cancel()
        }
        tripAnimation = null
    }

    private fun measureCollapsedTrip() {
        if (tripDragging || tripAnimation != null) return
        if (tripProgress == 0f) {
            collapsedTripSize = if (wide) footer.width else footer.height
            collapsedMapWidth = mapView.width
            collapsedMapHeight = mapView.height
        }
        if (isTripExpanded && !wide) collapsedTripSize = tripCard.height - tripScroll.height + previewHeight
    }

    private fun finishTripMotion(target: Float, afterCollapse: (() -> Unit)? = null) {
        tripAnimation = null
        tripProgress = target
        sizeTripPane()
        updateTripHeadingAction()
        if (isTripExpanded) onTripLayoutChanged()
        else mapFrame.doOnNextLayout {
            onTripLayoutChanged()
            afterCollapse?.invoke()
        }
    }

    private fun sizeTripPane() {
        val expanded = isTripExpanded
        val moving = tripProgress > 0f && !expanded
        // Clip the map while the pane slides so its rendered texture keeps the same proportions.
        val freezeMap = tripProgress > 0f && collapsedMapWidth > 0 && collapsedMapHeight > 0
        val mapWidth = if (freezeMap) collapsedMapWidth else MATCH_PARENT
        val mapHeight = if (freezeMap) collapsedMapHeight else MATCH_PARENT
        if (mapView.layoutParams.width != mapWidth || mapView.layoutParams.height != mapHeight) {
            mapView.updateLayoutParams<FrameLayout.LayoutParams> {
                width = mapWidth
                height = mapHeight
            }
        }
        mapFrame.isVisible = !expanded
        footer.layoutParams = when {
            wide && expanded -> LayoutParams(MATCH_PARENT, MATCH_PARENT)
            wide && moving -> LayoutParams(interpolateTripSize(body.width), MATCH_PARENT)
            wide -> LayoutParams(0, MATCH_PARENT, 1f)
            expanded -> LayoutParams(MATCH_PARENT, 0, 1f)
            moving -> LayoutParams(MATCH_PARENT, interpolateTripSize(body.height))
            else -> LayoutParams(MATCH_PARENT, WRAP_CONTENT)
        }
        val fill = tripProgress > 0f || wide
        if ((tripScroll.layoutParams.height == 0) != fill) {
            tripCard.updateLayoutParams<FrameLayout.LayoutParams> { height = if (fill) MATCH_PARENT else WRAP_CONTENT }
            tripTable.updateLayoutParams<LayoutParams> {
                height = if (fill) 0 else WRAP_CONTENT
                weight = if (fill) 1f else 0f
            }
            tripScroll.updateLayoutParams<LayoutParams> {
                height = if (fill) 0 else previewHeight
                weight = if (fill) 1f else 0f
            }
        }
        tripChevron.rotation = 180f * tripProgress
    }

    private fun interpolateTripSize(fullSize: Int): Int =
        (collapsedTripSize * (1f - tripProgress) + fullSize * tripProgress).roundToInt()

    private fun updateTripHeadingAction() {
        val showTimetable = !tripTargetExpanded && !lastTrip?.rows.isNullOrEmpty()
        tripTrace.setImageResource(if (showTimetable) R.drawable.ic_transit_timetable else R.drawable.ic_journey_map)
        tripTrace.contentDescription = context.getString(
            if (showTimetable) R.string.tec_trip_show_timetable else R.string.tec_trip_show_map,
        )
        val action = if (isTripExpanded) R.string.tec_trip_collapse else R.string.tec_trip_expand
        ViewCompat.replaceAccessibilityAction(
            tripHeading, AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_CLICK, context.getString(action)
        ) { _, _ -> setTripExpanded(!tripTargetExpanded) }
    }

    private fun tripHeader(stopPassages: Boolean) = TripRowView(showLive = !stopPassages, header = true).apply {
        bind(TripPanelRow(
            context.getString(if (stopPassages) R.string.tec_stop_direction else R.string.tec_trip_stop),
            context.getString(R.string.tec_trip_planned),
            context.getString(R.string.tec_trip_live),
        ))
    }

    private inner class TripRowView(private val showLive: Boolean, private val header: Boolean = false) :
        LinearLayout(this@ExplorerScreen.context) {
        private val color = if (header) muted else ink
        private val stopLabel = label(12, color)
        private val plannedLabel = label(12, color)
        private val liveLabel = if (showLive) label(12, color) else null
        private val regularTypeface = stopLabel.typeface
        private var boundRow: TripPanelRow? = null

        init {
            gravity = Gravity.TOP
            setPadding(dp(6), dp(6), dp(6), dp(6))
            if (header) background = surface(paper, 6)
            addView(stopLabel, LayoutParams(0, WRAP_CONTENT, 1.65f))
            addView(plannedLabel, LayoutParams(0, WRAP_CONTENT, if (showLive) 0.65f else 0.85f).apply { marginStart = dp(5) })
            liveLabel?.let { addView(it, LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(5) }) }
        }

        fun bind(row: TripPanelRow) {
            val previous = boundRow
            if (row == previous) return
            boundRow = row
            val highlighted = row.highlighted && showLive
            if (!header && (highlighted != (previous?.highlighted == true && showLive) || row.current != previous?.current)) {
                background = when {
                    highlighted -> surface(lime, 6)
                    row.current -> surface(softGreen, 10)
                    else -> null
                }
            }
            stopLabel.typeface = if (header || row.current || highlighted) tripRowEmphasis else regularTypeface
            val timeTypeface = if (header || row.highlighted) tripRowEmphasis else regularTypeface
            plannedLabel.typeface = timeTypeface
            liveLabel?.typeface = timeTypeface
            if (row.stop != previous?.stop) stopLabel.text = row.stop
            if (row.planned != previous?.planned) plannedLabel.text = row.planned
            if (previous == null || row.live != previous.live || row.liveDetail != previous.liveDetail ||
                row.delaySeconds != previous.delaySeconds
            ) {
                liveLabel?.text = tripLiveText(row)
            }
            if (row.mapStop != previous?.mapStop) bindStop(row.mapStop)
        }

        private fun bindStop(stop: TecStop?) {
            if (stop == null) {
                foreground = null
                setOnClickListener(null)
                isClickable = false
                isFocusable = false
                ViewCompat.removeAccessibilityAction(this, AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_CLICK.id)
                return
            }
            if (foreground == null) {
                foreground = RippleDrawable(ColorStateList.valueOf(line), null, surface(Color.WHITE, 10))
            }
            isFocusable = true
            setOnClickListener { withVisibleMap { onTripStop(stop) } }
            ViewCompat.replaceAccessibilityAction(
                this, AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_CLICK,
                context.getString(R.string.tec_stop_on_map, stop.name),
            ) { _, _ -> performClick() }
        }
    }

    private fun tripLiveText(row: TripPanelRow): CharSequence {
        val detail = row.liveDetail ?: return row.live
        val text = "${row.live}\n$detail"
        val delay = row.delaySeconds ?: return text
        val color = when {
            delay < 0 -> R.color.trip_early
            delay == 0L -> R.color.trip_on_time
            delay < 300 -> R.color.trip_late
            else -> R.color.trip_very_late
        }
        val detailStart = row.live.length + 1
        return SpannableString(text).apply {
            setSpan(ForegroundColorSpan(context.getColor(color)), detailStart, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            setSpan(StyleSpan(Typeface.BOLD), detailStart, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
    }

    private fun header() = LinearLayout(context).apply {
        setBackgroundColor(white)
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = dp(44)
        setPaddingRelative(dp(16), 0, dp(8), 0)
        addView(ImageView(context).apply {
            setImageResource(R.drawable.letec_wordmark)
            setColorFilter(forest)
            contentDescription = context.getString(R.string.app_name)
            scaleType = ImageView.ScaleType.FIT_CENTER
        }, LayoutParams(dp(104), dp(18)))
        addView(View(context), LayoutParams(0, 0, 1f))
        addView(favoritesShortcut, LayoutParams(dp(48), dp(48)))
        addView(iconButton(R.drawable.ic_explorer_settings, R.string.tec_settings, Color.TRANSPARENT, onSettings).apply {
            setColorFilter(muted)
        }, LayoutParams(dp(48), dp(48)))
    }

    private fun mapSurface(mapView: MapView, onZoomIn: () -> Unit, onZoomOut: () -> Unit, onLocate: () -> Unit) =
        FrameLayout(context).apply {
            setBackgroundColor(context.getColor(R.color.explorer_map_placeholder))
            addView(mapView, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))

            addView(column().apply {
                addView(tecToggle, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
                addView(tecGpsStatus, rowParams(top = 6, width = WRAP_CONTENT))
            }, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.TOP or Gravity.START).apply {
                marginStart = dp(12)
                marginEnd = dp(12)
                topMargin = dp(12)
            })

            val zoom = column().apply {
                background = surface(white, 12)
                clipToOutline = true
                elevation = dp(3).toFloat()
                addView(iconButton(R.drawable.ic_explorer_plus, R.string.zoom_in, white, onZoomIn),
                    LayoutParams(dp(48), dp(48)))
                addView(View(context).apply { setBackgroundColor(line) }, LayoutParams(MATCH_PARENT, dp(1)).apply {
                    marginStart = dp(10)
                    marginEnd = dp(10)
                })
                addView(iconButton(R.drawable.ic_explorer_minus, R.string.zoom_out, white, onZoomOut),
                    LayoutParams(dp(48), dp(48)))
            }
            val controls = column().apply {
                gravity = Gravity.END
                addView(zoom, LayoutParams(dp(48), WRAP_CONTENT))
                addView(iconButton(R.drawable.ic_explorer_locate, R.string.my_location, white, onLocate).apply {
                    setColorFilter(primary)
                    elevation = dp(3).toFloat()
                }, LayoutParams(dp(48), dp(48)).apply { topMargin = dp(8) })
            }
            addView(controls, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.BOTTOM or Gravity.END).apply {
                marginEnd = dp(12)
                bottomMargin = dp(12)
            })
            addView(mapLoading, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER).apply {
                setMargins(dp(12), 0, dp(12), 0)
            })
            addView(mapError, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER).apply {
                setMargins(dp(12), 0, dp(12), 0)
            })
        }

    private fun destinationCard() = column().apply {
        setBackgroundColor(white)
        setPadding(dp(16), 0, dp(16), dp(12))
        addView(divider())
        val row = LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(ImageView(context).apply {
                background = surface(softGreen, 16)
                setImageResource(R.drawable.ic_explorer_pin)
                scaleType = ImageView.ScaleType.CENTER
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, LayoutParams(dp(46), dp(46)))
            addView(destinationTitle.apply {
                ViewCompat.setAccessibilityHeading(this, true)
                accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            }, LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(12) })
            addView(clear, LayoutParams(dp(48), dp(48)).apply { marginStart = dp(6) })
        }
        addView(row, rowParams(top = 8))
        addView(planToDestination, rowParams(top = 6))
    }

    private fun column() = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }

    private fun divider() = View(context).apply {
        layoutParams = LayoutParams(MATCH_PARENT, dp(1))
        setBackgroundColor(line)
    }

    private fun rowParams(top: Int = 0, width: Int = MATCH_PARENT) =
        LayoutParams(width, WRAP_CONTENT).apply { topMargin = dp(top) }

    private fun label(size: Int, color: Int, emphasis: Boolean = false) = TextView(context).apply {
        textSize = size.toFloat()
        setTextColor(color)
        setLineSpacing(dp(2).toFloat(), 1f)
        if (emphasis) typeface = Typeface.create("sans-serif", Typeface.BOLD)
    }

    private fun actionButton(
        @StringRes title: Int,
        fill: Int,
        foreground: Int,
        @DrawableRes startIcon: Int = 0,
        action: () -> Unit,
    ) = Button(context).apply {
        setText(title)
        setTextColor(foreground)
        textSize = 14f
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        isAllCaps = false
        stateListAnimator = null
        background = ripple(fill, 12)
        setPadding(dp(14), dp(10), dp(14), dp(10))
        minWidth = dp(48)
        minimumHeight = dp(48)
        minHeight = dp(48)
        compoundDrawablePadding = dp(8)
        setCompoundDrawablesRelativeWithIntrinsicBounds(startIcon, 0, 0, 0)
        setOnClickListener { action() }
    }

    private fun iconButton(@DrawableRes icon: Int, @StringRes description: Int, fill: Int, action: () -> Unit) =
        ImageButton(context).apply {
            contentDescription = context.getString(description)
            setImageResource(icon)
            scaleType = ImageView.ScaleType.CENTER
            stateListAnimator = null
            background = ripple(fill, 12)
            setPadding(0, 0, 0, 0)
            setOnClickListener { action() }
        }

    private fun ripple(fill: Int, radius: Int) =
        RippleDrawable(ColorStateList.valueOf(0x24214FE2), surface(fill, radius), null)

    private fun surface(fill: Int, radius: Int, stroke: Int? = null) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(radius).toFloat()
        if (stroke != null) setStroke(dp(1), stroke)
    }

    private fun dp(value: Int) = (value * context.resources.displayMetrics.density).roundToInt()
}
