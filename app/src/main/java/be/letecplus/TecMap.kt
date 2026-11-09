package be.letecplus

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.graphics.RectF
import android.net.Uri
import androidx.core.graphics.drawable.toBitmap
import be.letecplus.tec.JourneyPlace
import be.letecplus.tec.JourneySegment
import be.letecplus.tec.SchedulePreparation
import be.letecplus.tec.TecLineMap
import be.letecplus.tec.TEC_SOURCE_PAGE
import be.letecplus.tec.TecMode
import be.letecplus.tec.TecJourney
import be.letecplus.tec.TecPoint
import be.letecplus.tec.TecRepository
import be.letecplus.tec.TecRepository.LiveStatus
import be.letecplus.tec.TecRoute
import be.letecplus.tec.TecScheduleInfo
import be.letecplus.tec.TecScheduledBus
import be.letecplus.tec.TecStop
import be.letecplus.tec.TecTripSchedule
import be.letecplus.tec.TecVehicle
import be.letecplus.tec.directWalkingJourney
import be.letecplus.tec.TEC_LIVE_RADIUS_KM
import be.letecplus.tec.geometry
import be.letecplus.tec.journeyOptions
import be.letecplus.tec.tecFresh
import be.letecplus.tec.tecZone
import be.letecplus.tec.tripTimes
import be.letecplus.tec.withGpsEstimates
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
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
    private val reloadMap: () -> Unit,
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
    private var scheduledBuses = emptyList<TecScheduledBus>()
    private var tripJob: Job? = null
    private var journeyLiveJob: Job? = null
    private var tripLoad: Job? = null
    private var selected: TecVehicle? = null
    private var selectedStop: TecStop? = null
    private var tripSchedule: TecTripSchedule? = null
    private var tripLoading = false
    private var foreground = false
    private var search: TecSearchDialog? = null
    private val journeyLayer = JourneyMapLayer(activity)
    private var mapJourney: TecJourney? = null
    private var journeyGeometry = emptyList<JourneySegment>()
    private var journeyMapJob: Job? = null

    var enabled = enabled
        private set

    var lineFilter = initialLine
        private set

    init {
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
        val metroBlue = Expression.color(activity.getColor(R.color.journey_metro))
        val forest = Expression.color(activity.getColor(R.color.explorer_forest))
        val lime = Expression.color(activity.getColor(R.color.explorer_lime))
        val white = Expression.color(Color.WHITE)
        val routeColor = Expression.switchCase(metro, metroBlue, forest)
        traceSource = GeoJsonSource(TRACE_SOURCE, FeatureCollection.fromFeatures(emptyList<Feature>())).also(style::addSource)
        style.addLayer(LineLayer("tec-trace-outline", TRACE_SOURCE).withProperties(
            lineColor(Expression.switchCase(metro, white, lime)), lineWidth(9f),
            lineCap(Property.LINE_CAP_ROUND), lineJoin(Property.LINE_JOIN_ROUND),
        ))
        style.addLayer(LineLayer("tec-trace", TRACE_SOURCE).withProperties(
            lineColor(routeColor), lineWidth(4f),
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
        journeyLayer.render(journeyGeometry)
        if (journeyGeometry.isNotEmpty()) fitJourney()
        style.addImage(BUS_IMAGE, requireNotNull(activity.getDrawable(R.drawable.ic_tec_bus)).toBitmap())
        style.addImage(METRO_IMAGE, requireNotNull(activity.getDrawable(R.drawable.ic_tec_metro)).toBitmap())
        style.addImage(ESTIMATED_BUS_IMAGE, requireNotNull(activity.getDrawable(R.drawable.ic_tec_bus_estimated)).toBitmap())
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
        renderTrace()
        updateLive()
    }

    fun start() {
        foreground = true
        refreshOnResume = true
        prepareSchedule()
        updateLive()
        updateTripPolling()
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
        search?.dismiss()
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
        if (selected == null && selectedStop == null) return false
        selected = null
        selectedStop = null
        tripSchedule = null
        tripLoad?.cancel()
        tripLoad = null
        tripLoading = false
        updateTripPolling()
        screen.showTecTrip(null)
        renderTrace()
        return true
    }

    fun fitTrip() {
        val shape = tripSchedule?.mapTrace.orEmpty()
        if (shape.size < 2 || shape.all { it == shape.first() }) return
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
                    walking()?.let { return@plan listOf(it) }
                    showSchedulePreparation(true)
                    prepareSchedule().join()
                    showSchedulePreparation(false)
                    if (!withContext(Dispatchers.IO) { repository.schedule.hasJourneyCache() }) return@plan null
                }
                val useLive = departure <= Instant.now().plusSeconds(90 * 60)
                if (useLive && foreground && repository.tripUpdates.snapshot?.let { tecFresh(it.published, Instant.now()) } != true) {
                    val job = journeyLiveJob?.takeIf(Job::isActive)
                        ?: scope.launch { repository.pollTrips() }.also { journeyLiveJob = it }
                    // Let a slow network request finish independently of the timetable search.
                    withTimeoutOrNull(1_500) { job.join() }
                }
                val realtime = repository.tripUpdates.snapshot.takeIf { useLive }
                val effectiveDeparture = maxOf(departure, Instant.now())
                val transit = withTimeout(20_000) {
                    withContext(Dispatchers.IO) {
                        val context = currentCoroutineContext()
                        repository.schedule.journeys(from, to, effectiveDeparture, realtime) { context.ensureActive() }
                    }
                }
                journeyOptions(transit, directWalkingJourney(from, to, effectiveDeparture))
            },
            selectLine = ::selectLine,
            showJourneyMap = ::showJourneyMap,
            onClosed = {
                search = null
                updateLive()
                updateTripPolling()
            },
        )
        search = dialog
        dialog.show()
        updateLive()
        updateTripPolling()
    }

    private fun showJourneyMap(journey: TecJourney) {
        search?.hide()
        closeTrip()
        stopFollowingLocation()
        mapJourney = journey
        renderTrace()
        val title = activity.getString(R.string.tec_journey_time_range,
            HOUR.format(Instant.ofEpochSecond(journey.departure)), HOUR.format(Instant.ofEpochSecond(journey.arrival)))
        screen.showJourneyMap(title, R.string.tec_journey_map_loading)
        if (screen.isMapUnavailable) reloadMap()
        updateLive()
        journeyMapJob = scope.launch {
            journeyGeometry = withContext(Dispatchers.IO) {
                journey.geometry { key -> repository.schedule.trip(key)?.shape.orEmpty() }
            }
            journeyLayer.render(journeyGeometry)
            screen.showJourneyMap(title)
            fitJourney()
        }
    }

    fun closeJourneyMap(): Boolean {
        if (mapJourney == null) return false
        journeyMapJob?.cancel()
        journeyMapJob = null
        mapJourney = null
        renderTrace()
        journeyGeometry = emptyList()
        journeyLayer.render(journeyGeometry)
        screen.showJourneyMap(null)
        search?.show()
        updateLive()
        return true
    }

    private fun fitJourney() {
        val points = journeyGeometry.flatMap { segment -> segment.points.map { LatLng(it.latitude, it.longitude) } }
        if (points.size < 2 || points.all { it == points.first() }) return
        val bounds = LatLngBounds.Builder().includes(points).build()
        val padding = (40 * activity.resources.displayMetrics.density).roundToInt()
        screen.root.post {
            if (mapJourney != null) map?.animateCamera(CameraUpdateFactory.newLatLngBounds(bounds, padding))
        }
    }

    private fun selectLine(line: String?) {
        val changed = lineFilter != line
        if (changed) closeTrip()
        lineFilter = line
        if (line != null) enabled = true
        if (changed) loadLineMap() else renderTrace()
        screen.showTecLine(line)
        val metro = line != null && info?.routes?.values?.any { it.label == line && it.mode == TecMode.METRO } == true
        if (metro) focusMetroArea()
        updateLive()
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
        val line = lineFilter ?: return
        if (info == null) return
        stopJob = scope.launch {
            lineMap = withContext(Dispatchers.IO) {
                val context = currentCoroutineContext()
                repository.schedule.lineMap(line) { context.ensureActive() }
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
                    scheduledBuses = withContext(Dispatchers.IO) {
                        val context = currentCoroutineContext()
                        repository.schedule.scheduledBuses(area, now, until) { context.ensureActive() }
                    }
                    estimatedUntil = until
                }
                renderLive()
                delay(5_000)
            }
        }
    }

    private fun updateLive() {
        val needsPositions = if (screen.isTripExpanded) {
            selected?.trip != null && selected?.estimatedFromSchedule == false
        } else canShowLive()
        if (foreground && search == null && mapJourney == null && enabled && needsPositions) {
            if (liveJob?.isActive != true) {
                liveJob = scope.launch {
                    while (isActive) {
                        val resumed = refreshOnResume
                        refreshOnResume = false
                        repository.pollVehicles(resumed)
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
        if (screen.isTripExpanded) return
        val showLive = enabled && mapJourney == null
        screen.showTecLive(showLive)
        if (!showLive) {
            liveMapStatus = if (enabled) emptyList() else listOf(activity.getString(R.string.tec_live_disabled))
            renderVehicles(emptyList())
            return
        }
        val ready = map
        val center = ready?.cameraPosition?.target?.tecPoint()
        if (ready == null || center == null || !canShowLive()) {
            val hint = if (source == null) R.string.tec_loading_live else R.string.tec_live_zone
            liveMapStatus = listOf(activity.getString(hint))
            renderVehicles(emptyList())
            return
        }
        val now = Instant.now()
        val live = repository.live
        val snapshot = live.snapshot
        val fresh = snapshot?.isFresh(now) == true
        val bounds = ready.projection.visibleRegion.latLngBounds
        val recent = snapshot?.vehicles.orEmpty().filter { fresh && tecFresh(it.observed, now) }
        val liveRoutes = recent.mapTo(hashSetOf()) { it.routeId }
        val liveTrips = recent.mapNotNullTo(hashSetOf()) { it.trip }
        val vehicles = recent.filter { vehicle ->
            val route = info?.routes?.get(vehicle.routeId)
            route?.isSupported != false && (lineFilter == null || route?.label == lineFilter) &&
                center.distanceKm(vehicle.point) <= TEC_LIVE_RADIUS_KM &&
                bounds.contains(LatLng(vehicle.point.latitude, vehicle.point.longitude))
        }
        val updates = repository.tripUpdates.snapshot?.takeIf { tecFresh(it.published, now) }?.trips.orEmpty()
        val estimates = if (now < estimatedUntil) scheduledBuses.mapNotNull { bus ->
            if (bus.routeId in liveRoutes || bus.key in liveTrips ||
                (lineFilter != null && info?.routes?.get(bus.routeId)?.label != lineFilter) ||
                updates[bus.key]?.let { it.cancelled && tecFresh(it.observed, now) } == true
            ) return@mapNotNull null
            val point = bus.positionAt(now.epochSecond) ?: return@mapNotNull null
            if (center.distanceKm(point) > TEC_LIVE_RADIUS_KM ||
                !bounds.contains(LatLng(point.latitude, point.longitude))
            ) return@mapNotNull null
            TecVehicle("scheduled:${bus.key.day}:${bus.key.id}", bus.routeId, point, now, bus.key, null,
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
            fresh -> ""
            snapshot != null -> activity.getString(R.string.tec_live_stale)
            else -> activity.getString(R.string.tec_loading_live)
        }
        val estimateStatus = if (estimates.isEmpty()) "" else activity.resources.getQuantityString(
            R.plurals.tec_estimated_count, estimates.size, estimates.size,
        )
        liveMapStatus = listOf(status, estimateStatus).filter(String::isNotEmpty)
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
            Feature.fromGeometry(Point.fromLngLat(vehicle.point.longitude, vehicle.point.latitude)).apply {
                addStringProperty("id", vehicle.id)
                addStringProperty("line", route?.label?.takeIf { it.length <= 8 }.orEmpty())
                addStringProperty("icon", when {
                    vehicle.estimatedFromSchedule -> ESTIMATED_BUS_IMAGE
                    route?.mode == TecMode.METRO -> METRO_IMAGE
                    else -> BUS_IMAGE
                })
            }
        }))
    }

    private fun showVehicle(vehicle: TecVehicle) {
        if (selected?.id == vehicle.id && selected?.trip == vehicle.trip) return
        closeTrip()
        selected = vehicle
        tripLoading = vehicle.trip != null
        renderTrip()
        updateTripPolling()
        val key = vehicle.trip ?: return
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
        }
    }

    private fun showStop(stop: TecStop) {
        if (tripSchedule?.stops?.any { it.id == stop.id } == true) {
            selectTripStop(stop)
            return
        }
        val line = lineFilter ?: return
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
                repository.schedule.stopPassages(line, stop.id, now) { context.ensureActive() }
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
        if (foreground && search == null && selected?.trip != null && selected?.estimatedFromSchedule == false) {
            if (tripJob?.isActive != true) tripJob = scope.launch {
                while (isActive) {
                    repository.pollTrips()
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
        val vehicle = selected ?: return
        val schedule = tripSchedule
        val route = info?.routes?.get(vehicle.routeId)
        val line = schedule?.line ?: route?.label
        val titleResource = if (tripMode() == TecMode.METRO) R.string.tec_metro_title else R.string.tec_bus_title
        val title = if (line.isNullOrBlank()) activity.getString(R.string.tec_vehicle_title)
            else activity.getString(titleResource, line)
        if (schedule == null) {
            val status = when {
                vehicle.trip != null && info == null -> preparationMessage() ?: R.string.tec_schedule_local_unavailable
                tripLoading -> R.string.tec_trip_loading
                else -> R.string.tec_trip_missing
            }
            screen.showTecTrip(TripPanelModel(title, "", activity.getString(status), "", false))
            return
        }
        val now = Instant.now()
        val live = repository.tripUpdates
        val snapshot = live.snapshot?.takeIf { tecFresh(it.published, now) }
        val update = snapshot?.trips?.get(vehicle.trip)?.takeIf { tecFresh(it.observed, now) }
        val latest = repository.live.snapshot?.vehicles?.firstOrNull { it.id == vehicle.id && it.trip == vehicle.trip }
            ?: vehicle
        val sequence = latest.stopSequence.takeIf { tecFresh(latest.observed, now) }
        val official = tripTimes(schedule.stops, update)
        val times = if (update?.cancelled == true || vehicle.estimatedFromSchedule) official
            else official.withGpsEstimates(schedule.shape, latest, now)
        val rows = times.map { time ->
            val planned = time.stop.plannedArrival?.let(HOUR::format) ?: activity.getString(R.string.tec_trip_missing_time)
            val direct = when {
                time.skipped -> activity.getString(R.string.tec_trip_skipped)
                time.predicted == null -> activity.getString(R.string.tec_trip_missing_time)
                else -> HOUR.format(time.predicted)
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
            vehicle.estimatedFromSchedule -> activity.getString(R.string.tec_trip_estimated_position)
            update != null && official.any { it.predicted != null || it.skipped } ->
                activity.getString(R.string.tec_trip_realtime_at, HOUR.format(update.observed))
            times.any { it.estimatedFromGps } -> activity.getString(R.string.tec_trip_gps_only)
            live.status == LiveStatus.LIMITED -> activity.getString(R.string.tec_live_limited)
            live.status == LiveStatus.LOADING -> activity.getString(R.string.tec_trip_live_wait)
            else -> activity.getString(R.string.tec_trip_no_live)
        }
        val hasTrace = schedule.mapTrace.size >= 2 && schedule.mapTrace.any { it != schedule.mapTrace.first() }
        val summary = when {
            schedule.hasOfficialTrace -> status
            hasTrace -> "$status · ${activity.getString(R.string.tec_trip_approximate_trace)}"
            else -> "$status · ${activity.getString(R.string.tec_trip_no_shape)}"
        }
        screen.showTecTrip(TripPanelModel(title, schedule.destination, summary,
            attribution(schedule.published), hasTrace, rows))
    }

    private fun renderTrace() {
        val shape = tripSchedule?.mapTrace.orEmpty()
        val hasTripTrace = shape.size >= 2
        val shapes = when {
            !enabled || mapJourney != null -> emptyList()
            hasTripTrace -> listOf(shape)
            else -> lineMap?.metroShapes.orEmpty()
        }
        val metro = !hasTripTrace || tripMode() == TecMode.METRO
        val features = shapes.map { points ->
            Feature.fromGeometry(LineString.fromLngLats(points.map { Point.fromLngLat(it.longitude, it.latitude) }))
                .apply { addBooleanProperty("metro", metro) }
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
        val stops = if (enabled && mapJourney == null) {
            (lineMap?.stops.orEmpty() + tripStops).distinctBy { it.id }
        } else emptyList()
        val metroStops = lineMap?.metroStopIds.orEmpty() +
            if (tripMode() == TecMode.METRO) tripStops.map(TecStop::id) else emptyList()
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
        private val CHARLEROI = TecPoint(50.41, 4.44)
        private val DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy", Locale.FRANCE)
        private val LIVE_DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm", Locale.FRANCE).withZone(tecZone)
        private val HOUR = DateTimeFormatter.ofPattern("HH:mm", Locale.FRANCE).withZone(tecZone)
        private val PASSAGE_DATE = DateTimeFormatter.ofPattern("dd/MM HH:mm", Locale.FRANCE).withZone(tecZone)
    }
}
