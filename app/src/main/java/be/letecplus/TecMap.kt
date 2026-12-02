package be.letecplus

import be.letecplus.ExplorerScreen.LineTimetableLayout

import android.app.Activity
import android.app.AlertDialog
import android.widget.Toast
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.graphics.PointF
import android.graphics.RectF
import android.net.Uri
import android.os.Bundle
import androidx.core.graphics.drawable.toBitmap
import be.letecplus.tec.AlightingProximity
import be.letecplus.tec.FavoriteJourney
import be.letecplus.tec.FavoriteLine
import be.letecplus.tec.JourneyAlerts
import be.letecplus.tec.JourneyFollowCache
import be.letecplus.tec.JourneyFollowSnapshot
import be.letecplus.tec.JourneyLeg
import be.letecplus.tec.JourneyPlace
import be.letecplus.tec.JourneyRideProgress
import be.letecplus.tec.RideProgressEvent
import be.letecplus.tec.JourneySegment
import be.letecplus.tec.NearbyStop
import be.letecplus.tec.SchedulePreparation
import be.letecplus.tec.TecLineCourse
import be.letecplus.tec.TecLineMap
import be.letecplus.tec.TecLineTrace
import be.letecplus.tec.TecSearchLine
import be.letecplus.tec.TEC_SOURCE_PAGE
import be.letecplus.tec.TecMode
import be.letecplus.tec.TecJourney
import be.letecplus.tec.TecFavorites
import be.letecplus.tec.TecPoint
import be.letecplus.tec.TecRepository
import be.letecplus.tec.TecRepository.LiveStatus
import be.letecplus.tec.TecRoute
import be.letecplus.tec.TecScheduleInfo
import be.letecplus.tec.TecSchedule
import be.letecplus.tec.TecScheduledVehicle
import be.letecplus.tec.TecStop
import be.letecplus.tec.TecTripKey
import be.letecplus.tec.TecTripSchedule
import be.letecplus.tec.TecTripStop
import be.letecplus.tec.TecVehicle
import be.letecplus.tec.directWalkingJourney
import be.letecplus.tec.alightingProximity
import be.letecplus.tec.destinationPoint
import be.letecplus.tec.TEC_LIVE_RADIUS_KM
import be.letecplus.tec.geometry
import be.letecplus.tec.liveVehicles
import be.letecplus.tec.reachesEnd
import be.letecplus.tec.tecFresh
import be.letecplus.tec.tecZone
import be.letecplus.tec.tripTimes
import be.letecplus.tec.withGpsEstimates
import be.letecplus.tec.withoutLivePositions
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory.circleColor
import org.maplibre.android.style.layers.PropertyFactory.circleRadius
import org.maplibre.android.style.layers.PropertyFactory.circleStrokeColor
import org.maplibre.android.style.layers.PropertyFactory.circleStrokeWidth
import org.maplibre.android.style.layers.PropertyFactory.iconAllowOverlap
import org.maplibre.android.style.layers.PropertyFactory.iconIgnorePlacement
import org.maplibre.android.style.layers.PropertyFactory.iconImage
import org.maplibre.android.style.layers.PropertyFactory.lineCap
import org.maplibre.android.style.layers.PropertyFactory.lineColor
import org.maplibre.android.style.layers.PropertyFactory.lineJoin
import org.maplibre.android.style.layers.PropertyFactory.lineOpacity
import org.maplibre.android.style.layers.PropertyFactory.lineWidth
import org.maplibre.android.style.layers.PropertyFactory.textAnchor
import org.maplibre.android.style.layers.PropertyFactory.textColor
import org.maplibre.android.style.layers.PropertyFactory.textField
import org.maplibre.android.style.layers.PropertyFactory.textFont
import org.maplibre.android.style.layers.PropertyFactory.textHaloColor
import org.maplibre.android.style.layers.PropertyFactory.textHaloWidth
import org.maplibre.android.style.layers.PropertyFactory.textOffset
import org.maplibre.android.style.layers.PropertyFactory.textSize
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.LineString
import org.maplibre.geojson.Point

