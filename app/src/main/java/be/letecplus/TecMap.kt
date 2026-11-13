package be.letecplus

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.graphics.RectF
import android.net.Uri
import androidx.core.graphics.drawable.toBitmap
import be.letecplus.tec.JourneyFollowCache
import be.letecplus.tec.JourneyFollowSnapshot
import be.letecplus.tec.JourneyLeg
import be.letecplus.tec.JourneyPlace
import be.letecplus.tec.JourneySegment
import be.letecplus.tec.SchedulePreparation
import be.letecplus.tec.TecLineCourse
import be.letecplus.tec.TecLineMap
import be.letecplus.tec.TecLineTrace
import be.letecplus.tec.TecSearchLine
import be.letecplus.tec.TEC_SOURCE_PAGE
import be.letecplus.tec.TecMode
import be.letecplus.tec.TecJourney
import be.letecplus.tec.TecPoint
import be.letecplus.tec.TecRepository
import be.letecplus.tec.TecRepository.LiveStatus
import be.letecplus.tec.TecRoute
import be.letecplus.tec.TecScheduleInfo
import be.letecplus.tec.TecScheduledVehicle
import be.letecplus.tec.TecStop
import be.letecplus.tec.TecTripKey
import be.letecplus.tec.TecTripSchedule
import be.letecplus.tec.TecVehicle
import be.letecplus.tec.directWalkingJourney
import be.letecplus.tec.destinationPoint
import be.letecplus.tec.TEC_LIVE_RADIUS_KM
import be.letecplus.tec.geometry
import be.letecplus.tec.journeyOptions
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
    private val reloadMap: () -> Unit,
    private val onJourneyMapChanged: () -> Unit,
    private val onFollowLocation: () -> Unit,
    private val stopFollowingLocation: () -> Unit,
) {
    private val repository = TecRepository.get(activity)
    private val scope = MainScope()
    private var map: MapLibreMap? = null
    private var source: GeoJsonSource? = null
    private var traceSource: GeoJsonSource? = null
    private var stopSource: GeoJsonSource? = null
    private var lineMap: TecLineMap? = null
    private var displayedStops = emptyMap<String, TecStop>()
    private var info: TecScheduleInfo? = null
    private var liveMapStatus = emptyList<String>()
    private var displayed = emptyList<TecVehicle>()
    private var displayedRoutes = emptyMap<String, TecRoute>()
    private var scheduleJob: Job? = null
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
    private var lineCourseDay: LocalDate? = null
    private var openCoursesAfterSearch = false
    private val journeyLayer = JourneyMapLayer(activity)
    private var mapJourney: TecJourney? = null
    val isJourneyMapOpen get() = mapJourney != null
    private var journeyGeometry = emptyList<JourneySegment>()
    private var journeyMapJob: Job? = null
    private var journeyFollowIndex: Int? = null
    private var journeyFix: TecPoint? = null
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
    }

    fun attach(map: MapLibreMap) {
        this.map = map
        map.addOnCameraIdleListener { updateLive() }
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
                displayed.firstOrNull { it.id == id }
            }.minByOrNull { distance(it.point) }
            val icon = vehicleAt(map.queryRenderedFeatures(center, LAYER_ID))
            val vehicle = icon ?: vehicleAt(map.queryRenderedFeatures(target, LAYER_ID, LABEL_LAYER_ID))
            val stop = map.queryRenderedFeatures(target, STOP_LAYER_ID, STOP_LABEL_LAYER_ID)
                .mapNotNull { displayedStops[it.getStringProperty("id")] }.minByOrNull { distance(it.point) }
            when {
                icon != null -> showVehicle(icon)
                stop != null && (vehicle == null || distance(stop.point) < distance(vehicle.point)) -> showStop(stop)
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
        displayed = emptyList()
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
            circleRadius(Expression.switchCase(stopSelected, Expression.literal(6f), Expression.literal(4f))),
            circleColor(Expression.switchCase(stopSelected, selectedColor, white)),
            circleStrokeColor(routeColor), circleStrokeWidth(2f),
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
        journeyLayer.render(journeyGeometry, mapJourney?.destinationPoint, journeyFollowIndex)
        if (journeyGeometry.isNotEmpty()) fitJourney()
        renderTrace()
        updateLive()
    }

    fun start() {
        foreground = true
        refreshOnResume = true
        prepareSchedule()
        updateLive()
        updateTripPolling()
        if (!restoredJourney) {
            restoredJourney = true
            scope.launch {
                val cached = withContext(Dispatchers.IO) { journeyFollowCache.load() }
                if (!foreground) restoredJourney = false
                else if (cached != null && mapJourney == null && search == null) {
                    showJourneyMap(cached.journey, cached)
                }
            }
        }
    }

    fun stop() {
        foreground = false
        liveJob?.cancel()
        liveJob = null
        estimateJob?.cancel()
        estimateJob = null
        updateTripPolling()
    }

    fun close() {
        journeyFollowWrites.close()
        openCoursesAfterSearch = false
        search?.dismiss()
        lineCourses?.dismiss()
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
        if (closed && course != null) showLineCourses(course.line, course.routeId)
        return closed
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

    fun showSearch(journey: Boolean, position: JourneyPlace?, pin: JourneyPlace?) {
        if (search != null) {
            closeJourneyMap()
            return
        }
        val dialog = TecSearchDialog(activity, journey, position, pin, repository.schedule.preparation,
            load = {
                withContext(Dispatchers.IO) { repository.schedule.searchCatalog() } ?: run {
                    prepareSchedule().join()
                    withContext(Dispatchers.IO) { repository.schedule.searchCatalog() }
                }
            },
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
                journeyOptions(transit, directWalkingJourney(from, to, effectiveDeparture))
            },
            selectLine = ::selectLine,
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
        journeyFix = null
        journeyGeometry = cached?.geometry ?: journey.geometry { emptyList() }
        onJourneyMapChanged()
        journeyLayer.render(journeyGeometry, journey.destinationPoint, journeyFollowIndex)
        renderTrace()
        showJourneyPanel(journey, loading = cached == null)
        if (screen.isMapUnavailable) reloadMap()
        updateLive()
        if (cached != null) {
            fitJourney()
            return
        }
        journeyMapJob = scope.launch {
            journeyGeometry = withContext(Dispatchers.IO) {
                val shapes = mutableMapOf<TecTripKey, List<TecPoint>>()
                journey.geometry { key -> shapes.getOrPut(key) { repository.schedule.trip(key)?.shape.orEmpty() } }
            }
            journeyMapJob = null
            journeyLayer.render(journeyGeometry, journey.destinationPoint, journeyFollowIndex)
            showJourneyPanel(journey)
            if (journeyFollowIndex == null) fitJourney() else persistJourneyFollow()
        }
    }

    fun toggleJourneyFollow() {
        val journey = mapJourney ?: return
        if (journeyFollowIndex == null) {
            setJourneyFollowIndex(journey, 0)
            onFollowLocation()
        } else {
            stopFollowingLocation()
            setJourneyFollowIndex(journey, null)
        }
    }

    fun advanceJourneyFollow() {
        val journey = mapJourney ?: return
        val index = journeyFollowIndex ?: return
        if (index < journey.legs.size) setJourneyFollowIndex(journey, index + 1)
    }

    fun onJourneyLocation(point: TecPoint, accuracyMetres: Float) {
        val journey = mapJourney ?: return
        val index = journeyFollowIndex ?: return
        val leg = journey.legs.getOrNull(index) ?: return
        journeyFix = point.takeIf { accuracyMetres in 0f..80f }
        if (leg.reachesEnd(point, accuracyMetres, Instant.now().epochSecond)) {
            setJourneyFollowIndex(journey, index + 1)
        } else showJourneyPanel(journey)
    }

    private fun setJourneyFollowIndex(journey: TecJourney, index: Int?) {
        journeyFollowIndex = index
        if (index == journey.legs.size) stopFollowingLocation()
        journeyLayer.render(journeyGeometry, journey.destinationPoint, index)
        showJourneyPanel(journey, loading = journeyMapJob?.isActive == true)
        persistJourneyFollow()
    }

    private fun persistJourneyFollow() {
        val journey = mapJourney ?: return
        val index = journeyFollowIndex?.takeIf { it in journey.legs.indices }
        journeyFollowWrites.trySend(index?.let { JourneyFollowSnapshot(journey, journeyGeometry, it) })
    }

    private fun showJourneyPanel(journey: TecJourney, loading: Boolean = false) {
        val index = journeyFollowIndex
        if (index == null) {
            val title = activity.getString(R.string.tec_journey_time_range, journeyHour(journey.departure), journeyHour(journey.arrival))
            screen.showJourneyMap(title, when {
                loading -> R.string.tec_journey_map_loading
                journey.services.isEmpty() -> R.string.tec_journey_map_legend
                else -> R.string.tec_journey_map_live_legend
            }, hasOptions = search != null)
            return
        }
        val leg = journey.legs.getOrNull(index)
        val step = if (leg == null) activity.getString(R.string.tec_follow_completed)
            else activity.getString(R.string.tec_follow_step, index + 1, journey.legs.size)
        val (title, detail) = when (leg) {
            is JourneyLeg.Walk -> activity.getString(R.string.tec_follow_walk_to, leg.to) to
                (journeyFix?.let { activity.getString(R.string.tec_follow_distance, (it.distanceKm(leg.end) * 1000).roundToInt()) }
                    ?: activity.getString(R.string.tec_journey_walk_distance, leg.metres))
            is JourneyLeg.Ride -> {
                val mode = activity.getString(if (leg.trip.mode == TecMode.METRO) R.string.tec_search_metro else R.string.tec_search_bus)
                val service = activity.getString(R.string.tec_journey_vehicle, mode, leg.trip.line)
                val board = activity.getString(R.string.tec_follow_board, leg.from, journeyHour(leg.departure))
                val exit = activity.getString(R.string.tec_follow_exit, leg.to, journeyHour(leg.arrival))
                service to "$board\n$exit"
            }
            null -> activity.getString(R.string.tec_follow_arrived) to journey.legs.last().to
        }
        screen.showJourneyGuidance(step, title, detail, journeyLegColor(index), finished = leg == null)
    }

    private fun journeyHour(seconds: Long) = HOUR.format(Instant.ofEpochSecond(seconds))

    fun closeJourneyMap(): Boolean {
        if (mapJourney == null) return false
        if (journeyFollowIndex != null) {
            toggleJourneyFollow()
            return true
        }
        journeyMapJob?.cancel()
        journeyMapJob = null
        mapJourney = null
        onJourneyMapChanged()
        renderTrace()
        journeyGeometry = emptyList()
        journeyLayer.render(journeyGeometry, null)
        screen.showJourneyMap(null)
        search?.show()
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
            if (mapJourney === journey) map?.animateCamera(CameraUpdateFactory.newLatLngBounds(bounds, padding))
        }
    }

    private fun selectLine(selection: TecSearchLine?) {
        val line = selection?.label
        val changed = routeFilter != selection?.routeId
        routeFilter = selection?.routeId
        if (changed) {
            closeTrip()
            lineCourseDay = null
        }
        lineFilter = line
        openCoursesAfterSearch = line != null
        if (line != null) enabled = true
        if (changed) loadLineMap() else renderTrace()
        screen.showTecLine(line)
        val metro = selection?.mode == TecMode.METRO
        if (metro) focusMetroArea()
        updateLive()
    }

    private fun showLineCourses(line: String, routeId: String) {
        if (lineCourses != null) return
        val initialDay = lineCourseDay ?: Instant.now().atZone(tecZone).toLocalDate()
        val dialog = LineCoursesDialog(activity, line, initialDay,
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
            dayChanged = { lineCourseDay = it },
            select = ::showCourse,
            showLine = {
                scope.launch {
                    stopJob?.join()
                    if (routeFilter == routeId && mapJourney == null) fitLine()
                }
            },
            closed = {
                lineCourses = null
                updateLive()
                updateTripPolling()
            },
        )
        lineCourses = dialog
        dialog.show()
        updateLive()
    }

    private fun fitLine() {
        val points = lineMap?.stops.orEmpty().map { LatLng(it.point.latitude, it.point.longitude) }.distinct()
        if (points.size < 2) return
        stopFollowingLocation()
        val bounds = LatLngBounds.Builder().includes(points).build()
        val padding = (32 * activity.resources.displayMetrics.density).roundToInt()
        map?.animateCamera(CameraUpdateFactory.newLatLngBounds(bounds, padding))
    }

    private fun showCourse(course: TecLineCourse) {
        closeTrip()
        selectedCourse = course
        courseGpsFitted = false
        stopFollowingLocation()
        tripLoading = true
        renderTrip()
        updateLive()
        updateTripPolling()
        loadTrip(course.key, fit = true)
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
        }.also { scheduleJob = it }
    }

    private fun updateScheduleInfo(next: TecScheduleInfo?) {
        if (info == next) return
        info = next
        estimatedUntil = Instant.EPOCH
        estimateJob?.cancel()
        estimateJob = null
        loadLineMap()
        updateLive()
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
        val center = map?.cameraPosition?.target?.tecPoint()
        if (!foreground || !enabled || search != null || mapJourney != null ||
            info == null || center == null || !canShowLive()
        ) {
            estimateJob?.cancel()
            estimateJob = null
            return
        }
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
        val needsPositions = selectedCourse?.let(::needsCourseLive) ?: if (screen.isTripExpanded) {
            selected?.trip != null && selected?.estimatedFromSchedule == false
        } else canShowLive()
        if (foreground && (mapJourney?.services?.any { it.trip.key != null } == true ||
                (mapJourney == null && search == null && lineCourses == null && enabled && needsPositions))) {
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

    private fun canShowLive(): Boolean {
        if (screen.isTripExpanded) return false
        val camera = map?.cameraPosition ?: return false
        return source != null && camera.zoom >= 8 && camera.target?.tecPoint()?.nearServiceArea == true
    }

    private fun renderLive() {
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
        val now = Instant.now()
        val live = repository.live
        val snapshot = live.snapshot
        val fresh = snapshot?.isFresh(now) == true
        val bounds = ready.projection.visibleRegion.latLngBounds
        val recent = snapshot?.vehicles.orEmpty().filter { fresh && tecFresh(it.observed, now) }
        val routes = info?.routes.orEmpty()
        val vehicles = recent.filter { vehicle ->
            val route = routes[vehicle.routeId]
            route?.isSupported != false && (routeFilter == null || vehicle.routeId == routeFilter) &&
                center.distanceKm(vehicle.point) <= TEC_LIVE_RADIUS_KM &&
                bounds.contains(LatLng(vehicle.point.latitude, vehicle.point.longitude))
        }
        val updates = repository.tripUpdates.snapshot?.takeIf { tecFresh(it.published, now) }?.trips.orEmpty()
        val estimates = if (now < estimatedUntil) scheduledVehicles.withoutLivePositions(recent, routes).mapNotNull { vehicle ->
            if ((routeFilter != null && vehicle.routeId != routeFilter) ||
                updates[vehicle.key]?.let { it.cancelled && tecFresh(it.observed, now) } == true
            ) return@mapNotNull null
            val point = vehicle.positionAt(now.epochSecond) ?: return@mapNotNull null
            if (center.distanceKm(point) > TEC_LIVE_RADIUS_KM ||
                !bounds.contains(LatLng(point.latitude, point.longitude))
            ) return@mapNotNull null
            TecVehicle("scheduled:${vehicle.key.day}:${vehicle.key.id}", vehicle.routeId, point, now, vehicle.key, null,
                estimatedFromSchedule = true)
        } else emptyList()
        val status = when {
            vehicles.isNotEmpty() -> activity.resources.getQuantityString(
                R.plurals.tec_live_count, vehicles.size, vehicles.size
            )
            live.status == LiveStatus.LIMITED -> activity.getString(R.string.tec_live_limited)
            live.status == LiveStatus.UNAVAILABLE -> activity.getString(R.string.tec_live_unavailable)
            fresh && estimates.isEmpty() -> lineFilter?.let { activity.getString(R.string.tec_line_no_bus, it) }
                ?: activity.getString(R.string.tec_live_empty)
            fresh -> activity.getString(R.string.tec_gps_estimates_only)
            snapshot != null -> activity.getString(R.string.tec_live_stale)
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
        if (displayed == vehicles && displayedRoutes == routes) return
        displayed = vehicles
        displayedRoutes = routes
        ready.setGeoJson(FeatureCollection.fromFeatures(vehicles.map { vehicle ->
            val route = routes[vehicle.routeId]
                ?: selectedCourse?.takeIf { it.key == vehicle.trip }?.let { TecRoute(it.line, it.mode) }
            Feature.fromGeometry(Point.fromLngLat(vehicle.point.longitude, vehicle.point.latitude)).apply {
                addStringProperty("id", vehicle.id)
                addStringProperty("line", route?.label?.takeIf { it.length <= 8 }.orEmpty())
                addStringProperty("icon", when {
                    route?.mode == TecMode.METRO -> if (vehicle.estimatedFromSchedule) ESTIMATED_METRO_IMAGE else METRO_IMAGE
                    vehicle.estimatedFromSchedule -> ESTIMATED_BUS_IMAGE
                    else -> BUS_IMAGE
                })
            }
        }))
    }

    private fun showVehicle(vehicle: TecVehicle) {
        if (selectedCourse?.key?.let { it == vehicle.trip } == true) return
        if (selected?.id == vehicle.id && selected?.trip == vehicle.trip) return
        closeTrip()
        selected = vehicle
        tripLoading = vehicle.trip != null
        renderTrip()
        updateTripPolling()
        vehicle.trip?.let { loadTrip(it) }
    }

    private fun loadTrip(key: TecTripKey, fit: Boolean = false) {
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
                courseGpsFitted = courseVehicle(Instant.now()) != null
                updateLive()
                screen.root.post {
                    if (selectedCourse?.key == key && !screen.isTripExpanded) fitTrip()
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
            screen.showTecTrip(model.copy(status = activity.getString(status), rows = rows,
                source = info?.published?.let(::attribution).orEmpty()))
        }
    }

    private fun selectTripStop(stop: TecStop) {
        selectedStop = stop
        renderStops()
        renderTrip()
    }

    private fun updateTripPolling() {
        val needsLive = selectedCourse?.let(::needsCourseLive)
            ?: (selected?.trip != null && selected?.estimatedFromSchedule == false)
        if (foreground && search == null && lineCourses == null && needsLive) {
            if (tripJob?.isActive != true) tripJob = scope.launch {
                while (isActive) {
                    if (selectedCourse?.let(::needsCourseLive) != false) repository.pollTrips()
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
                returnsToCourses = course != null))
            return
        }
        val now = Instant.now()
        val live = repository.tripUpdates
        val snapshot = live.snapshot?.takeIf { tecFresh(it.published, now) }
        val update = snapshot?.trips?.get(key)?.takeIf { tecFresh(it.observed, now) }
        val latest = if (course != null) courseVehicle(now) else vehicle?.let { original ->
            repository.live.snapshot?.vehicles?.firstOrNull { it.id == original.id && it.trip == original.trip }
                ?: original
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
            vehicle?.estimatedFromSchedule == true -> activity.getString(R.string.tec_trip_estimated_position)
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
            returnsToCourses = course != null))
    }

    private fun renderTrace() {
        val schedule = tripSchedule
        val shape = schedule?.mapTrace.orEmpty()
        val traces = when {
            !enabled || mapJourney != null -> emptyList()
            schedule != null && shape.size >= 2 ->
                listOf(TecLineTrace(shape, tripMode() ?: TecMode.BUS, approximate = !schedule.hasOfficialTrace))
            schedule != null || selectedCourse != null -> emptyList()
            else -> lineMap?.traces.orEmpty()
        }
        val features = traces.map { trace ->
            Feature.fromGeometry(LineString.fromLngLats(trace.points.map { Point.fromLngLat(it.longitude, it.latitude) }))
                .apply {
                    addBooleanProperty("metro", trace.mode == TecMode.METRO)
                    addBooleanProperty("approximate", trace.approximate)
                }
        }
        traceSource?.setGeoJson(FeatureCollection.fromFeatures(features))
        renderStops()
    }

    private fun preparationMessage(): Int? = when (repository.schedule.preparation.value) {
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
            !enabled || mapJourney != null -> emptyList()
            tripSchedule != null || selectedCourse != null -> tripStops.distinctBy(TecStop::id)
            else -> lineMap?.stops.orEmpty()
        }
        val metroStops = if (tripSchedule == null) lineMap?.metroStopIds.orEmpty()
            else if (tripMode() == TecMode.METRO) tripStops.map(TecStop::id).toSet() else emptySet()
        displayedStops = stops.associateBy(TecStop::id)
        ready.setGeoJson(FeatureCollection.fromFeatures(stops.map { stop ->
            Feature.fromGeometry(Point.fromLngLat(stop.point.longitude, stop.point.latitude)).apply {
                addStringProperty("id", stop.id)
                addStringProperty("name", stop.name)
                addBooleanProperty("selected", stop.id == selectedStop?.id)
                addBooleanProperty("metro", stop.id in metroStops)
            }
        }))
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
