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
import be.letecplus.tec.TEC_SOURCE_PAGE
import be.letecplus.tec.TecMode
import be.letecplus.tec.TecJourney
import be.letecplus.tec.TecPoint
import be.letecplus.tec.TecRepository
import be.letecplus.tec.TecRepository.LiveStatus
import be.letecplus.tec.TecRoute
import be.letecplus.tec.TecScheduleInfo
import be.letecplus.tec.TecTripSchedule
import be.letecplus.tec.TecVehicle
import be.letecplus.tec.geometry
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
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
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
    private var info: TecScheduleInfo? = null
    private var displayed = emptyList<TecVehicle>()
    private var displayedRoutes = emptyMap<String, TecRoute>()
    private var scheduleJob: Job? = null
    private var liveJob: Job? = null
    private var tripJob: Job? = null
    private var journeyLiveJob: Job? = null
    private var tripLoad: Job? = null
    private var selected: TecVehicle? = null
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
    }

    fun attach(map: MapLibreMap) {
        this.map = map
        map.addOnCameraIdleListener { updateLive() }
        map.addOnMapClickListener { point ->
            if (mapJourney != null) return@addOnMapClickListener false
            val center = map.projection.toScreenLocation(point)
            val padding = 12 * activity.resources.displayMetrics.density
            val target = RectF(center.x - padding, center.y - padding, center.x + padding, center.y + padding)
            val feature = map.queryRenderedFeatures(target, LAYER_ID, LABEL_LAYER_ID).firstOrNull()
            val id = feature?.getStringProperty("id")
            val vehicle = displayed.firstOrNull { it.id == id }
            if (vehicle != null) showVehicle(vehicle)
            vehicle != null
        }
        updateLive()
    }

    fun beforeStyleChange() {
        source = null
        traceSource = null
        journeyLayer.detach()
        displayed = emptyList()
        updateLive()
    }

    fun styleLoaded(style: Style) {
        traceSource = GeoJsonSource(TRACE_SOURCE, FeatureCollection.fromFeatures(emptyList<Feature>())).also(style::addSource)
        style.addLayer(LineLayer("tec-trace-outline", TRACE_SOURCE).withProperties(
            lineColor(activity.getColor(R.color.explorer_lime)), lineWidth(9f),
            lineCap(Property.LINE_CAP_ROUND), lineJoin(Property.LINE_JOIN_ROUND),
        ))
        style.addLayer(LineLayer("tec-trace", TRACE_SOURCE).withProperties(
            lineColor(activity.getColor(R.color.explorer_forest)), lineWidth(4f),
            lineCap(Property.LINE_CAP_ROUND), lineJoin(Property.LINE_JOIN_ROUND),
        ))
        journeyLayer.install(style)
        journeyLayer.render(journeyGeometry)
        if (journeyGeometry.isNotEmpty()) fitJourney()
        style.addImage(BUS_IMAGE, requireNotNull(activity.getDrawable(R.drawable.ic_tec_bus)).toBitmap())
        style.addImage(METRO_IMAGE, requireNotNull(activity.getDrawable(R.drawable.ic_tec_metro)).toBitmap())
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
        prepareSchedule()
        updateLive()
        updateTripPolling()
    }

    fun stop() {
        foreground = false
        liveJob?.cancel()
        liveJob = null
        updateTripPolling()
    }

    fun close() {
        search?.dismiss()
        scope.cancel()
    }

    fun toggle() {
        enabled = !enabled
        if (!enabled) closeTrip()
        updateLive()
    }

    fun onTripLayoutChanged() = updateLive()

    fun closeTrip(): Boolean {
        if (selected == null) return false
        selected = null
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
        val shape = tripSchedule?.shape.orEmpty()
        if (shape.size < 2 || shape.all { it == shape.first() }) return
        val bounds = LatLngBounds.Builder().includes(shape.map { LatLng(it.latitude, it.longitude) }).build()
        val padding = (28 * activity.resources.displayMetrics.density).roundToInt()
        map?.animateCamera(CameraUpdateFactory.newLatLngBounds(bounds, padding))
    }

    fun openSource() {
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(TEC_SOURCE_PAGE)))
        } catch (_: ActivityNotFoundException) {
            message(R.string.tec_source_link, TEC_SOURCE_PAGE)
        }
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
                if (!withContext(Dispatchers.IO) { repository.schedule.hasJourneyCache() }) {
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
                withTimeout(20_000) {
                    withContext(Dispatchers.IO) {
                        val context = currentCoroutineContext()
                        repository.schedule.journeys(from, to, effectiveDeparture, realtime) { context.ensureActive() }
                    }
                }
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
        if (lineFilter != line) closeTrip()
        lineFilter = line
        if (line != null) enabled = true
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
            info = withContext(Dispatchers.IO) { repository.schedule.info() }
            renderLive()
            info = withContext(Dispatchers.IO) { repository.refreshSchedule() }
            renderLive()
        }.also { scheduleJob = it }
    }

    private fun updateLive() {
        val needsPositions = if (screen.isTripExpanded) selected?.trip != null else canShowLive()
        if (foreground && search == null && enabled && needsPositions) {
            if (liveJob?.isActive != true) {
                liveJob = scope.launch {
                    while (isActive) {
                        repository.pollVehicles()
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
        renderLive()
    }

    private fun canShowLive(): Boolean {
        if (screen.isTripExpanded) return false
        val camera = map?.cameraPosition ?: return false
        return source != null && camera.zoom >= 8 && camera.target?.tecPoint()?.nearServiceArea == true
    }

    private fun renderLive() {
        if (screen.isTripExpanded) return
        if (mapJourney != null) {
            screen.showTecLive(false)
            renderVehicles(emptyList())
            return
        }
        if (!enabled) {
            screen.showTecLive(false)
            renderVehicles(emptyList())
            return
        }
        val ready = map
        val center = ready?.cameraPosition?.target?.tecPoint()
        if (ready == null || center == null || !canShowLive()) {
            val hint = if (source == null) R.string.tec_loading_live else R.string.tec_live_zone
            screen.showTecLive(true, activity.getString(hint))
            renderVehicles(emptyList())
            return
        }
        val now = Instant.now()
        val live = repository.live
        val snapshot = live.snapshot
        val fresh = snapshot?.isFresh(now) == true
        val bounds = ready.projection.visibleRegion.latLngBounds
        val vehicles = if (snapshot != null && fresh) snapshot.near(center, now).filter { vehicle ->
            val route = info?.routes?.get(vehicle.routeId)
            route?.isSupported != false && (lineFilter == null || route?.label == lineFilter) &&
                bounds.contains(LatLng(vehicle.point.latitude, vehicle.point.longitude))
        } else emptyList()
        val status = when {
            fresh && vehicles.isNotEmpty() -> activity.resources.getQuantityString(
                R.plurals.tec_live_count, vehicles.size, vehicles.size
            )
            fresh -> lineFilter?.let { activity.getString(R.string.tec_line_no_bus, it) }
                ?: activity.getString(R.string.tec_live_empty)
            live.status == LiveStatus.LIMITED -> activity.getString(R.string.tec_live_limited)
            live.status == LiveStatus.UNAVAILABLE -> activity.getString(R.string.tec_live_unavailable)
            snapshot != null -> activity.getString(R.string.tec_live_stale)
            else -> activity.getString(R.string.tec_loading_live)
        }
        val attribution = snapshot?.let { activity.getString(R.string.tec_source, LIVE_DATE.format(it.published)) }
        val sourceDetails = if (repository.usingPublicFallback && fresh) {
            "${activity.getString(R.string.tec_live_public_fallback)}\n$attribution"
        } else attribution
        screen.showTecLive(true, status, sourceDetails)
        renderVehicles(vehicles)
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
                addStringProperty("icon", if (route?.mode == TecMode.METRO) METRO_IMAGE else BUS_IMAGE)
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
            if (schedule == null && scheduleJob?.isActive == true) {
                scheduleJob?.join()
                schedule = withContext(Dispatchers.IO) { repository.schedule.trip(key) }
            }
            tripSchedule = schedule
            tripLoading = false
            renderTrip()
            renderTrace()
        }
    }

    private fun updateTripPolling() {
        if (foreground && search == null && selected?.trip != null) {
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
        val titleResource = if (route?.mode == TecMode.METRO) R.string.tec_metro_title else R.string.tec_bus_title
        val title = if (line.isNullOrBlank()) activity.getString(R.string.tec_vehicle_title)
            else activity.getString(titleResource, line)
        if (schedule == null) {
            val status = if (tripLoading) R.string.tec_trip_loading else R.string.tec_trip_missing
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
        val times = if (update?.cancelled == true) official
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
                liveDetail = detail, delaySeconds = delay,
            )
        }
        val status = when {
            update?.cancelled == true -> activity.getString(R.string.tec_trip_cancelled)
            update != null && official.any { it.predicted != null || it.skipped } ->
                activity.getString(R.string.tec_trip_realtime_at, HOUR.format(update.observed))
            times.any { it.estimatedFromGps } -> activity.getString(R.string.tec_trip_gps_only)
            live.status == LiveStatus.LIMITED -> activity.getString(R.string.tec_live_limited)
            live.status == LiveStatus.LOADING -> activity.getString(R.string.tec_trip_live_wait)
            else -> activity.getString(R.string.tec_trip_no_live)
        }
        val hasTrace = schedule.shape.size >= 2
        val summary = if (hasTrace) status else "$status · ${activity.getString(R.string.tec_trip_no_shape)}"
        screen.showTecTrip(TripPanelModel(title, schedule.destination, summary,
            attribution(schedule.published), hasTrace, rows))
    }

    private fun renderTrace() {
        val shape = tripSchedule?.shape.orEmpty()
        val features = if (shape.size < 2) emptyList() else listOf(
            Feature.fromGeometry(LineString.fromLngLats(shape.map { Point.fromLngLat(it.longitude, it.latitude) }))
        )
        traceSource?.setGeoJson(FeatureCollection.fromFeatures(features))
    }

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
        private const val BUS_IMAGE = "letec-bus-pin"
        private const val METRO_IMAGE = "letec-metro-pin"
        private val CHARLEROI = TecPoint(50.41, 4.44)
        private val DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy", Locale.FRANCE)
        private val LIVE_DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm", Locale.FRANCE).withZone(tecZone)
        private val HOUR = DateTimeFormatter.ofPattern("HH:mm", Locale.FRANCE).withZone(tecZone)
    }
}
