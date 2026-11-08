package be.letecplus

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
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.LinearLayout.LayoutParams
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.core.view.doOnNextLayout
import androidx.core.view.isVisible
import androidx.core.view.updateLayoutParams
import kotlin.math.roundToInt
import org.maplibre.android.maps.MapView

internal data class TripPanelRow(
    val stop: String,
    val planned: String,
    val live: String,
    val current: Boolean = false,
    val liveDetail: String? = null,
    val delaySeconds: Long? = null,
)
internal data class TripPanelModel(
    val title: String,
    val direction: String,
    val status: String,
    val source: String,
    val hasTrace: Boolean,
    val rows: List<TripPanelRow> = emptyList(),
)

internal class ExplorerScreen(
    private val context: Context,
    mapView: MapView,
    onZoomIn: () -> Unit,
    onZoomOut: () -> Unit,
    onLocate: () -> Unit,
    onClear: () -> Unit,
    onNavigate: () -> Unit,
    onPlan: () -> Unit,
    onRetry: () -> Unit,
    onLocationSettings: () -> Unit,
    onTecToggle: () -> Unit,
    onTecLineSearch: () -> Unit,
    onTecSource: () -> Unit,
    onTripClose: () -> Unit,
    onTripFit: () -> Unit,
    onJourneyOptions: () -> Unit,
    private val onTripLayoutChanged: () -> Unit,
) {
    enum class MapState { LOADING, READY, UNAVAILABLE }

    private val forest = context.getColor(R.color.explorer_forest)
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
    var isTripExpanded = false
        private set
    private val destinationTitle = label(22, ink, emphasis = true)
    private val destinationDetails = label(14, muted)
    private val clear = iconButton(R.drawable.ic_explorer_close, R.string.clear_destination, softGreen, onClear)
    private val navigate = actionButton(
        R.string.open_navigation, forest, white, endIcon = R.drawable.ic_explorer_arrow, action = onNavigate
    )
    private val plan = actionButton(R.string.tec_journey_open, lime, forest, action = onPlan)
    private val navigationMessage = label(13, muted).apply {
        setText(R.string.navigation_unavailable)
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        isVisible = false
    }
    private val locationStatus = label(13, forest, emphasis = true)
    private val locationSettings = actionButton(R.string.location_settings, white, forest, action = onLocationSettings)
    private val locationPanel = column().apply {
        background = surface(softGreen, 16)
        setPadding(dp(12), dp(9), dp(12), dp(9))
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
    private val tecToggle = actionButton(R.string.tec_live, white, forest, action = onTecToggle)
    private val tecLineSearch = actionButton(R.string.tec_line_search, white, forest, action = onTecLineSearch)
    private val tecStatus = label(12, ink, emphasis = true).apply {
        setPadding(dp(12), dp(9), dp(12), dp(9))
    }
    private val tecSource = label(11, muted).apply {
        setPadding(dp(12), 0, dp(12), dp(9))
    }
    private val tecDetails = column().apply {
        background = surface(white, 16)
        elevation = dp(2).toFloat()
        addView(tecStatus)
        addView(tecSource)
        setOnClickListener { onTecSource() }
        isVisible = false
    }
    private val mapFrame = mapSurface(mapView, onZoomIn, onZoomOut, onLocate)
    private val tripTitle = label(20, ink, emphasis = true).apply { ViewCompat.setAccessibilityHeading(this, true) }
    private val tripDirection = label(13, muted).apply {
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
    }
    private val tripStatus = label(12, muted, emphasis = true)
    private val tripSource = label(11, muted).apply {
        gravity = Gravity.CENTER_VERTICAL
        setOnClickListener { onTecSource() }
    }
    private val tripTrace = actionButton(R.string.tec_trip_fit, lime, forest) {
        if (collapseTecTrip()) mapFrame.doOnNextLayout { onTripFit() } else onTripFit()
    }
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
        setOnClickListener { setTripExpanded(!isTripExpanded) }
        val swipe = TripSwipe(context)
        var resizing = false
        setOnTouchListener { view, event ->
            if (event.actionMasked == MotionEvent.ACTION_DOWN) resizing = false
            val expand = swipe.detect(event, atTop = true)
            if (expand != null && setTripExpanded(expand)) {
                view.isPressed = false
                resizing = true
            }
            resizing
        }
    }
    private val tripRows = column()
    private val tripScroll = TripScrollView(context, ::setTripExpanded).apply { addView(tripRows) }
    private val previewHeight = dp(if (config.screenHeightDp < 650) 105 else 146)
    private val tripTable = column().apply {
        addView(tripRow(TripPanelRow(
            context.getString(R.string.tec_trip_stop),
            context.getString(R.string.tec_trip_planned),
            context.getString(R.string.tec_trip_live),
        ), header = true))
        addView(tripScroll, LayoutParams(MATCH_PARENT, previewHeight))
    }
    private val tripCard = column().apply {
        background = surface(white, 26, line)
        setPadding(dp(14), dp(10), dp(14), dp(10))
        addView(LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(tripHeading, LayoutParams(0, WRAP_CONTENT, 1f))
            addView(tripTrace, LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = dp(4) })
            addView(iconButton(R.drawable.ic_explorer_close, R.string.tec_trip_close, softGreen, onTripClose),
                LayoutParams(dp(48), dp(48)).apply { marginStart = dp(4) })
        })
        addView(tripStatus, rowParams(top = 4))
        addView(tripTable, rowParams(top = 5))
        addView(tripSource, rowParams(top = 5))
        isVisible = false
    }
    private val destinationPane = if (wide) ScrollView(context).apply { addView(destinationCard()) } else destinationCard()
    private val journeyMapTitle = label(20, ink, emphasis = true).apply { ViewCompat.setAccessibilityHeading(this, true) }
    private val journeyMapDetails = label(13, muted)
    private val journeyMapCard = column().apply {
        background = surface(white, 26, line)
        setPadding(dp(14), dp(10), dp(14), dp(10))
        addView(journeyMapTitle)
        addView(journeyMapDetails, rowParams(top = 4))
        addView(actionButton(R.string.tec_journey_map_options, lime, forest, action = onJourneyOptions), rowParams(top = 8))
        isVisible = false
    }
    private val footer = FrameLayout(context).apply {
        addView(destinationPane, FrameLayout.LayoutParams(MATCH_PARENT, if (wide) MATCH_PARENT else WRAP_CONTENT))
        addView(tripCard, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        addView(journeyMapCard, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }
    private var lastTrip: TripPanelModel? = null

    init {
        root.setBackgroundColor(paper)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left + dp(12), bars.top + dp(6), bars.right + dp(12), bars.bottom + dp(6))
            insets
        }

        root.addView(header())
        root.addView(body, LayoutParams(MATCH_PARENT, 0, 1f).apply { topMargin = dp(8) })
        if (wide) {
            body.orientation = LinearLayout.HORIZONTAL
            body.addView(mapFrame, LayoutParams(0, MATCH_PARENT, 1.45f))
            body.addView(footer, LayoutParams(0, MATCH_PARENT, 1f))
        } else {
            body.addView(mapFrame, LayoutParams(MATCH_PARENT, 0, 1f))
            body.addView(footer, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        }
        sizeTripPane()
    }

    fun showJourneyMap(title: String?, details: Int = R.string.tec_journey_map_legend) {
        journeyMapCard.isVisible = title != null
        destinationPane.isVisible = title == null && lastTrip == null
        if (title != null) {
            journeyMapTitle.text = title
            journeyMapDetails.setText(details)
        }
    }

    fun showDestination(destination: Destination?) {
        destinationTitle.setText(if (destination == null) R.string.destination_prompt else R.string.destination_selected)
        destinationDetails.text = if (destination == null) {
            context.getString(R.string.destination_hint)
        } else {
            context.getString(R.string.destination_coordinates, destination.latitude, destination.longitude)
        }
        clear.isVisible = destination != null
        navigate.isVisible = destination != null
        navigationMessage.isVisible = false
    }

    fun showNavigationError() {
        navigationMessage.isVisible = true
    }

    fun showLocationStatus(message: CharSequence, @StringRes settingsLabel: Int = 0) {
        locationStatus.text = message
        locationSettings.isVisible = settingsLabel != 0
        if (settingsLabel != 0) locationSettings.setText(settingsLabel)
        locationPanel.isVisible = true
    }

    fun showMapState(state: MapState) {
        mapLoading.isVisible = state == MapState.LOADING
        mapError.isVisible = state == MapState.UNAVAILABLE
    }

    val isMapUnavailable get() = mapError.isVisible

    fun showTecLive(enabled: Boolean, status: String = "", source: String? = null) {
        if (tecToggle.isSelected != enabled) {
            tecToggle.isSelected = enabled
            tecToggle.background = ripple(if (enabled) lime else white, 18)
        }
        tecDetails.isVisible = enabled
        tecDetails.isClickable = source != null
        tecDetails.isFocusable = source != null
        if (tecStatus.text.toString() != status) tecStatus.text = status
        tecSource.isVisible = source != null
        if (tecSource.text.toString() != source.orEmpty()) tecSource.text = source
    }

    fun showTecLine(line: String?) {
        tecLineSearch.text = if (line == null) context.getString(R.string.tec_line_search)
        else context.getString(R.string.tec_line_filter, line)
    }

    fun showTecTrip(model: TripPanelModel?) {
        if (lastTrip == model) return
        val previous = lastTrip
        lastTrip = model
        destinationPane.isVisible = model == null && !journeyMapCard.isVisible
        tripCard.isVisible = model != null
        if (model == null) {
            collapseTecTrip()
            return
        }
        tripTitle.text = model.title
        tripDirection.text = model.direction
        tripDirection.isVisible = model.direction.isNotBlank()
        tripStatus.text = model.status
        tripTrace.isVisible = model.hasTrace
        tripTable.isVisible = model.rows.isNotEmpty()
        tripChevron.isVisible = tripTable.isVisible
        tripHeading.isClickable = tripTable.isVisible
        tripHeading.isFocusable = tripTable.isVisible
        tripSource.text = model.source
        tripSource.isVisible = model.source.isNotBlank()
        if (model.rows != previous?.rows) {
            val oldY = tripScroll.scrollY
            tripRows.removeAllViews()
            model.rows.forEach { tripRows.addView(tripRow(it)) }
            tripScroll.post {
                if (lastTrip?.rows != model.rows) return@post
                val focus = model.rows.indexOfFirst { it.current }
                val firstLoad = previous?.rows.isNullOrEmpty()
                val top = if (firstLoad) tripRows.getChildAt(focus)?.top ?: 0 else oldY
                tripScroll.scrollTo(0, top)
            }
        }
    }

    fun collapseTecTrip(): Boolean = setTripExpanded(false)

    private fun setTripExpanded(expanded: Boolean): Boolean {
        if (isTripExpanded == expanded || (expanded && lastTrip?.rows.isNullOrEmpty())) return false
        isTripExpanded = expanded
        sizeTripPane()
        if (expanded) onTripLayoutChanged() else mapFrame.doOnNextLayout { onTripLayoutChanged() }
        return true
    }

    private fun sizeTripPane() {
        val expanded = isTripExpanded
        mapFrame.isVisible = !expanded
        footer.layoutParams = when {
            wide && expanded -> LayoutParams(MATCH_PARENT, MATCH_PARENT)
            wide -> LayoutParams(0, MATCH_PARENT, 1f).apply { marginStart = dp(8) }
            expanded -> LayoutParams(MATCH_PARENT, 0, 1f)
            else -> LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(8) }
        }
        val fill = expanded || wide
        tripCard.updateLayoutParams<FrameLayout.LayoutParams> { height = if (fill) MATCH_PARENT else WRAP_CONTENT }
        tripTable.updateLayoutParams<LayoutParams> {
            height = if (fill) 0 else WRAP_CONTENT
            weight = if (fill) 1f else 0f
        }
        tripScroll.updateLayoutParams<LayoutParams> {
            height = if (fill) 0 else previewHeight
            weight = if (fill) 1f else 0f
        }
        tripChevron.rotation = if (expanded) 180f else 0f
        val action = if (expanded) R.string.tec_trip_collapse else R.string.tec_trip_expand
        ViewCompat.replaceAccessibilityAction(
            tripHeading, AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_CLICK, context.getString(action)
        ) { _, _ -> setTripExpanded(!isTripExpanded) }
    }

    private fun tripRow(row: TripPanelRow, header: Boolean = false) = LinearLayout(context).apply {
        gravity = Gravity.TOP
        val color = if (header) muted else ink
        if (row.current) background = surface(softGreen, 10)
        setPadding(dp(6), dp(6), dp(6), dp(6))
        addView(label(12, color, emphasis = header || row.current).apply { text = row.stop },
            LayoutParams(0, WRAP_CONTENT, 1.65f))
        addView(label(12, color, emphasis = header).apply { text = row.planned },
            LayoutParams(0, WRAP_CONTENT, 0.65f).apply { marginStart = dp(5) })
        addView(label(12, color, emphasis = header).apply { text = tripLiveText(row) },
            LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(5) })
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
        background = surface(forest, 16)
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = dp(44)
        setPadding(dp(14), dp(8), dp(14), dp(8))
        addView(ImageView(context).apply {
            setImageResource(R.drawable.letec_wordmark)
            contentDescription = context.getString(R.string.app_name)
            scaleType = ImageView.ScaleType.FIT_CENTER
        }, LayoutParams(dp(92), dp(16)))
        addView(label(14, white, emphasis = true).apply {
            setText(R.string.explorer_title)
            gravity = Gravity.END or Gravity.CENTER_VERTICAL
            ViewCompat.setAccessibilityHeading(this, true)
        }, LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(10) })
    }

    private fun mapSurface(mapView: MapView, onZoomIn: () -> Unit, onZoomOut: () -> Unit, onLocate: () -> Unit) =
        FrameLayout(context).apply {
            background = surface(context.getColor(R.color.explorer_map_placeholder), 26)
            clipToOutline = true
            addView(mapView, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))

            addView(column().apply {
                addView(LinearLayout(context).apply {
                    addView(tecToggle, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
                    addView(tecLineSearch, LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = dp(6) })
                    tecToggle.elevation = dp(2).toFloat()
                    tecLineSearch.elevation = dp(2).toFloat()
                }, rowParams(width = WRAP_CONTENT))
                addView(tecDetails, rowParams(top = 6, width = WRAP_CONTENT))
            }, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.TOP or Gravity.START).apply {
                marginStart = dp(12)
                marginEnd = dp(44)
                topMargin = dp(12)
            })

            val zoom = column().apply {
                background = surface(white, 20)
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
                addView(actionButton(
                    R.string.my_location, lime, forest, startIcon = R.drawable.ic_explorer_locate, action = onLocate
                ).apply {
                    elevation = dp(3).toFloat()
                }, rowParams(top = 8, width = WRAP_CONTENT))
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
        background = surface(white, 26, line)
        setPadding(dp(16), dp(14), dp(16), dp(14))
        val row = LinearLayout(context).apply {
            gravity = Gravity.TOP
            addView(ImageView(context).apply {
                background = surface(softGreen, 16)
                setImageResource(R.drawable.ic_explorer_pin)
                scaleType = ImageView.ScaleType.CENTER
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, LayoutParams(dp(46), dp(46)))
            addView(column().apply {
                addView(label(11, muted, emphasis = true).apply {
                    setText(R.string.destination_section)
                    letterSpacing = 0.12f
                    isAllCaps = true
                })
                addView(destinationTitle.apply {
                    ViewCompat.setAccessibilityHeading(this, true)
                    accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
                }, rowParams(top = 3))
                addView(destinationDetails, rowParams(top = 4))
            }, LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(12) })
            addView(clear, LayoutParams(dp(48), dp(48)).apply { marginStart = dp(6) })
        }
        addView(row)
        addView(plan, rowParams(top = 12))
        addView(navigate, rowParams(top = 6))
        addView(navigationMessage, rowParams(top = 8))
        addView(locationPanel, rowParams(top = 10))
    }

    private fun column() = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }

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
        @DrawableRes endIcon: Int = 0,
        action: () -> Unit,
    ) = Button(context).apply {
        setText(title)
        setTextColor(foreground)
        textSize = 14f
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        isAllCaps = false
        stateListAnimator = null
        background = ripple(fill, 18)
        setPadding(dp(14), dp(10), dp(14), dp(10))
        minWidth = dp(48)
        minimumHeight = dp(48)
        minHeight = dp(48)
        compoundDrawablePadding = dp(8)
        setCompoundDrawablesRelativeWithIntrinsicBounds(startIcon, 0, endIcon, 0)
        setOnClickListener { action() }
    }

    private fun iconButton(@DrawableRes icon: Int, @StringRes description: Int, fill: Int, action: () -> Unit) =
        ImageButton(context).apply {
            contentDescription = context.getString(description)
            setImageResource(icon)
            scaleType = ImageView.ScaleType.CENTER
            stateListAnimator = null
            background = ripple(fill, 16)
            setPadding(0, 0, 0, 0)
            setOnClickListener { action() }
        }

    private fun ripple(fill: Int, radius: Int) =
        RippleDrawable(ColorStateList.valueOf(0x223F826B), surface(fill, radius), null)

    private fun surface(fill: Int, radius: Int, stroke: Int? = null) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(radius).toFloat()
        if (stroke != null) setStroke(dp(1), stroke)
    }

    private fun dp(value: Int) = (value * context.resources.displayMetrics.density).roundToInt()
}
