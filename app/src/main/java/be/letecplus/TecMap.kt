package be.letecplus

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.graphics.RectF
import android.net.Uri
import androidx.core.graphics.drawable.toBitmap
import be.letecplus.tec.TEC_SOURCE_PAGE
import be.letecplus.tec.TecPoint
import be.letecplus.tec.TecRepository
import be.letecplus.tec.TecRepository.LiveStatus
import be.letecplus.tec.TecRoute
import be.letecplus.tec.TecScheduleInfo
import be.letecplus.tec.TecStop
import be.letecplus.tec.TecTripSchedule
import be.letecplus.tec.TecVehicle
import be.letecplus.tec.tecFresh
import be.letecplus.tec.tecZone
import be.letecplus.tec.tripTimes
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
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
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
    private var tripLoad: Job? = null
    private var selected: TecVehicle? = null
    private var tripSchedule: TecTripSchedule? = null
    private var tripLoading = false
    private var foreground = false

    var enabled = enabled
        private set

    fun attach(map: MapLibreMap) {
        this.map = map
        map.addOnCameraIdleListener { updateLive() }
        map.addOnMapClickListener { point ->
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
        style.addImage(BUS_IMAGE, requireNotNull(activity.getDrawable(R.drawable.ic_tec_bus)).toBitmap())
        source = GeoJsonSource(SOURCE_ID, FeatureCollection.fromFeatures(emptyList<Feature>())).also(style::addSource)
        style.addLayer(SymbolLayer(LAYER_ID, SOURCE_ID).withProperties(
            iconImage(BUS_IMAGE), iconAllowOverlap(true), iconIgnorePlacement(true),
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

    fun close() = scope.cancel()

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

    fun showSchedules() {
        val center = map?.cameraPosition?.target?.tecPoint() ?: return
        if (!center.inServiceArea) {
            message(R.string.tec_schedule_title, activity.getString(R.string.tec_schedule_no_stops))
            return
        }
        val loading = waiting(R.string.tec_schedule_title)
        val refresh = prepareSchedule()
        scope.launch {
            if (info == null) refresh.join()
            val local = info
            val today = LocalDate.now(tecZone)
            val stops = if (local != null && today in local.validFrom..local.validUntil) {
                withContext(Dispatchers.IO) { repository.schedule.nearbyStops(center) }
            } else emptyList()
            if (!loading.isShowing) return@launch
            loading.dismiss()
            when {
                local == null -> message(R.string.tec_schedule_title, activity.getString(R.string.tec_schedule_unavailable))
                today !in local.validFrom..local.validUntil -> message(
                    R.string.tec_schedule_title,
                    "${activity.getString(R.string.tec_schedule_outdated)}\n\n${attribution(local.published)}",
                )
                stops.isEmpty() -> message(R.string.tec_schedule_title, activity.getString(R.string.tec_schedule_no_stops))
                else -> showStops(stops, center)
            }
        }
    }

    private fun showStops(stops: List<TecStop>, center: TecPoint) {
        val groups = stops.groupBy(TecStop::name).values.toList()
        val labels = groups.map { group ->
            val stop = group.first()
            activity.getString(R.string.tec_stop_item, stop.name, (center.distanceKm(stop.point) * 1000).roundToInt())
        }
        dialog(R.string.tec_schedule_stops)
            .setItems(labels.toTypedArray()) { _, index -> showDepartures(groups[index]) }
            .show()
    }

    private fun showDepartures(stops: List<TecStop>) {
        val loading = waiting(R.string.tec_schedule_title)
        scope.launch {
            val departures = withContext(Dispatchers.IO) { repository.schedule.upcoming(stops, Instant.now()) }
            if (!loading.isShowing) return@launch
            loading.dismiss()
            if (departures == null) {
                message(R.string.tec_schedule_title, activity.getString(R.string.tec_schedule_unavailable))
                return@launch
            }
            val times = departures.times.joinToString("\n\n") {
                activity.getString(R.string.tec_departure_row, DEPARTURE_DATE.format(it.time), it.line, it.destination)
            }.ifEmpty { activity.getString(R.string.tec_schedule_no_departures) }
            dialog(R.string.tec_schedule_title)
                .setTitle(stops.first().name)
                .setMessage("${activity.getString(R.string.tec_scheduled_only)}\n\n$times\n\n${attribution(departures.published)}")
                .show()
        }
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
        if (foreground && enabled && canShowLive()) {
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
            info?.routes?.get(vehicle.routeId)?.isBus != false &&
                bounds.contains(LatLng(vehicle.point.latitude, vehicle.point.longitude))
        } else emptyList()
        val status = when {
            fresh && vehicles.isNotEmpty() -> activity.resources.getQuantityString(
                R.plurals.tec_live_count, vehicles.size, vehicles.size
            )
            fresh -> activity.getString(R.string.tec_live_empty)
            live.status == LiveStatus.LIMITED -> activity.getString(R.string.tec_live_limited)
            live.status == LiveStatus.UNAVAILABLE -> activity.getString(R.string.tec_live_unavailable)
            snapshot != null -> activity.getString(R.string.tec_live_stale)
            else -> activity.getString(R.string.tec_loading_live)
        }
        val attribution = snapshot?.let { activity.getString(R.string.tec_source, LIVE_DATE.format(it.published)) }
        screen.showTecLive(true, status, attribution)
        renderVehicles(vehicles)
    }

    private fun renderVehicles(vehicles: List<TecVehicle>) {
        val ready = source ?: return
        val routes = info?.routes.orEmpty()
        if (displayed == vehicles && displayedRoutes == routes) return
        displayed = vehicles
        displayedRoutes = routes
        ready.setGeoJson(FeatureCollection.fromFeatures(vehicles.map { vehicle ->
            Feature.fromGeometry(Point.fromLngLat(vehicle.point.longitude, vehicle.point.latitude)).apply {
                addStringProperty("id", vehicle.id)
                addStringProperty("line", routes[vehicle.routeId]?.label?.takeIf { it.length <= 8 }.orEmpty())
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
        if (foreground && selected?.trip != null) {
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
        val line = schedule?.line ?: info?.routes?.get(vehicle.routeId)?.label
        val title = if (line.isNullOrBlank()) activity.getString(R.string.tec_vehicle_title)
            else activity.getString(R.string.tec_bus_title, line)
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
        val rows = tripTimes(schedule.stops, update).map { time ->
            val planned = time.stop.scheduled?.let(HOUR::format) ?: activity.getString(R.string.tec_trip_missing_time)
            val direct = when {
                time.skipped -> activity.getString(R.string.tec_trip_skipped)
                time.predicted == null -> activity.getString(R.string.tec_trip_missing_time)
                time.difference == null -> HOUR.format(time.predicted)
                else -> "${HOUR.format(time.predicted)}\n${formatDifference(time.difference)}"
            }
            TripPanelRow(time.stop.name, planned, direct, time.stop.sequence == sequence)
        }
        val status = when {
            update?.cancelled == true -> activity.getString(R.string.tec_trip_cancelled)
            update != null && rows.any { it.live != activity.getString(R.string.tec_trip_missing_time) } ->
                activity.getString(R.string.tec_trip_realtime_at, HOUR.format(update.observed))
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

    private fun waiting(title: Int) = AlertDialog.Builder(activity).setTitle(title)
        .setMessage(R.string.tec_schedule_loading)
        .setNegativeButton(R.string.tec_close, null).show()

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
        private val DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy", Locale.FRANCE)
        private val LIVE_DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm", Locale.FRANCE).withZone(tecZone)
        private val HOUR = DateTimeFormatter.ofPattern("HH:mm", Locale.FRANCE).withZone(tecZone)
        private val DEPARTURE_DATE = DateTimeFormatter.ofPattern("EEE dd/MM HH:mm", Locale.FRANCE).withZone(tecZone)
    }
}