internal class TecMap(
    private val activity: Activity,
    private val screen: ExplorerScreen,
    enabled: Boolean,
    initialLine: String?,
    initialRouteId: String?,
    initialLineDirection: String?,
    private val reloadMap: () -> Unit,
    private val onJourneyMapChanged: () -> Unit,
    private val onFollowLocation: (requestPermission: Boolean) -> Unit,
    private val onJourneyFollowEnded: () -> Unit,
    private val onAlightingApproach: (stop: String) -> Boolean,
    private val onClearAlightingAlert: () -> Unit,
    private val automaticJourneyProgress: () -> Boolean,
    private val currentPosition: () -> JourneyPlace?,
    private val locateDeparture: suspend () -> DepartureLocation,
    private val openLocationSettings: () -> Unit,
    private val stopFollowingLocation: () -> Unit,
    private val requestNotificationPermission: () -> Unit = {},
) {
    private val repository = TecRepository.get(activity)
    private val favorites = TecFavorites(activity.applicationContext)
    private val scope = MainScope()
    private var map: MapLibreMap? = null
    private var source: GeoJsonSource? = null
    private var traceSource: GeoJsonSource? = null
    private var stopSource: GeoJsonSource? = null
    private var lineMap: TecLineMap? = null
    private var displayedStops = emptyMap<String, TecStop>()
    private var info: TecScheduleInfo? = null
    private var liveMapStatus = emptyList<String>()
    private var displayed = emptyMap<String, TecVehicle>()
    private var displayedVehicles = emptyList<TecVehicle>()
    private var vehicleSymbols = emptyList<VehicleSymbol>()
    private var renderedTraces = emptyList<TecLineTrace>()
    private var renderedStops = emptyList<TecStop>()
    private var renderedMetroStops = emptySet<String>()
    private var renderedSelectedStop: String? = null
    private var viewportJob: Job? = null
    private var cameraMoving = false
    private var scheduleJob: Job? = null
    private var stalePrompt: AlertDialog? = null
    private var liveJob: Job? = null
    private var refreshOnResume = false
    private var stopJob: Job? = null
    private var estimateJob: Job? = null
    private var estimateCenter: TecPoint? = null
    private var estimatedUntil = Instant.EPOCH
    private var scheduledVehicles = emptyList<TecScheduledVehicle>()
    private var tripJob: Job? = null
    private var journeyLiveJob: Job? = null
    private var journeyPositionJob: Job? = null
    private var tripLoad: Job? = null
    private var selected: TecVehicle? = null
    private var selectedCourse: TecLineCourse? = null
    private var courseGpsFitted = false
    private var selectedStop: TecStop? = null
    private var tripSchedule: TecTripSchedule? = null
    private var tripLoading = false
    private var foreground = false
    private var search: TecSearchDialog? = null
    private var lineCourses: LineCoursesDialog? = null
    /** Departure picked in the line timetable: its own route replaces the whole line's on the map. */
    private var timetableTripKey: TecTripKey? = null
    private var timetableTrip: TecTripSchedule? = null
    private var timetableTripJob: Job? = null
    private var selectedLine: TecSearchLine? = null
    private var lineCourseDay: LocalDate? = null
    var lineCourseDirection = initialLineDirection.takeIf { initialRouteId != null }
        private set
    private var openCoursesAfterSearch = false
    private var favoritesDialog: TecFavoritesDialog? = null
    private var nearbyDialog: NearbyStopsDialog? = null
    private val browsingStopsOrFavorites get() = nearbyDialog != null || favoritesDialog != null
    private var nearbyJob: Job? = null
    private var nearbyCenter: TecPoint? = null
    private var nearbyAreas = emptyList<NearbyStop>()
    private val journeyLayer = JourneyMapLayer(activity)
    private var mapJourney: TecJourney? = null
    val isJourneyMapOpen get() = mapJourney != null
    private var journeyGeometry = emptyList<JourneySegment>()
    private var journeyMapJob: Job? = null
    private var journeyFollowIndex: Int? = null
    val isJourneyFollowActive: Boolean
        get() = journeyFollowIndex?.let { mapJourney?.legs?.getOrNull(it) } != null
    private var journeyFix: TecPoint? = null
    private var journeyAccuracy = Float.NaN
    private var journeyFixExpiry: Job? = null
    private var journeyBoarded = false
    private var journeyRideProgress: JourneyRideProgress? = null
    private var journeyAlightingAlertSent = false
    private var lastJourneyFixMillis = Long.MIN_VALUE
    private var restoredJourney = false
    private val journeyFollowCache = JourneyFollowCache(activity.applicationContext)
    private val journeyFollowWrites = Channel<JourneyFollowSnapshot?>(Channel.CONFLATED)

    var enabled = enabled
        private set

    var routeFilter = initialRouteId
        private set

    var lineFilter = initialLine.takeIf { initialRouteId != null }
        private set

    init {
        val cache = journeyFollowCache
        val writes = journeyFollowWrites
        CoroutineScope(Dispatchers.IO).launch {
            for (snapshot in writes) {
                if (snapshot == null) cache.clear() else cache.save(snapshot)
            }
        }
        screen.showTecLine(lineFilter)
        scope.launch {
            repository.schedule.preparation.collect {
                renderLive()
                renderTrip()
            }
        }
        scope.launch {
            combine(repository.schedule.preparation, repository.schedule.progress, ::Pair).collect { (state, fraction) ->
                renderScheduleProgress(state, fraction)
            }
        }
    }

    fun attach(map: MapLibreMap) {
        this.map = map
        map.addOnCameraMoveStartedListener {
            cameraMoving = true
            viewportJob?.cancel()
            nearbyJob?.cancel()
        }
        map.addOnCameraIdleListener {
            cameraMoving = false
            updateNearbyViewport()
            updateLive()
        }
        map.addOnMapClickListener { point ->
            if (mapJourney != null) return@addOnMapClickListener false
            val center = map.projection.toScreenLocation(point)
            val padding = 12 * activity.resources.displayMetrics.density
            val target = RectF(center.x - padding, center.y - padding, center.x + padding, center.y + padding)
            fun distance(point: TecPoint): Double {
                val screenPoint = map.projection.toScreenLocation(LatLng(point.latitude, point.longitude))
                return kotlin.math.hypot((screenPoint.x - center.x).toDouble(), (screenPoint.y - center.y).toDouble())
            }
            fun vehicleAt(features: List<Feature>): TecVehicle? = features.mapNotNull { feature ->
                val id = feature.getStringProperty("id")
                displayed[id]
            }.minByOrNull { distance(it.point) }
            val icon = vehicleAt(map.queryRenderedFeatures(center, LAYER_ID))
            val vehicle = icon ?: vehicleAt(map.queryRenderedFeatures(target, LAYER_ID, LABEL_LAYER_ID))
            val stop = map.queryRenderedFeatures(target, STOP_LAYER_ID, STOP_LABEL_LAYER_ID)
                .mapNotNull { displayedStops[it.getStringProperty("id")] }.minByOrNull { distance(it.point) }
            when {
                icon != null -> showVehicle(icon)
                stop != null && (vehicle == null || distance(stop.point) < distance(vehicle.point)) -> {
                    val area = if (routeFilter == null && selected == null && selectedCourse == null)
                        nearbyAreas.firstOrNull { it.main.id == stop.id } else null
                    if (area != null) showNearby(area) else showStop(stop)
                }
                vehicle != null -> showVehicle(vehicle)
                else -> return@addOnMapClickListener false
            }
            true
        }
        updateLive()
    }

    fun beforeStyleChange() {
        source = null
        traceSource = null
        stopSource = null
        displayedStops = emptyMap()
        journeyLayer.detach()
        displayed = emptyMap()
        displayedVehicles = emptyList()
        vehicleSymbols = emptyList()
        renderedTraces = emptyList()
        renderedStops = emptyList()
        renderedMetroStops = emptySet()
        renderedSelectedStop = null
        updateLive()
    }

    fun styleLoaded(style: Style) {
        val metro = Expression.eq(Expression.get("metro"), Expression.literal(true))
        val metroColor = Expression.color(activity.getColor(R.color.journey_metro))
        val forest = Expression.color(activity.getColor(R.color.explorer_forest))
        val lime = Expression.color(activity.getColor(R.color.explorer_lime))
        val white = Expression.color(Color.WHITE)
        val routeColor = Expression.switchCase(metro, metroColor, forest)
        val approximate = Expression.eq(Expression.get("approximate"), Expression.literal(true))
        traceSource = GeoJsonSource(TRACE_SOURCE, FeatureCollection.fromFeatures(emptyList<Feature>())).also(style::addSource)
        style.addLayer(LineLayer("tec-trace-outline", TRACE_SOURCE).withFilter(Expression.not(approximate)).withProperties(
            lineColor(Expression.switchCase(metro, white, lime)), lineWidth(9f),
            lineCap(Property.LINE_CAP_ROUND), lineJoin(Property.LINE_JOIN_ROUND),
        ))
        style.addLayer(LineLayer("tec-trace", TRACE_SOURCE).withFilter(Expression.not(approximate)).withProperties(
            lineColor(routeColor), lineWidth(4f),
            lineCap(Property.LINE_CAP_ROUND), lineJoin(Property.LINE_JOIN_ROUND),
        ))
        style.addLayer(LineLayer("tec-trace-approximate", TRACE_SOURCE).withFilter(approximate).withProperties(
            lineColor(routeColor), lineWidth(3f), lineOpacity(0.72f),
            org.maplibre.android.style.layers.PropertyFactory.lineDasharray(arrayOf(2f, 2f)),
            lineCap(Property.LINE_CAP_ROUND), lineJoin(Property.LINE_JOIN_ROUND),
        ))
        stopSource = GeoJsonSource(STOP_SOURCE, FeatureCollection.fromFeatures(emptyList<Feature>())).also(style::addSource)
        val stopSelected = Expression.eq(Expression.get("selected"), Expression.literal(true))
        val selectedColor = Expression.switchCase(metro,
            Expression.color(activity.getColor(R.color.tec_metro_selected)), lime)
        style.addLayer(CircleLayer(STOP_LAYER_ID, STOP_SOURCE).withProperties(
            circleRadius(Expression.switchCase(stopSelected, Expression.literal(6f), Expression.literal(3.6f))),
            circleColor(Expression.switchCase(stopSelected, selectedColor, white)),
            circleStrokeColor(Expression.switchCase(metro, metroColor, Expression.color(activity.getColor(R.color.transit_primary)))),
            circleStrokeWidth(1.8f),
        ).apply { minZoom = 8f })
        style.addLayer(SymbolLayer(STOP_LABEL_LAYER_ID, STOP_SOURCE).withProperties(
            textField(Expression.get("name")), textFont(arrayOf("Noto Sans Regular")),
            textSize(11f), textAnchor(Property.TEXT_ANCHOR_TOP), textOffset(arrayOf(0f, 0.75f)),
            textColor(routeColor), textHaloColor(Color.WHITE), textHaloWidth(1.5f),
        ).apply { minZoom = 15f })
        journeyLayer.install(style)
        style.addImage(BUS_IMAGE, requireNotNull(activity.getDrawable(R.drawable.ic_tec_bus)).toBitmap())
        style.addImage(METRO_IMAGE, requireNotNull(activity.getDrawable(R.drawable.ic_tec_metro)).toBitmap())
        style.addImage(ESTIMATED_BUS_IMAGE, requireNotNull(activity.getDrawable(R.drawable.ic_tec_bus_estimated)).toBitmap())
        style.addImage(ESTIMATED_METRO_IMAGE, requireNotNull(activity.getDrawable(R.drawable.ic_tec_metro_estimated)).toBitmap())
        source = GeoJsonSource(SOURCE_ID, FeatureCollection.fromFeatures(emptyList<Feature>())).also(style::addSource)
        style.addLayer(SymbolLayer(LAYER_ID, SOURCE_ID).withProperties(
            iconImage(Expression.get("icon")), iconAllowOverlap(true), iconIgnorePlacement(true),
        ))
        style.addLayer(SymbolLayer(LABEL_LAYER_ID, SOURCE_ID).withProperties(
            textField(Expression.get("line")),
            textFont(arrayOf("Noto Sans Regular")),
            textAnchor(Property.TEXT_ANCHOR_TOP),
            textOffset(arrayOf(0f, 1.45f)),
            textSize(12f),
            textColor(activity.getColor(R.color.explorer_forest)),
            textHaloColor(Color.WHITE),
            textHaloWidth(1.5f),
        ))
        journeyLayer.installDestination(style)
        renderJourneyLayer()
        if (journeyFollowIndex == null && journeyGeometry.isNotEmpty()) fitJourney()
        renderTrace()
        updateNearbyViewport()
        updateLive()
    }

    fun start() {
        foreground = true
        refreshOnResume = true
        prepareSchedule()
        updateNearbyViewport()
        nearbyDialog?.setForeground(true)
        updateLive()
        updateTripPolling()
        if (!restoredJourney) {
            restoredJourney = true
            scope.launch {
                val cached = withContext(Dispatchers.IO) { journeyFollowCache.load() }
                if (!foreground) restoredJourney = false
                else if (cached != null && mapJourney == null && search == null && !browsingStopsOrFavorites && lineCourses == null) {
                    showJourneyMap(cached.journey, cached)
                }
            }
        }
    }

    fun stop() {
        foreground = false
        nearbyJob?.cancel()
        nearbyDialog?.setForeground(false)
        viewportJob?.cancel()
        if (!isJourneyFollowActive) {
            clearJourneyLocation()
            liveJob?.cancel()
            liveJob = null
        }
        estimateJob?.cancel()
        estimateJob = null
        updateTripPolling()
    }

    fun close() {
        journeyFollowWrites.close()
        openCoursesAfterSearch = false
        search?.dismiss()
        lineCourses?.dismiss()
        nearbyDialog?.dismiss()
        favoritesDialog?.dismiss()
        scope.cancel()
    }

    fun toggle() {
        enabled = !enabled
        if (!enabled) closeTrip()
        renderTrace()
        updateLive()
    }

    fun onTripLayoutChanged() = updateLive()

    fun closeTrip(): Boolean {
        if (selected == null && selectedCourse == null && selectedStop == null) return false
        selected = null
        selectedCourse = null
        selectedStop = null
        tripSchedule = null
        tripLoad?.cancel()
        tripLoad = null
        tripLoading = false
        updateTripPolling()
        screen.showTecTrip(null)
        renderTrace()
        updateLive()
        return true
    }

    fun closeTripOrShowCourses(): Boolean {
        val course = selectedCourse
        val closed = closeTrip()
        if (closed && course != null) showLineCourses(course.line, course.routeId, course.mode, course.key)
        return closed
    }

    fun closeLineTimetable(): Boolean {
        val timetable = lineCourses ?: return false
        if (!screen.isLineTimetableActive) return false
        if (screen.lineTimetableLayout != LineTimetableLayout.SPLIT) {
            screen.setLineTimetableLayout(LineTimetableLayout.SPLIT)
        } else {
            timetable.dismiss()
            setLineFilter(null)
        }
        return true
    }

    fun fitTrip() {
        val position = courseVehicle(Instant.now())?.point
        val shape = (tripSchedule?.mapTrace.orEmpty() + listOfNotNull(position)).distinct()
        if (shape.size < 2) {
            position?.let { map?.animateCamera(CameraUpdateFactory.newLatLngZoom(LatLng(it.latitude, it.longitude), 15.0)) }
            return
        }
        val bounds = LatLngBounds.Builder().includes(shape.map { LatLng(it.latitude, it.longitude) }).build()
        val padding = (28 * activity.resources.displayMetrics.density).roundToInt()
        map?.animateCamera(CameraUpdateFactory.newLatLngBounds(bounds, padding))
    }

    fun focusStop(stop: TecStop) {
        val ready = map ?: return
        val inTrip = tripSchedule?.stops?.any { it.id == stop.id } == true
        if (!inTrip && selectedStop?.id != stop.id) return
        if (inTrip) selectTripStop(stop)
        stopFollowingLocation()
        if (screen.isMapUnavailable) reloadMap()
        ready.animateCamera(CameraUpdateFactory.newLatLngZoom(
            LatLng(stop.point.latitude, stop.point.longitude), 14.5,
        ))
    }

    fun openSource() {
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(TEC_SOURCE_PAGE)))
        } catch (_: ActivityNotFoundException) {
            message(R.string.tec_source_link, TEC_SOURCE_PAGE)
        }
    }

    fun showDataInfo() {
        val live = repository.live
        val snapshot = live.snapshot
        val unknown = activity.getString(R.string.tec_data_date_unknown)
        val details = buildList {
            if (!screen.isTripExpanded) addAll(liveMapStatus)
            if (repository.usingPublicFallback) add(activity.getString(R.string.tec_live_public_fallback))
            add(activity.getString(R.string.tec_data_refresh, live.refreshedAt?.let(LIVE_DATE::format) ?: unknown))
            add(activity.getString(R.string.tec_data_live_date, snapshot?.published?.let(LIVE_DATE::format) ?: unknown))
            add(activity.getString(R.string.tec_data_schedule_date, info?.published?.let(DATE::format) ?: unknown))
            if (info == null) preparationMessage()?.let { add(activity.getString(it)) }
        }
        dialog(R.string.tec_data_info).setMessage(details.joinToString("\n\n")).show()
    }

    fun showSearch(journey: Boolean, position: JourneyPlace?, pin: JourneyPlace?, savedJourney: FavoriteJourney? = null,
                   prefilledFrom: JourneyPlace? = null, prefilledTo: JourneyPlace? = null, restored: Bundle? = null) {
        if (search != null) {
            closeJourneyMap()
            return
        }
        val dialog = TecSearchDialog(activity, journey, position, pin, repository.schedule.preparation,
            prefilledFrom = prefilledFrom, prefilledTo = prefilledTo, restored = restored,
            locateDeparture = locateDeparture, openLocationSettings = openLocationSettings,
            load = { readSchedule { schedule, _ -> schedule.searchCatalog() } },
            plan = plan@{ from, to, departure, showSchedulePreparation ->
                fun walking() = directWalkingJourney(from, to, maxOf(departure, Instant.now()))
                if (!withContext(Dispatchers.IO) { repository.schedule.hasJourneyCache() }) {
                    showSchedulePreparation(true)
                    val preparation = prepareSchedule()
                    if (walking() == null) preparation.join() else withTimeoutOrNull(4_000) { preparation.join() }
                    showSchedulePreparation(false)
                    if (!withContext(Dispatchers.IO) { repository.schedule.hasJourneyCache() }) {
                        return@plan walking()?.let(::listOf)
                    }
                }
                val now = Instant.now()
                val useLive = departure <= now.plusSeconds(90 * 60)
                if (useLive && foreground) {
                    val updates = if (repository.tripUpdates.snapshot?.let { tecFresh(it.published, now) } != true) {
                        journeyLiveJob?.takeIf(Job::isActive)
                            ?: scope.launch { repository.pollTrips() }.also { journeyLiveJob = it }
                    } else null
                    val positions = if (repository.live.snapshot?.isFresh(now) != true) {
                        journeyPositionJob?.takeIf(Job::isActive)
                            ?: scope.launch { repository.pollVehicles(resumed = false) }.also { journeyPositionJob = it }
                    } else null
                    withTimeoutOrNull(1_500) {
                        updates?.join()
                        positions?.join()
                    }
                }
                val realtime = repository.tripUpdates.snapshot.takeIf { useLive }
                val positions = repository.live.snapshot.takeIf { useLive }
                val effectiveDeparture = maxOf(departure, Instant.now())
                val transit = withTimeout(20_000) {
                    withContext(Dispatchers.IO) {
                        val context = currentCoroutineContext()
                        repository.schedule.journeys(from, to, effectiveDeparture, realtime, positions) { context.ensureActive() }
                    }
                }
                transit ?: directWalkingJourney(from, to, effectiveDeparture)?.let(::listOf)
            },
            selectLine = ::selectLine,
            isLineFavorite = favorites::hasLine,
            toggleLineFavorite = { favorites.toggleLine(FavoriteLine(it.routeId, it.label, it.mode, it.directions)) },
            savedJourney = savedJourney,
            isJourneyFavorite = favorites::hasJourney,
            toggleJourneyFavorite = { journey ->
                favorites.toggleJourney(journey).also { added -> if (!added) forgetJourneyAlert(activity, journey) }
            },
            showJourneyMap = ::showJourneyMap,
            positions = { repository.live.snapshot?.freshVehiclesByTrip(Instant.now()).orEmpty() },
            onClosed = {
                search = null
                if (openCoursesAfterSearch) {
                    openCoursesAfterSearch = false
                    lineFilter?.let { label -> routeFilter?.let { showLineCourses(label, it) } }
                }
                updateLive()
                updateTripPolling()
            },
        )
        search = dialog
        dialog.show()
        updateLive()
        updateTripPolling()
    }

    private fun showJourneyMap(journey: TecJourney, cached: JourneyFollowSnapshot? = null) {
        search?.hide()
        closeTrip()
        stopFollowingLocation()
        journeyMapJob?.cancel()
        mapJourney = journey
        journeyFollowIndex = cached?.activeLegIndex
        journeyBoarded = cached?.boarded == true
        journeyAlightingAlertSent = cached?.alightingAlertSent == true
        clearJourneyLocation()
        journeyGeometry = cached?.geometry ?: journey.geometry { emptyList() }
        onJourneyMapChanged()
        renderJourneyLayer()
        renderTrace()
        showJourneyPanel(journey, loading = cached == null)
        if (screen.isMapUnavailable) reloadMap()
        updateLive()
        if (cached != null) {
            onFollowLocation(false)
            return
        }
        journeyMapJob = scope.launch {
            journeyGeometry = withContext(Dispatchers.IO) {
                val shapes = mutableMapOf<TecTripKey, List<TecPoint>>()
                journey.geometry { key -> shapes.getOrPut(key) { repository.schedule.trip(key)?.shape.orEmpty() } }
            }
            journeyMapJob = null
            renderJourneyLayer()
            showJourneyPanel(journey)
            if (journeyFollowIndex == null) fitJourney() else persistJourneyFollow()
        }
    }

    fun toggleJourneyFollow() {
        val journey = mapJourney ?: return
        val index = journeyFollowIndex
        if (index == journey.legs.size) {
            closeJourneyMap(returnToOptions = false)
        } else if (index == null) {
            setJourneyFollowIndex(journey, 0)
            onFollowLocation(true)
        } else {
            stopFollowingLocation()
            setJourneyFollowIndex(journey, null)
        }
    }

    fun advanceJourneyFollow() {
        val journey = mapJourney ?: return
        val index = journeyFollowIndex ?: return
        when (journey.legs.getOrNull(index)) {
            is JourneyLeg.Ride -> if (journeyBoarded) {
                setJourneyFollowIndex(journey, index + 1)
            } else {
                confirmBoarding(journey)
            }
            is JourneyLeg.Walk -> setJourneyFollowIndex(journey, index + 1)
            null -> Unit
        }
    }

    private fun confirmBoarding(journey: TecJourney) {
        journeyBoarded = true
        renderJourneyLayer()
        showJourneyPanel(journey)
        persistJourneyFollow()
    }

    fun onJourneyLocation(point: TecPoint, accuracyMetres: Float, elapsedMillis: Long, speedMetresPerSecond: Float?) {
        val journey = mapJourney ?: return
        val index = journeyFollowIndex ?: return
        val leg = journey.legs.getOrNull(index) ?: return
        if (accuracyMetres !in 0f..80f || elapsedMillis <= lastJourneyFixMillis) return
        lastJourneyFixMillis = elapsedMillis
        journeyFix = point
        journeyAccuracy = accuracyMetres
        journeyFixExpiry?.cancel()
        journeyFixExpiry = scope.launch {
            delay(30_000)
            journeyFix = null
            showJourneyPanel(journey)
        }
        val automatic = automaticJourneyProgress()
        if (automatic && leg is JourneyLeg.Walk && leg.reachesEnd(point, accuracyMetres)) {
            setJourneyFollowIndex(journey, index + 1)
            return
        }
        if (leg is JourneyLeg.Ride) {
            val event = if (automatic) {
                val vehicle = leg.trip.key?.let { repository.live.snapshot?.freshVehicleForTrip(it, Instant.now()) }
                val progress = journeyRideProgress ?: JourneyRideProgress(leg).also { journeyRideProgress = it }
                val routeShape = journeyGeometry.firstOrNull { it.legIndex == index && !it.approximate }?.points.orEmpty()
                progress.update(point, accuracyMetres, elapsedMillis, speedMetresPerSecond, journeyBoarded, vehicle, routeShape)
            } else null
            if (event == RideProgressEvent.BOARD) confirmBoarding(journey)
            if (!journeyAlightingAlertSent &&
                leg.alightingProximity(journeyFix, accuracyMetres, journeyBoarded) != AlightingProximity.AHEAD &&
                onAlightingApproach(leg.to)
            ) {
                journeyAlightingAlertSent = true
                persistJourneyFollow()
            }
            if (event == RideProgressEvent.ALIGHT) setJourneyFollowIndex(journey, index + 1)
            else if (event == null) showJourneyPanel(journey)
        } else showJourneyPanel(journey)
    }

    fun resetAutomaticJourneyProgress() {
        journeyRideProgress = null
    }

    fun clearJourneyLocation() {
        journeyFixExpiry?.cancel()
        journeyFixExpiry = null
        journeyFix = null
        journeyRideProgress = null
        if (journeyFollowIndex != null) mapJourney?.let { showJourneyPanel(it) }
    }

    private fun renderJourneyLayer() {
        val journey = mapJourney
        val leg = journeyFollowIndex?.let { journey?.legs?.getOrNull(it) }
        val target = when (leg) {
            is JourneyLeg.Walk -> leg.end
            is JourneyLeg.Ride -> (if (journeyBoarded) leg.exit else leg.board).stop.point
            null -> null
        }
        journeyLayer.render(journeyGeometry, journey?.destinationPoint, journeyFollowIndex, target)
    }

    private fun setJourneyFollowIndex(journey: TecJourney, index: Int?) {
        journeyFollowIndex = index
        journeyBoarded = false
        journeyRideProgress = null
        journeyAlightingAlertSent = false
        onClearAlightingAlert()
        if (index == null || index == journey.legs.size) {
            clearJourneyLocation()
            lastJourneyFixMillis = Long.MIN_VALUE
            onJourneyFollowEnded()
        }
        if (index == journey.legs.size) stopFollowingLocation()
        renderJourneyLayer()
        showJourneyPanel(journey, loading = journeyMapJob?.isActive == true)
        persistJourneyFollow()
        updateLive()
    }

    private fun persistJourneyFollow() {
        val journey = mapJourney ?: return
        val index = journeyFollowIndex?.takeIf { it in journey.legs.indices }
        journeyFollowWrites.trySend(index?.let {
            JourneyFollowSnapshot(journey, journeyGeometry, it, journeyBoarded, journeyAlightingAlertSent)
        })
    }

    private fun showJourneyPanel(journey: TecJourney, loading: Boolean = false) {
        val index = journeyFollowIndex
        if (index == null) {
            val title = activity.getString(R.string.tec_journey_time_range, journeyHour(journey.departure), journeyHour(journey.arrival))
            screen.showJourneyMap(title, when {
                loading -> R.string.tec_journey_map_loading
                journey.services.isEmpty() -> R.string.tec_journey_map_legend
                else -> R.string.tec_journey_map_live_legend
            }, hasOptions = search != null, alerts = alertText(journey.services.flatMap { ride ->
                val calls = ride.trip.calls
                val first = calls.indexOf(ride.board)
                val last = calls.indexOf(ride.exit)
                val stops = if (first >= 0 && last >= first) calls.subList(first, last + 1) else listOf(ride.board, ride.exit)
                repository.serviceAlerts?.messages(ride.trip.routeId, stops.map { it.stop.id }.toSet(),
                    ride.trip.key, Instant.ofEpochSecond(ride.departure), Instant.ofEpochSecond(ride.arrival),
                    ride.trip.mode).orEmpty()
            }))
            return
        }
        val leg = journey.legs.getOrNull(index)
        val step = if (leg == null) activity.getString(R.string.tec_follow_completed)
            else activity.getString(R.string.tec_follow_step, index + 1, journey.legs.size)
        val color = journeyLegColor(index)
        val instruction = when (leg) {
            is JourneyLeg.Walk -> JourneyInstruction(
                activity.getString(R.string.tec_follow_walk_to, leg.to),
                journeyFix?.let {
                    activity.getString(R.string.tec_follow_distance, (it.distanceKm(leg.end) * 1000).roundToInt())
                } ?: activity.getString(R.string.tec_journey_walk_distance, leg.metres),
                R.drawable.ic_journey_walk, R.string.tec_follow_walk_done, color,
            )
            is JourneyLeg.Ride -> {
                val mode = activity.getString(if (leg.trip.mode == TecMode.METRO) R.string.tec_search_metro else R.string.tec_search_bus)
                val service = activity.getString(R.string.tec_journey_vehicle, mode, leg.trip.line)
                if (!journeyBoarded) {
                    val direction = leg.trip.headsign.takeIf(String::isNotBlank)?.let {
                        activity.getString(R.string.tec_follow_direction, service, it)
                    } ?: service
                    JourneyInstruction(
                        activity.getString(R.string.tec_follow_board, leg.from),
                        activity.getString(R.string.tec_follow_departure, direction, journeyHour(leg.departure)),
                        R.drawable.ic_journey_board, R.string.tec_follow_boarded, color,
                    )
                } else {
                    val proximity = leg.alightingProximity(journeyFix, journeyAccuracy, journeyBoarded)
                    val title = when (proximity) {
                        AlightingProximity.AHEAD -> R.string.tec_follow_exit
                        AlightingProximity.APPROACHING -> R.string.tec_follow_prepare_exit
                        AlightingProximity.HERE -> R.string.tec_follow_exit_here
                    }
                    JourneyInstruction(
                        activity.getString(title, leg.to),
                        activity.getString(R.string.tec_follow_arrival, service, journeyHour(leg.arrival)),
                        R.drawable.ic_journey_alight, R.string.tec_follow_alighted, color,
                        urgent = proximity != AlightingProximity.AHEAD,
                    )
                }
            }
            null -> JourneyInstruction(activity.getString(R.string.tec_follow_arrived), journey.legs.last().to,
                R.drawable.ic_destination_marker, null, color)
        }
        screen.showJourneyGuidance(step, instruction)
    }

    private fun journeyHour(seconds: Long) = HOUR.format(Instant.ofEpochSecond(seconds))

    private fun alertText(messages: List<String>): String = messages.distinct().take(3)
        .joinToString("\n\n") { activity.getString(R.string.tec_service_alert, it) }

    fun closeJourneyMap(returnToOptions: Boolean = true): Boolean {
        if (mapJourney == null) return false
        if (isJourneyFollowActive) {
            toggleJourneyFollow()
            return true
        }
        journeyMapJob?.cancel()
        journeyMapJob = null
        mapJourney = null
        journeyFollowIndex = null
        onJourneyMapChanged()
        renderTrace()
        journeyGeometry = emptyList()
        journeyLayer.render(journeyGeometry, null)
        screen.showJourneyMap(null)
        if (returnToOptions) search?.show() else search?.dismiss()
        updateLive()
        return true
    }

    private fun fitJourney() {
        val journey = mapJourney ?: return
        val positions = journey.liveVehicles(repository.live.snapshot, Instant.now())
        val points = (journeyGeometry.flatMap(JourneySegment::points) + journey.destinationPoint + positions.map(TecVehicle::point))
            .map { LatLng(it.latitude, it.longitude) }
        if (points.size < 2 || points.all { it == points.first() }) return
        val bounds = LatLngBounds.Builder().includes(points).build()
        val padding = (40 * activity.resources.displayMetrics.density).roundToInt()
        screen.root.post {
            if (mapJourney === journey && journeyFollowIndex == null) {
                map?.animateCamera(CameraUpdateFactory.newLatLngBounds(bounds, padding))
            }
        }
    }

    private fun selectLine(selection: TecSearchLine?) {
        setLineFilter(selection)
        openCoursesAfterSearch = selection != null
    }

    private fun setLineFilter(selection: TecSearchLine?) {
        val line = selection?.label
        val changed = routeFilter != selection?.routeId
        if (changed) {
            lineCourses?.dismiss()
            closeTrip()
            lineCourseDay = null
            lineCourseDirection = null
        }
        selectedLine = selection
        routeFilter = selection?.routeId
        lineFilter = line
        if (line != null) enabled = true
        if (changed) loadLineMap() else renderTrace()
        screen.showTecLine(line)
        val metro = selection?.mode == TecMode.METRO
        if (metro) focusMetroArea()
        updateLive()
    }

    private fun showLineCourses(
        line: String, routeId: String, mode: TecMode = info?.routes?.get(routeId)?.mode ?: TecMode.OTHER,
        departureKey: TecTripKey? = null,
    ) {
        if (lineCourses != null) {
            if (screen.lineTimetableLayout == LineTimetableLayout.MAP) {
                screen.setLineTimetableLayout(LineTimetableLayout.SPLIT)
            }
            return
        }
        val initialDay = lineCourseDay ?: Instant.now().atZone(tecZone).toLocalDate()
        val dialog = LineCoursesDialog(activity, line, initialDay,
            loadCancelled = { day ->
                repository.pollTrips()
                val now = Instant.now()
                repository.tripUpdates.snapshot?.takeIf { tecFresh(it.published, now) }?.trips
                    ?.filter { (key, update) -> key.day == day && update.cancelled }?.keys.orEmpty()
            },
            loadAlerts = { day ->
                repository.pollAlerts()
                val start = day.atStartOfDay(tecZone).toInstant()
                val end = day.plusDays(1).atStartOfDay(tecZone).toInstant().minusSeconds(1)
                if (end < start) emptyList() else repository.serviceAlerts?.messages(routeId,
                    from = start, to = end, mode = info?.routes?.get(routeId)?.mode, lineOnly = true)
            },
            load = { day ->
                suspend fun readDay() = withContext(Dispatchers.IO) {
                    val context = currentCoroutineContext()
                    repository.schedule.lineCourses(routeId, line, day) { context.ensureActive() }
                }
                readDay() ?: run {
                    prepareSchedule().join()
                    readDay()
                }
            },
            loadStops = { key -> withContext(Dispatchers.IO) { repository.schedule.trip(key)?.stops.orEmpty() } },
            dayChanged = { lineCourseDay = it },
            select = ::showCourse,
            beginResize = screen::beginLineTimetableDrag,
            moveResize = screen::moveLineTimetableDrag,
            endResize = screen::endLineTimetableDrag,
            close = {
                lineCourses?.dismiss()
                if (routeFilter == routeId) setLineFilter(null)
            },
            closed = {
                lineCourses = null
                showTimetableDeparture(null)
                screen.showLineTimetable(null)
                updateLive()
                updateTripPolling()
            },
            initialDirectionKey = lineCourseDirection,
            initialDepartureKey = departureKey,
            directionChanged = { lineCourseDirection = it },
            departureChanged = ::showTimetableDeparture,
            initialFavorite = favorites.hasLine(routeId),
            toggleFavorite = {
                val selected = selectedLine?.takeIf { it.routeId == routeId }
                favorites.toggleLine(FavoriteLine(routeId, line,
                    selected?.mode ?: info?.routes?.get(routeId)?.mode ?: mode, selected?.directions.orEmpty()))
            },
        )
        lineCourses = dialog
        screen.showLineTimetable(dialog.view, line)
        scope.launch {
            stopJob?.join()
            screen.root.post {
                if (lineCourses === dialog && screen.isLineTimetableActive && routeFilter == routeId) fitLine()
            }
        }
        updateLive()
    }

    /**
     * Some lines take a different route depending on the hour (a longer loop at peak times): the map follows the
     * departure selected in the timetable instead of drawing every route of the line at once.
     */
    private fun showTimetableDeparture(key: TecTripKey?) {
        if (key == timetableTripKey) return
        timetableTripKey = key
        timetableTripJob?.cancel()
        if (key == null) {
            timetableTrip = null
            renderTrace()
            return
        }
        timetableTripJob = scope.launch {
            val schedule = withContext(Dispatchers.IO) { repository.schedule.trip(key) }
            if (timetableTripKey != key) return@launch
            timetableTrip = schedule
            renderTrace()
        }
    }

    /** The timetable's departure, while the timetable (and no single trip) is what the map shows. */
    private fun timetableTripShown(): TecTripSchedule? =
        timetableTrip?.takeIf { lineCourses != null && selectedCourse == null && selected == null }

    private fun fitLine() {
        val points = lineMap?.stops.orEmpty().map { LatLng(it.point.latitude, it.point.longitude) }.distinct()
        if (points.size < 2) return
        stopFollowingLocation()
        val bounds = LatLngBounds.Builder().includes(points).build()
        val padding = (32 * activity.resources.displayMetrics.density).roundToInt()
        map?.animateCamera(CameraUpdateFactory.newLatLngBounds(bounds, padding))
    }

    private fun showCourse(course: TecLineCourse, stop: TecTripStop?) {
        closeTrip()
        selectedCourse = course
        val focus = stop?.point?.let { TecStop(stop.id, stop.name, it) }
        selectedStop = focus
        courseGpsFitted = focus != null
        stopFollowingLocation()
        tripLoading = true
        renderTrip()
        updateLive()
        updateTripPolling()
        loadTrip(course.key, fit = true, focus = focus)
    }

    /** Shows a journey computed elsewhere (a departure reminder) on the map, ready to be followed. */
    fun openJourney(journey: TecJourney) {
        favoritesDialog?.dismiss()
        nearbyDialog?.dismiss()
        if (isJourneyFollowActive) return
        if (mapJourney != null) closeJourneyMap(returnToOptions = false)
        search?.dismiss()
        activity.window.decorView.post { showJourneyMap(journey) }
    }

    fun openSavedJourney(journey: FavoriteJourney) {
        favoritesDialog?.dismiss()
        nearbyDialog?.dismiss()
        if (mapJourney != null && !isJourneyFollowActive) closeJourneyMap(returnToOptions = false)
        if (isJourneyFollowActive) return
        search?.dismiss()
        // Dismiss listeners run on the next loop: open the search once they have cleared the previous one.
        activity.window.decorView.post {
            if (search == null) showSearch(journey = true, position = null, pin = null, savedJourney = journey)
        }
    }

    fun showFavorites() {
        if (favoritesDialog != null || mapJourney != null) return
        val panel = TecFavoritesDialog(activity,
            onLine = { line ->
                favoritesDialog?.dismiss()
                closeTrip()
                setLineFilter(TecSearchLine(line.routeId, line.label, line.mode, line.directions))
                showLineCourses(line.label, line.routeId, line.mode)
            },
            onJourney = { journey ->
                favoritesDialog?.dismiss()
                showSearch(journey = true, position = null, pin = null, savedJourney = journey)
            },
            onStop = { showNearby(saved = it) },
            removeLine = { favorites.removeLine(it.routeId); renderFavorites() },
            removeJourney = {
                favorites.removeJourney(it)
                forgetJourneyAlert(activity, it)
                renderFavorites()
            },
            removeStop = { favorites.removeStop(it); renderFavorites() },
            editAlert = { showJourneyAlertDialog(activity, it, requestNotificationPermission, ::renderFavorites) },
            closed = {
                favoritesDialog = null
                updateLive()
                updateTripPolling()
            },
        )
        favoritesDialog = panel
        renderFavorites()
        panel.show()
        updateLive()
        updateTripPolling()
    }

    private fun renderFavorites() {
        val alerts = JourneyAlerts(activity).all.associate { it.key to activity.journeyAlertLabel(it) }
        favoritesDialog?.render(favorites.lines, favorites.journeys, favorites.stops, alerts)
    }

    fun showNearby(initial: NearbyStop? = null, saved: TecStop? = null, restored: Bundle? = null) {
        if (nearbyDialog != null || mapJourney != null) return
        val center = restored?.let { TecPoint(it.getDouble("lat"), it.getDouble("lon")) }
            ?: saved?.point ?: map?.cameraPosition?.target?.tecPoint() ?: NAMUR
        val panel = NearbyStopsDialog(activity, initial, saved, center, restored, repository.schedule.preparation,
            loadStops = { readSchedule { schedule, _ -> schedule.nearbyStops(center) } },
            loadBoard = { area ->
                readSchedule { schedule, check -> schedule.stopBoard(area.platforms, Instant.now(), check) }
            },
            isFavorite = favorites::hasStop,
            toggleFavorite = { area -> favorites.toggleStop(area).also { renderFavorites() } },
            plan = { stop, asOrigin ->
                nearbyDialog?.dismiss()
                favoritesDialog?.dismiss()
                val place = JourneyPlace(stop.name, stop.point, stop)
                showSearch(true, currentPosition(), pin = null,
                    prefilledFrom = place.takeIf { asOrigin }, prefilledTo = place.takeUnless { asOrigin })
            },
            openDeparture = { entry ->
                nearbyDialog?.dismiss()
                favoritesDialog?.dismiss()
                lineCourses?.dismiss()
                closeTrip()
                setLineFilter(TecSearchLine(entry.routeId, entry.line, entry.mode, listOf(entry.direction)))
                lineCourseDay = entry.key.day
                lineCourseDirection = null
                showLineCourses(entry.line, entry.routeId, entry.mode, entry.key)
            },
            closed = { nearbyDialog = null; updateLive(); updateTripPolling() },
        )
        nearbyDialog = panel
        panel.show()
        updateLive()
        updateTripPolling()
    }

    fun saveBrowsingState(out: Bundle) {
        out.putBoolean("favorites_open", favoritesDialog?.isShowing == true)
        nearbyDialog?.takeIf { it.isShowing }?.let { out.putBundle("nearby_panel", it.browsingState()) }
        search?.takeIf { it.isShowing }?.let { out.putBundle("search_panel", it.browsingState()) }
        if (screen.isLineTimetableActive) {
            out.putString("timetable_layout", screen.lineTimetableLayout.name)
            lineCourseDay?.let { out.putLong("timetable_day", it.toEpochDay()) }
            lineCourses?.displayedDeparture?.let {
                out.putString("timetable_trip", it.id)
                out.putLong("timetable_day", it.day.toEpochDay())
            }
        }
    }

    fun restoreBrowsingState(state: Bundle) {
        val layout = state.getString("timetable_layout")
        val line = lineFilter
        val routeId = routeFilter
        if (layout != null && line != null && routeId != null) {
            if (state.containsKey("timetable_day")) lineCourseDay = LocalDate.ofEpochDay(state.getLong("timetable_day"))
            val departure = lineCourseDay?.let { day -> state.getString("timetable_trip")?.let { TecTripKey(it, day) } }
            showLineCourses(line, routeId, departureKey = departure)
            ExplorerScreen.LineTimetableLayout.entries.firstOrNull { it.name == layout }?.let(screen::setLineTimetableLayout)
        }
        if (state.getBoolean("favorites_open")) showFavorites()
        state.getBundle("nearby_panel")?.let { showNearby(saved = it.readPlace("stop")?.stop, restored = it) }
        state.getBundle("search_panel")?.let { showSearch(it.getBoolean("journey"), currentPosition(), it.readPlace("pin"), restored = it) }
    }

    private suspend fun <T : Any> readSchedule(query: (TecSchedule, () -> Unit) -> T?): T? {
        suspend fun read() = withContext(Dispatchers.IO) {
            val job = currentCoroutineContext()
            query(repository.schedule) { job.ensureActive() }
        }
        return read() ?: run { prepareSchedule().join(); read() }
    }

    private fun updateNearbyViewport() {
        if (!foreground || cameraMoving) return
        val camera = map?.cameraPosition
        val center = camera?.target?.tecPoint()?.takeIf { camera.zoom >= 12.5 && it.nearServiceArea && info != null }
        nearbyJob?.cancel()
        if (center == null) {
            nearbyCenter = null
            nearbyAreas = emptyList()
            renderStops()
            return
        }
        if (center == nearbyCenter) {
            renderStops()
            return
        }
        nearbyJob = scope.launch {
            val areas = withContext(Dispatchers.IO) { repository.schedule.nearbyStops(center) }
            nearbyCenter = center.takeIf { areas != null }
            nearbyAreas = areas.orEmpty()
            renderStops()
        }
    }

    private fun courseVehicle(now: Instant): TecVehicle? {
        val course = selectedCourse ?: return null
        val snapshot = repository.live.snapshot?.takeIf { it.isFresh(now) } ?: return null
        return snapshot.vehicles.asSequence()
            .filter { it.trip == course.key && !it.estimatedFromSchedule && tecFresh(it.observed, now) }
            .maxByOrNull { it.observed }
    }

    private fun TecLineCourse.canUseLive(now: Instant): Boolean =
        departure <= now.plusSeconds(90 * 60) && arrival >= now.minusSeconds(30 * 60)

    private fun needsCourseLive(course: TecLineCourse): Boolean {
        val now = Instant.now()
        return course.canUseLive(now) || courseVehicle(now) != null
    }

    private fun focusMetroArea() {
        val ready = map ?: return
        val camera = ready.cameraPosition
        val center = camera.target?.tecPoint()
        if (center != null && center.distanceKm(CHARLEROI) <= 15 && camera.zoom >= 8) return
        stopFollowingLocation()
        ready.animateCamera(CameraUpdateFactory.newLatLngZoom(LatLng(CHARLEROI.latitude, CHARLEROI.longitude), 11.0))
    }

    private fun prepareSchedule(): Job {
        scheduleJob?.takeIf(Job::isActive)?.let { return it }
        return scope.launch {
            updateScheduleInfo(withContext(Dispatchers.IO) { repository.schedule.info() })
            updateScheduleInfo(withContext(Dispatchers.IO) { repository.refreshSchedule() })
            promptStaleSchedule()
            promptInitialDownload()
        }.also { scheduleJob = it }
    }

    private var initialDownloadAsked = false

    /**
     * No timetable yet and no Wi-Fi: mobile data is only used after the user agrees here (or in the settings).
     * Asked once per launch.
     */
    private fun promptInitialDownload() {
        if (info != null || initialDownloadAsked || !foreground || activity.isFinishing) return
        if (repository.schedule.preparation.value != SchedulePreparation.WAITING_FOR_WIFI || !repository.isOnline()) return
        initialDownloadAsked = true
        stalePrompt = AlertDialog.Builder(activity)
            .setTitle(R.string.tec_schedule_initial_title)
            .setMessage(R.string.tec_schedule_initial_message)
            .setPositiveButton(R.string.tec_schedule_initial_mobile) { _, _ -> forceScheduleUpdate() }
            .setNegativeButton(R.string.tec_schedule_initial_wait, null)
            .show()
    }

    /** Asks to update when the installed timetable is a week or more behind the published one. */
    private suspend fun promptStaleSchedule() {
        val current = info ?: return
        if (!foreground || activity.isFinishing || stalePrompt?.isShowing == true) return
        if (!withContext(Dispatchers.IO) { repository.schedule.shouldPromptStale(current) }) return
        repository.schedule.staleAsked()
        val message = buildString {
            append(activity.getString(R.string.tec_schedule_stale_message, DATE.format(current.published)))
            if (repository.onMeteredNetwork()) append("\n\n").append(activity.getString(R.string.tec_schedule_stale_mobile))
        }
        stalePrompt = AlertDialog.Builder(activity)
            .setTitle(R.string.tec_schedule_stale_title)
            .setMessage(message)
            .setPositiveButton(R.string.tec_schedule_stale_update) { _, _ -> forceScheduleUpdate() }
            .setNegativeButton(R.string.tec_schedule_stale_later, null)
            .show()
    }

    private fun forceScheduleUpdate() {
        if (!repository.isOnline()) {
            Toast.makeText(activity, R.string.tec_schedule_stale_offline, Toast.LENGTH_LONG).show()
            return
        }
        Toast.makeText(activity, R.string.tec_schedule_updating, Toast.LENGTH_SHORT).show()
        val previous = scheduleJob
        scheduleJob = scope.launch {
            previous?.join()
            val before = info?.published
            val next = withContext(Dispatchers.IO) { repository.refreshSchedule(force = true) }
            updateScheduleInfo(next)
            val latest = repository.schedule.latestPublished()
            val upToDate = next != null && ((before != null && next.published > before) || latest == next.published)
            val text = if (upToDate) activity.getString(R.string.tec_schedule_updated, DATE.format(next!!.published))
                else activity.getString(R.string.tec_schedule_update_failed)
            Toast.makeText(activity, text, Toast.LENGTH_LONG).show()
        }
    }

    private fun renderScheduleProgress(state: SchedulePreparation, fraction: Float?) {
        val percent = fraction?.let { (it * 100).toInt() }
        val text = when (state) {
            SchedulePreparation.DOWNLOADING -> percent?.let { activity.getString(R.string.tec_schedule_progress_download, it) }
                ?: activity.getString(R.string.tec_schedule_progress_download_unknown)
            SchedulePreparation.IMPORTING -> activity.getString(R.string.tec_schedule_progress_install, percent ?: 0)
            SchedulePreparation.IDLE, SchedulePreparation.WAITING_FOR_WIFI -> null
        }
        screen.showScheduleProgress(text, if (state == SchedulePreparation.IMPORTING) fraction ?: 0f else fraction)
    }

    private fun updateScheduleInfo(next: TecScheduleInfo?) {
        if (info == next) return
        val replaced = info != null || next != null
        info = next
        nearbyCenter = null
        updateNearbyViewport()
        estimatedUntil = Instant.EPOCH
        estimateJob?.cancel()
        estimateJob = null
        loadLineMap()
        updateLive()
        if (replaced) refreshScheduleViews()
    }

    /** Reloads what is on screen from the new timetables without closing it or losing the user's place. */
    private fun refreshScheduleViews() {
        nearbyDialog?.scheduleUpdated()
        lineCourses?.reload()
        val trip = selectedCourse?.key ?: selected?.trip
        if (trip != null && tripLoad?.isActive != true) loadTrip(trip)
    }

    private fun loadLineMap() {
        stopJob?.cancel()
        lineMap = null
        renderTrace()
        val routeId = routeFilter ?: return
        if (info == null) return
        stopJob = scope.launch {
            lineMap = withContext(Dispatchers.IO) {
                val context = currentCoroutineContext()
                repository.schedule.lineMap(routeId) { context.ensureActive() }
            }
            renderTrace()
        }
    }

    private fun updateEstimates() {
        if (!foreground || !enabled || search != null || lineCourses != null || browsingStopsOrFavorites ||
            mapJourney != null || selectedCourse != null ||
            info == null || !canShowLive()
        ) {
            estimateJob?.cancel()
            estimateJob = null
            return
        }
        if (cameraMoving) return
        val center = map?.cameraPosition?.target?.tecPoint() ?: return
        if (estimateCenter?.let { it.distanceKm(center) <= TEC_LIVE_RADIUS_KM / 2 } != true) {
            estimateJob?.cancel()
            estimateJob = null
            estimateCenter = center
            estimatedUntil = Instant.EPOCH
        }
        if (estimateJob?.isActive == true) return
        val area = requireNotNull(estimateCenter)
        estimateJob = scope.launch {
            while (isActive) {
                val now = Instant.now()
                if (now >= estimatedUntil || now < estimatedUntil.minusSeconds(300)) {
                    val until = now.plusSeconds(300)
                    scheduledVehicles = withContext(Dispatchers.IO) {
                        val context = currentCoroutineContext()
                        repository.schedule.scheduledVehicles(area, now, until) { context.ensureActive() }
                    }
                    estimatedUntil = until
                }
                renderLive()
                delay(5_000)
            }
        }
    }

    private fun updateLive() {
        val needsPositions = selectedCourse?.let(::needsCourseLive)
            ?: (selected != null || canRequestPositions())
        if (!browsingStopsOrFavorites && (foreground || isJourneyFollowActive) && (mapJourney?.services?.any { it.trip.key != null } == true ||
                (mapJourney == null && search == null && enabled && needsPositions))) {
            if (liveJob?.isActive != true) {
                liveJob = scope.launch {
                    while (isActive) {
                        val resumed = refreshOnResume
                        refreshOnResume = false
                        val now = Instant.now().epochSecond
                        val journey = mapJourney
                        val needsJourneyPositions = journey == null || journey.services.any {
                                it.trip.key != null && it.departure <= now + 90 * 60 && it.arrival >= now - 90
                            }
                        if (needsJourneyPositions && selectedCourse?.let(::needsCourseLive) != false) {
                            repository.pollVehicles(resumed)
                        }
                        renderLive()
                        renderTrip()
                        if (journey?.services?.isNotEmpty() == true && journeyFollowIndex == null) {
                            repository.pollAlerts()
                            if (mapJourney === journey && journeyFollowIndex == null) {
                                showJourneyPanel(journey, loading = journeyMapJob?.isActive == true)
                            }
                        }
                        delay(5_000)
                    }
                }
            }
        } else {
            liveJob?.cancel()
            liveJob = null
        }
        updateEstimates()
        renderLive()
    }

    private fun canShowLive(): Boolean = !screen.isTripExpanded && source != null && canRequestPositions()

    private fun canRequestPositions(): Boolean {
        val camera = map?.cameraPosition ?: return false
        return camera.zoom >= 8 && camera.target?.tecPoint()?.nearServiceArea == true
    }

    private fun renderLive() {
        viewportJob?.cancel()
        if (!foreground || browsingStopsOrFavorites) return
        val journey = mapJourney
        if (journey != null) {
            screen.showTecLive(false)
            renderVehicles(journey.liveVehicles(repository.live.snapshot, Instant.now()))
            return
        }
        if (screen.isTripExpanded) return
        val showLive = enabled
        screen.showTecLive(showLive)
        if (!showLive) {
            liveMapStatus = if (enabled) emptyList() else listOf(activity.getString(R.string.tec_live_disabled))
            renderVehicles(emptyList())
            return
        }
        val course = selectedCourse
        if (course != null) {
            val vehicle = courseVehicle(Instant.now())
            screen.showTecGpsStatus(activity.getString(
                if (vehicle == null) R.string.tec_gps_course_missing else R.string.line_course_position_live,
            ))
            renderVehicles(listOfNotNull(vehicle))
            if (vehicle != null && tripSchedule != null && !courseGpsFitted) {
                courseGpsFitted = true
                screen.root.post {
                    if (selectedCourse == course && !screen.isTripExpanded) fitTrip()
                }
            }
            return
        }
        val ready = map
        val center = ready?.cameraPosition?.target?.tecPoint()
        if (ready == null || center == null || !canShowLive()) {
            val hint = if (source == null) R.string.tec_loading_live else R.string.tec_live_zone
            liveMapStatus = listOf(activity.getString(hint))
            screen.showTecGpsStatus(liveMapStatus.first())
            renderVehicles(emptyList())
            return
        }
        if (cameraMoving || search != null) return
        val now = Instant.now()
        val live = repository.live
        val snapshot = live.snapshot
        val fresh = snapshot?.isFresh(now) == true
        val bounds = ready.projection.visibleRegion.latLngBounds
        val routes = info?.routes.orEmpty()
        val filter = routeFilter
        val scheduled = scheduledVehicles.takeIf { now < estimatedUntil }.orEmpty()
        val updates = repository.tripUpdates.snapshot?.takeIf { tecFresh(it.published, now) }?.trips.orEmpty()
        viewportJob = scope.launch {
            val (vehicles, estimates) = withContext(Dispatchers.Default) {
                val context = currentCoroutineContext()
                fun visible(point: TecPoint) =
                    bounds.contains(LatLng(point.latitude, point.longitude)) &&
                        center.distanceKm(point) <= TEC_LIVE_RADIUS_KM
                val oldest = now.minusSeconds(90)
                val newest = now.plusSeconds(30)
                val recent = if (fresh) snapshot?.vehicles.orEmpty().filter {
                    context.ensureActive()
                    it.observed >= oldest && it.observed <= newest
                } else emptyList()
                val vehicles = recent.filter { vehicle ->
                    context.ensureActive()
                    (filter == null || vehicle.routeId == filter) &&
                        routes[vehicle.routeId]?.isSupported != false && visible(vehicle.point)
                }
                val estimates = if (scheduled.isEmpty()) emptyList() else {
                    scheduled.withoutLivePositions(recent, routes).mapNotNull { vehicle ->
                        context.ensureActive()
                        if ((filter != null && vehicle.routeId != filter) ||
                            updates[vehicle.key]?.let { it.cancelled && tecFresh(it.observed, now) } == true
                        ) return@mapNotNull null
                        val point = vehicle.positionAt(now.epochSecond) ?: return@mapNotNull null
                        if (!visible(point)) return@mapNotNull null
                        TecVehicle("scheduled:${vehicle.key.day}:${vehicle.key.id}", vehicle.routeId, point, now, vehicle.key,
                            null, estimatedFromSchedule = true)
                    }
                }
                vehicles to estimates
            }
            renderViewport(vehicles, estimates, live.status, fresh, snapshot != null)
        }
    }

    private fun renderViewport(
        vehicles: List<TecVehicle>, estimates: List<TecVehicle>, liveStatus: LiveStatus, fresh: Boolean, hasSnapshot: Boolean,
    ) {
        val status = when {
            vehicles.isNotEmpty() -> activity.resources.getQuantityString(
                R.plurals.tec_live_count, vehicles.size, vehicles.size
            )
            liveStatus == LiveStatus.LIMITED -> activity.getString(R.string.tec_live_limited)
            liveStatus == LiveStatus.UNAVAILABLE -> activity.getString(R.string.tec_live_unavailable)
            fresh && estimates.isEmpty() -> lineFilter?.let { activity.getString(R.string.tec_line_no_bus, it) }
                ?: activity.getString(R.string.tec_live_empty)
            fresh -> activity.getString(R.string.tec_gps_estimates_only)
            hasSnapshot -> activity.getString(R.string.tec_live_stale)
            else -> activity.getString(R.string.tec_loading_live)
        }
        val estimateStatus = if (estimates.isEmpty()) "" else activity.resources.getQuantityString(
            R.plurals.tec_estimated_count, estimates.size, estimates.size,
        )
        liveMapStatus = listOf(status, estimateStatus).filter(String::isNotEmpty)
        screen.showTecGpsStatus(status)
        renderVehicles(estimates + vehicles)
    }

    private fun renderVehicles(vehicles: List<TecVehicle>) {
        val ready = source ?: return
        val routes = info?.routes.orEmpty()
        if (displayedVehicles != vehicles) {
            displayedVehicles = vehicles
            displayed = vehicles.associateBy(TecVehicle::id)
        }
        val symbols = vehicles.map { vehicle ->
            val route = routes[vehicle.routeId]
                ?: selectedCourse?.takeIf { it.key == vehicle.trip }?.let { TecRoute(it.line, it.mode) }
            val icon = when {
                route?.mode == TecMode.METRO -> if (vehicle.estimatedFromSchedule) ESTIMATED_METRO_IMAGE else METRO_IMAGE
                vehicle.estimatedFromSchedule -> ESTIMATED_BUS_IMAGE
                else -> BUS_IMAGE
            }
            VehicleSymbol(vehicle.id, vehicle.point, route?.label?.takeIf { it.length <= 8 }.orEmpty(), icon)
        }
        if (symbols == vehicleSymbols) return
        vehicleSymbols = symbols
        ready.setGeoJson(FeatureCollection.fromFeatures(symbols.map { symbol ->
            Feature.fromGeometry(Point.fromLngLat(symbol.point.longitude, symbol.point.latitude)).apply {
                addStringProperty("id", symbol.id)
                addStringProperty("line", symbol.line)
                addStringProperty("icon", symbol.icon)
            }
        }))
    }

    private data class VehicleSymbol(val id: String, val point: TecPoint, val line: String, val icon: String)

    private fun showVehicle(vehicle: TecVehicle) {
        if (selectedCourse?.key?.let { it == vehicle.trip } == true) return
        if (selected?.id == vehicle.id && selected?.trip == vehicle.trip) return
        closeTrip()
        selected = vehicle
        tripLoading = vehicle.trip != null
        renderTrip()
        updateLive()
        updateTripPolling()
        vehicle.trip?.let { loadTrip(it) }
    }

    private fun loadTrip(key: TecTripKey, fit: Boolean = false, focus: TecStop? = null) {
        tripLoad = scope.launch {
            var schedule = withContext(Dispatchers.IO) { repository.schedule.trip(key) }
            if (schedule == null && (info == null || scheduleJob?.isActive == true)) {
                prepareSchedule().join()
                schedule = withContext(Dispatchers.IO) { repository.schedule.trip(key) }
            }
            tripSchedule = schedule
            tripLoading = false
            renderTrip()
            renderTrace()
            if (fit && schedule != null) {
                courseGpsFitted = focus != null || courseVehicle(Instant.now()) != null
                updateLive()
                screen.root.post {
                    if (selectedCourse?.key == key && !screen.isTripExpanded) {
                        if (focus != null) focusStop(focus) else fitTrip()
                    }
                }
            }
        }
    }

    private fun showStop(stop: TecStop) {
        if (tripSchedule?.stops?.any { it.id == stop.id } == true) {
            selectTripStop(stop)
            return
        }
        val line = lineFilter ?: return
        val routeId = routeFilter ?: return
        if (selected == null && selectedStop?.id == stop.id) return
        closeTrip()
        selectedStop = stop
        renderStops()
        val direction = activity.getString(R.string.tec_stop_line, line)
        val model = TripPanelModel(stop.name, direction, activity.getString(R.string.tec_stop_passages_loading),
            "", hasTrace = false, stopPassages = true)
        screen.showTecTrip(model)
        tripLoad = scope.launch {
            val now = Instant.now()
            val passages = withContext(Dispatchers.IO) {
                val context = currentCoroutineContext()
                repository.schedule.stopPassages(routeId, stop.id, now) { context.ensureActive() }
            }
            val today = now.atZone(tecZone).toLocalDate()
            val rows = passages.map { passage ->
                val format = if (passage.time.atZone(tecZone).toLocalDate() == today) HOUR else PASSAGE_DATE
                TripPanelRow(passage.direction, format.format(passage.time), "", highlighted = true, mapStop = stop)
            }
            val status = if (rows.isEmpty()) R.string.tec_stop_no_passages else R.string.tec_stop_passages
            val loaded = model.copy(status = activity.getString(status), rows = rows,
                source = info?.published?.let(::attribution).orEmpty())
            screen.showTecTrip(loaded)
            while (isActive) {
                if (foreground) {
                    repository.pollAlerts()
                    screen.showTecTrip(loaded.copy(alerts = alertText(repository.serviceAlerts?.messages(
                        routeId, setOf(stop.id), mode = info?.routes?.get(routeId)?.mode).orEmpty())))
                }
                delay(30_000)
            }
        }
    }

    private fun selectTripStop(stop: TecStop) {
        selectedStop = stop
        renderStops()
        renderTrip()
    }

    private fun updateTripPolling() {
        if (foreground && search == null && !screen.isLineTimetableActive && !browsingStopsOrFavorites &&
            (selected != null || selectedCourse != null)
        ) {
            if (tripJob?.isActive != true) tripJob = scope.launch {
                while (isActive) {
                    if (selectedCourse?.let(::needsCourseLive)
                            ?: (selected?.trip != null && selected?.estimatedFromSchedule == false)) repository.pollTrips()
                    repository.pollAlerts()
                    renderTrip()
                    delay(5_000)
                }
            }
        } else {
            tripJob?.cancel()
            tripJob = null
        }
    }

    private fun renderTrip() {
        val vehicle = selected
        val course = selectedCourse
        if (vehicle == null && course == null) return
        val key = course?.key ?: vehicle?.trip
        val schedule = tripSchedule
        val route = vehicle?.routeId?.let { info?.routes?.get(it) }
        val line = schedule?.line ?: course?.line ?: route?.label
        val now = Instant.now()
        val titleResource = if (tripMode() == TecMode.METRO) R.string.tec_metro_title else R.string.tec_bus_title
        val title = if (line.isNullOrBlank()) activity.getString(R.string.tec_vehicle_title)
            else activity.getString(titleResource, line)
        if (schedule == null) {
            val status = when {
                key != null && info == null -> preparationMessage() ?: R.string.tec_schedule_local_unavailable
                tripLoading -> R.string.tec_trip_loading
                else -> R.string.tec_trip_missing
            }
            screen.showTecTrip(TripPanelModel(title, "", activity.getString(status), "", false,
                returnsToCourses = course != null, line = line))
            return
        }
        val live = repository.tripUpdates
        val snapshot = live.snapshot?.takeIf { tecFresh(it.published, now) }
        val update = snapshot?.trips?.get(key)?.takeIf { tecFresh(it.observed, now) }
        val latest = if (course != null) courseVehicle(now) else vehicle?.let { original ->
            val positions = repository.live.snapshot?.takeIf { it.isFresh(now) }
            if (original.estimatedFromSchedule) original.trip?.let { positions?.freshVehicleForTrip(it, now) } ?: original
            else positions?.vehicles?.firstOrNull { it.id == original.id && it.trip == original.trip } ?: original
        }
        val sequence = latest?.takeIf { tecFresh(it.observed, now) }?.stopSequence
        val official = tripTimes(schedule.stops, update)
        val times = if (update?.cancelled == true || latest == null || latest.estimatedFromSchedule) official
            else official.withGpsEstimates(schedule.shape, latest, now)
        val day = course?.departure?.atZone(tecZone)?.toLocalDate()
        fun hour(time: Instant) = if (day == null) HOUR.format(time) else lineCourseTime(activity, time, day)
        val rows = times.map { time ->
            val planned = time.stop.plannedArrival?.let(::hour) ?: activity.getString(R.string.tec_trip_missing_time)
            val direct = when {
                time.skipped -> activity.getString(R.string.tec_trip_skipped)
                time.predicted == null -> activity.getString(R.string.tec_trip_missing_time)
                else -> hour(time.predicted)
            }
            val delay = time.difference.takeUnless { time.estimatedFromGps }
            val detail = if (time.estimatedFromGps) activity.getString(R.string.tec_trip_gps_eta)
                else delay?.let(::formatDifference)
            TripPanelRow(
                time.stop.name, planned, direct, current = time.stop.sequence == sequence,
                liveDetail = detail, delaySeconds = delay, highlighted = time.stop.id == selectedStop?.id,
                mapStop = time.stop.point?.let { TecStop(time.stop.id, time.stop.name, it) },
            )
        }
        val status = when {
            update?.cancelled == true -> activity.getString(R.string.tec_trip_cancelled)
            latest?.estimatedFromSchedule == true -> activity.getString(R.string.tec_trip_estimated_position)
            update != null && official.any { it.predicted != null || it.skipped } ->
                activity.getString(R.string.tec_trip_realtime_at, HOUR.format(update.observed))
            times.any { it.estimatedFromGps } -> activity.getString(R.string.tec_trip_gps_only)
            course != null -> activity.getString(R.string.line_course_scheduled)
            live.status == LiveStatus.LIMITED -> activity.getString(R.string.tec_live_limited)
            live.status == LiveStatus.LOADING -> activity.getString(R.string.tec_trip_live_wait)
            else -> activity.getString(R.string.tec_trip_no_live)
        }
        val hasTrace = schedule.mapTrace.size >= 2 && schedule.mapTrace.any { it != schedule.mapTrace.first() }
        val summary = buildList {
            add(status)
            if (course != null && latest != null && update?.cancelled != true) {
                add(activity.getString(R.string.line_course_position_live))
            }
            if (!schedule.hasOfficialTrace) {
                add(activity.getString(if (hasTrace) R.string.tec_trip_approximate_trace else R.string.tec_trip_no_shape))
            }
        }.joinToString(" · ")
        val direction = if (day == null) schedule.destination
            else activity.getString(R.string.line_course_trip_direction, DATE.format(day), schedule.destination)
        screen.showTecTrip(TripPanelModel(title, direction, summary,
            attribution(schedule.published), hasTrace || (course != null && latest != null), rows,
            returnsToCourses = course != null, alerts = alertText(repository.serviceAlerts?.messages(
                course?.routeId ?: vehicle?.routeId, schedule.stops.map { it.id }.toSet(), key,
                from = course?.departure?.let { maxOf(now, it) } ?: now,
                to = course?.arrival?.let { maxOf(now, it) } ?: now, mode = schedule.mode).orEmpty()),
            line = line))
    }

    private fun renderTrace() {
        val ready = traceSource ?: return
        val schedule = tripSchedule
        val shape = schedule?.mapTrace.orEmpty()
        val traces = when {
            !enabled || mapJourney != null -> emptyList()
            schedule != null && shape.size >= 2 ->
                listOf(TecLineTrace(shape, tripMode() ?: TecMode.BUS, approximate = !schedule.hasOfficialTrace))
            schedule != null || selectedCourse != null -> emptyList()
            else -> timetableTripShown()?.takeIf { it.mapTrace.size >= 2 }?.let { trip ->
                listOf(TecLineTrace(trip.mapTrace, trip.mode.takeUnless { it == TecMode.OTHER } ?: TecMode.BUS,
                    approximate = !trip.hasOfficialTrace))
            } ?: lineMap?.traces.orEmpty()
        }
        if (traces != renderedTraces) {
            renderedTraces = traces
            val features = traces.map { trace ->
                Feature.fromGeometry(LineString.fromLngLats(trace.points.map { Point.fromLngLat(it.longitude, it.latitude) }))
                    .apply {
                        addBooleanProperty("metro", trace.mode == TecMode.METRO)
                        addBooleanProperty("approximate", trace.approximate)
                    }
            }
            ready.setGeoJson(FeatureCollection.fromFeatures(features))
        }
        renderStops()
    }

    private fun preparationMessage(): Int? = when (repository.schedule.preparation.value) {
        SchedulePreparation.WAITING_FOR_WIFI -> R.string.tec_schedule_waiting_wifi
        SchedulePreparation.DOWNLOADING -> R.string.tec_schedule_downloading
        SchedulePreparation.IMPORTING -> R.string.tec_schedule_importing
        SchedulePreparation.IDLE -> R.string.tec_schedule_loading.takeIf { scheduleJob?.isActive == true }
    }

    private fun renderStops() {
        val ready = stopSource ?: return
        val tripStops = tripSchedule?.stops.orEmpty().mapNotNull { stop ->
            stop.point?.let { TecStop(stop.id, stop.name, it) }
        }
        val stops = when {
            mapJourney == null && routeFilter == null && selected == null && selectedCourse == null -> spacedNearbyStops()
            !enabled || mapJourney != null -> emptyList()
            tripSchedule != null || selectedCourse != null -> tripStops.distinctBy(TecStop::id)
            else -> timetableTripShown()?.stops?.mapNotNull { stop -> stop.point?.let { TecStop(stop.id, stop.name, it) } }
                ?.distinctBy(TecStop::id)?.takeIf { it.isNotEmpty() }
                ?: lineMap?.stops.orEmpty()
        }
        val metroStops = if (tripSchedule == null) lineMap?.metroStopIds.orEmpty()
            else if (tripMode() == TecMode.METRO) tripStops.map(TecStop::id).toSet() else emptySet()
        val selectedId = selectedStop?.id
        if (stops == renderedStops && metroStops == renderedMetroStops && selectedId == renderedSelectedStop) return
        renderedStops = stops
        renderedMetroStops = metroStops
        renderedSelectedStop = selectedId
        displayedStops = stops.associateBy(TecStop::id)
        ready.setGeoJson(FeatureCollection.fromFeatures(stops.map { stop ->
            Feature.fromGeometry(Point.fromLngLat(stop.point.longitude, stop.point.latitude)).apply {
                addStringProperty("id", stop.id)
                addStringProperty("name", stop.name)
                addBooleanProperty("selected", stop.id == selectedId)
                addBooleanProperty("metro", stop.id in metroStops)
            }
        }))
    }

    private fun spacedNearbyStops(): List<TecStop> {
        val projection = map?.projection ?: return emptyList()
        val spacing = 16f * activity.resources.displayMetrics.density
        val placed = mutableListOf<PointF>()
        return nearbyAreas.map { it.main }.filter { stop ->
            val point = projection.toScreenLocation(LatLng(stop.point.latitude, stop.point.longitude))
            val overlaps = placed.any {
                val dx = it.x - point.x
                val dy = it.y - point.y
                dx * dx + dy * dy < spacing * spacing
            }
            if (!overlaps) placed += point
            !overlaps
        }
    }

    private fun tripMode() = tripSchedule?.mode?.takeUnless { it == TecMode.OTHER }
        ?: selectedCourse?.mode
        ?: selected?.routeId?.let { info?.routes?.get(it)?.mode }

    private fun formatDifference(seconds: Long): String {
        if (seconds == 0L) return activity.getString(R.string.tec_trip_on_time)
        val magnitude = abs(seconds)
        val duration = if (magnitude >= 60) activity.getString(R.string.tec_trip_minutes, magnitude / 60)
            else activity.getString(R.string.tec_trip_seconds, magnitude)
        return activity.getString(if (seconds < 0) R.string.tec_trip_early else R.string.tec_trip_late, duration)
    }

    private fun attribution(published: LocalDate): String =
        activity.getString(R.string.tec_source, DATE.format(published))

    private fun message(title: Int, text: String) = dialog(title).setMessage(text).show()

    private fun dialog(title: Int) = AlertDialog.Builder(activity).setTitle(title)
        .setNegativeButton(R.string.tec_close, null)
        .setNeutralButton(R.string.tec_source_link) { _, _ -> openSource() }

    private fun LatLng.tecPoint() = TecPoint(latitude, longitude)

    companion object {
        val NAMUR = TecPoint(50.4669, 4.8675)
        private const val SOURCE_ID = "tec-live-vehicles"
        private const val LAYER_ID = "tec-live-vehicles"
        private const val LABEL_LAYER_ID = "tec-live-lines"
        private const val TRACE_SOURCE = "tec-selected-shape"
        private const val STOP_SOURCE = "tec-selected-stops"
        private const val STOP_LAYER_ID = "tec-stop-points"
        private const val STOP_LABEL_LAYER_ID = "tec-stop-names"
        private const val BUS_IMAGE = "letec-bus-pin"
        private const val METRO_IMAGE = "letec-metro-pin"
        private const val ESTIMATED_BUS_IMAGE = "letec-estimated-bus-pin"
        private const val ESTIMATED_METRO_IMAGE = "letec-estimated-metro-pin"
        private val CHARLEROI = TecPoint(50.41, 4.44)
        private val DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy", Locale.FRANCE)
        private val LIVE_DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm", Locale.FRANCE).withZone(tecZone)
        private val HOUR = DateTimeFormatter.ofPattern("HH:mm", Locale.FRANCE).withZone(tecZone)
        private val PASSAGE_DATE = DateTimeFormatter.ofPattern("dd/MM HH:mm", Locale.FRANCE).withZone(tecZone)
    }
}
