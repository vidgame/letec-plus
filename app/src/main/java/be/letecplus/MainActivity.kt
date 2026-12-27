package be.letecplus

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.view.Gravity
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.graphics.drawable.toBitmap
import androidx.core.location.LocationManagerCompat
import androidx.lifecycle.lifecycleScope
import be.letecplus.tec.JourneyAlerts
import be.letecplus.tec.JourneyPlace
import be.letecplus.tec.ScheduleMobileData
import be.letecplus.tec.TecPoint
import android.app.AlertDialog
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.maplibre.android.MapLibre
import org.maplibre.android.annotations.Icon
import org.maplibre.android.annotations.IconFactory
import org.maplibre.android.annotations.Marker
import org.maplibre.android.annotations.MarkerOptions
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapLibreMapOptions
import org.maplibre.android.maps.MapView

private const val LAST_LATITUDE = "last_latitude"
private const val LAST_LONGITUDE = "last_longitude"

@Suppress("DEPRECATION")
class MainActivity : ComponentActivity() {
    private lateinit var mapView: MapView
    private lateinit var screen: ExplorerScreen
    private lateinit var tec: TecMap
    private lateinit var manager: LocationManager
    private lateinit var destinationIcon: Icon
    private lateinit var positionIcon: Icon
    private var map: MapLibreMap? = null
    private val locationFix = MutableStateFlow<Location?>(null)
    private val position get() = locationFix.value
    private var departurePermission: CompletableDeferred<Boolean>? = null
    private var destination: Destination? = null
    private var destinationMarker: Marker? = null
    private var positionMarker: Marker? = null
    private var tracking = false
    private var started = false
    private var follow = false
    private var followNeedsRecenter = false
    private var settingsPage: SettingsPage? = null
    private val journeyNotifications = JourneyNotifications(this)
    private val transition = AppTransition(this)
    private val settings by lazy { getSharedPreferences("journey_settings", MODE_PRIVATE) }
    private val alightingAlertsEnabled get() = settings.getBoolean("alighting_alerts", true)
    private val permissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        val departureRequest = departurePermission
        if (departureRequest != null) {
            departurePermission = null
            departureRequest.complete(hasLocationPermission())
            return@registerForActivityResult
        }
        if (hasLocationPermission()) {
            if (tec.isJourneyFollowActive) {
                JourneyLocationService.start(this)
                if (alightingAlertsEnabled) journeyNotifications.requestPermission()
            }
            startLocation()
        } else {
            follow = false
            showLocationStatus(R.string.location_denied, R.string.permission_settings)
        }
    }
    private val listener = object : LocationListener {
        override fun onLocationChanged(location: Location) {
            locationFix.value = location
            rememberPosition(location)
            screen.clearLocationStatus()
            renderPosition()
            updateJourneyLocation(location)
        }
        override fun onProviderEnabled(provider: String) { restartLocation() }
        override fun onProviderDisabled(provider: String) {
            if (!LocationManagerCompat.isLocationEnabled(manager)) {
                tec.clearJourneyLocation()
                showLocationStatus(R.string.location_disabled, R.string.location_settings)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ScheduleUpdateJob.schedule(this)
        AppUpdateJob.schedule(this)
        lifecycleScope.launch(Dispatchers.IO) { AppUpdates.cleanup(applicationContext) }
        val barStyle = SystemBarStyle.light(Color.TRANSPARENT, getColor(R.color.explorer_background))
        enableEdgeToEdge(statusBarStyle = barStyle, navigationBarStyle = barStyle)
        MapLibre.getInstance(this)
        val iconFactory = IconFactory.getInstance(this)
        destinationIcon = iconFactory.fromBitmap(requireNotNull(getDrawable(R.drawable.ic_destination_marker)).toBitmap())
        positionIcon = iconFactory.fromBitmap(requireNotNull(getDrawable(R.drawable.ic_position_marker)).toBitmap())
        manager = getSystemService(LocationManager::class.java)
        if (savedInstanceState?.containsKey("destination_lat") == true) {
            destination = Destination(savedInstanceState.getDouble("destination_lat"), savedInstanceState.getDouble("destination_lon"))
        }
        mapView = MapView(this, MapLibreMapOptions.createFromAttributes(this, null).textureMode(true))
        mapView.onCreate(savedInstanceState)
        screen = ExplorerScreen(
            this,
            mapView,
            onZoomIn = { map?.animateCamera(CameraUpdateFactory.zoomIn()) },
            onZoomOut = { map?.animateCamera(CameraUpdateFactory.zoomOut()) },
            onLocate = ::locate,
            onClear = ::clearDestination,
            onPlan = { openTecSearch(journey = true) },
            onLines = { openTecSearch(journey = false) },
            onNearby = { tec.showNearby() },
            onRetry = ::loadStyle,
            onLocationSettings = ::openLocationSettings,
            onTecToggle = { tec.toggle() },
            onTecSource = { tec.openSource() },
            onFavorites = { tec.showFavorites() },
            onSettings = ::showSettings,
            onTripClose = { tec.closeTripOrShowCourses() },
            onTripFit = {
                follow = false
                tec.fitTrip()
            },
            onTripStop = { tec.focusStop(it) },
            onJourneyOptions = { tec.closeJourneyMap() },
            onJourneyClose = { tec.closeJourneyMap(returnToOptions = false) },
            onJourneyFollow = { tec.toggleJourneyFollow() },
            onJourneyNext = { tec.advanceJourneyFollow() },
            onTripLayoutChanged = { tec.onTripLayoutChanged() },
        )
        tec = TecMap(
            this, screen, savedInstanceState?.getBoolean("tec_live") == true, savedInstanceState?.getString("tec_line"),
            savedInstanceState?.getString("tec_route_id"),
            savedInstanceState?.getString("tec_line_direction"),
            reloadMap = ::loadStyle,
            onJourneyMapChanged = ::renderDestination,
            onFollowLocation = { requestPermission ->
                if (hasLocationPermission()) {
                    JourneyLocationService.start(this)
                    if (requestPermission && alightingAlertsEnabled) journeyNotifications.requestPermission()
                }
                if (requestPermission || hasLocationPermission()) {
                    val current = position
                    current?.let(::updateJourneyLocation)
                    if (tec.isJourneyFollowActive) locate()
                }
            },
            onJourneyFollowEnded = { JourneyLocationService.stop(this) },
            onAlightingApproach = { alightingAlertsEnabled && journeyNotifications.showAlighting(it) },
            onClearAlightingAlert = journeyNotifications::clearAlighting,
            automaticJourneyProgress = { settings.getBoolean("automatic_progress", true) },
            currentPosition = ::currentOrigin,
            locateDeparture = ::locateDeparture,
            openLocationSettings = ::openLocationSettings,
            stopFollowingLocation = { follow = false },
            requestNotificationPermission = journeyNotifications::requestPermission,
        )
        JourneyAlertScheduler.scheduleAll(this)
        if (savedInstanceState == null) openJourneyAlert(intent)
        lifecycleScope.launch {
            JourneyLocationService.locations.collect(::updateJourneyLocation)
        }
        onBackPressedDispatcher.addCallback(this) {
            if (!tec.closeLineTimetable() && !tec.closeJourneyMap() &&
                !screen.collapseTecTrip() && !tec.closeTripOrShowCourses() && !screen.leaveMapFocus()
            ) {
                isEnabled = false
                onBackPressedDispatcher.onBackPressed()
                isEnabled = true
            }
        }
        setContentView(screen.root)
        screen.setMapFocus(savedInstanceState?.getBoolean("focused_map") == true)
        screen.showDestination(destination)
        savedInstanceState?.let(tec::restoreBrowsingState)
        if (savedInstanceState?.getBoolean("settings_open") == true) showSettings()
        mapView.addOnDidFailLoadingMapListener { screen.showMapState(ExplorerScreen.MapState.UNAVAILABLE) }
        mapView.getMapAsync { ready ->
            map = ready
            ready.uiSettings.isCompassEnabled = true
            ready.uiSettings.compassGravity = Gravity.BOTTOM or Gravity.START
            val density = resources.displayMetrics.density
            ready.uiSettings.setCompassMargins((12 * density).toInt(), 0, 0, (42 * density).toInt())
            if (savedInstanceState == null) {
                val (target, zoom) = initialCamera()
                ready.moveCamera(CameraUpdateFactory.newLatLngZoom(target, zoom))
            }
            ready.addOnMapLongClickListener { point ->
                if (tec.isJourneyMapOpen) return@addOnMapLongClickListener true
                destination = Destination(point.latitude, point.longitude)
                renderDestination()
                screen.showDestination(destination)
                true
            }
            ready.addOnCameraMoveStartedListener { reason ->
                if (reason == MapLibreMap.OnCameraMoveStartedListener.REASON_API_GESTURE) follow = false
            }
            tec.attach(ready)
            loadStyle()
        }
    }

    private fun loadStyle() {
        val ready = map ?: return
        screen.showMapState(ExplorerScreen.MapState.LOADING)
        tec.beforeStyleChange()
        val styleName = if (getPreferences(MODE_PRIVATE).getBoolean("detailed_map", false)) "liberty" else "positron"
        ready.setStyle("https://tiles.openfreemap.org/styles/$styleName") { style ->
            screen.showMapState(ExplorerScreen.MapState.READY)
            tec.styleLoaded(style)
            renderDestination()
            positionMarker?.let(ready::removeMarker)
            positionMarker = null
            renderPosition()
        }
    }
    private fun locate() {
        follow = true
        followNeedsRecenter = true
        if (!hasLocationPermission()) {
            if (locationPermissionNeedsSettings()) {
                openLocationSettings()
            } else {
                requestLocationPermission()
            }
        } else {
            startLocation()
            renderPosition()
        }
    }

    private fun locationPermissionNeedsSettings() =
        getPreferences(MODE_PRIVATE).getBoolean("asked_location", false) &&
            !shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_COARSE_LOCATION) &&
            !shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_FINE_LOCATION)

    private fun requestLocationPermission() {
        getPreferences(MODE_PRIVATE).edit().putBoolean("asked_location", true).apply()
        permissions.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
    }

    private suspend fun locateDeparture(): DepartureLocation {
        if (!hasLocationPermission()) {
            if (locationPermissionNeedsSettings()) {
                return DepartureLocation.Unavailable(R.string.location_denied, R.string.permission_settings)
            }
            val granted = departurePermission?.await() ?: CompletableDeferred<Boolean>().let { pending ->
                departurePermission = pending
                requestLocationPermission()
                pending.await()
            }
            if (!granted) return DepartureLocation.Unavailable(R.string.location_denied, R.string.permission_settings)
        }
        if (!LocationManagerCompat.isLocationEnabled(manager)) {
            return DepartureLocation.Unavailable(R.string.location_disabled, R.string.location_settings)
        }
        startLocation()
        val place = currentOrigin() ?: withTimeoutOrNull(15_000) {
            locationFix.first { currentOrigin() != null }
            currentOrigin()
        } ?: return DepartureLocation.Unavailable(R.string.location_unavailable)
        return if (place.point.nearServiceArea) DepartureLocation.Found(place)
            else DepartureLocation.Unavailable(R.string.tec_journey_position_outside)
    }

    private fun showLegalNotices() {
        val notices = resources.openRawResource(R.raw.legal_notices).bufferedReader().use { it.readText() }
            .replace("{APP_NAME}", getString(R.string.app_name))
        AlertDialog.Builder(this)
            .setTitle(R.string.tec_settings_legal)
            .setMessage(notices)
            .setNegativeButton(R.string.tec_close, null)
            .setNeutralButton(R.string.legal_open_licence) { _, _ ->
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(CC_BY_LICENCE))) }
            }
            .show()
    }

    private fun showSettings() {
        if (settingsPage?.isShowing == true) return
        val scheduleSettings = getSharedPreferences("tec_schedule", MODE_PRIVATE)
        settingsPage = SettingsPage(
            this, alightingAlertsEnabled, settings.getBoolean("automatic_progress", true),
            detailedMap = getPreferences(MODE_PRIVATE).getBoolean("detailed_map", false),
            mobileUpdates = scheduleSettings.getBoolean(ScheduleMobileData.ENABLED, false),
            mobileLimitMb = scheduleSettings.getInt(ScheduleMobileData.LIMIT_MB, ScheduleMobileData.DEFAULT_LIMIT_MB),
            onAlertsChanged = { enabled ->
                settings.edit().putBoolean("alighting_alerts", enabled).apply()
                if (enabled) journeyNotifications.requestPermission() else journeyNotifications.clearAlighting()
            },
            onAutomaticChanged = { enabled ->
                settings.edit().putBoolean("automatic_progress", enabled).apply()
                tec.resetAutomaticJourneyProgress()
            },
            onMobileUpdatesChanged = { enabled ->
                scheduleSettings.edit().putBoolean(ScheduleMobileData.ENABLED, enabled).apply()
                ScheduleUpdateJob.schedule(this)
            },
            onMobileLimitChanged = { limit ->
                scheduleSettings.edit().putInt(ScheduleMobileData.LIMIT_MB, limit).apply()
            },
            onDetailedMapChanged = { enabled ->
                getPreferences(MODE_PRIVATE).edit().putBoolean("detailed_map", enabled).apply()
                loadStyle()
            },
            onGps = { startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)) },
            onPermissions = { startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))) },
            onNotificationSettings = {
                startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
            },
            onDataInfo = tec::showDataInfo,
            onDataSource = tec::openSource,
            appAutoUpdate = AppUpdates.autoInstall(this),
            onAppAutoUpdateChanged = { enabled ->
                AppUpdates.preferences(this).edit().putBoolean(AppUpdates.AUTO, enabled).apply()
                AppUpdateJob.schedule(this)
            },
            onCheckAppUpdate = { checkAppUpdate(manual = true) },
            onLegal = ::showLegalNotices,
            onBackupExport = transition::export,
            onBackupImport = transition::chooseFile,
            onPredecessorImport = (transition::importFromPredecessor).takeIf { AppTransition.predecessorInstalled(this) },
        ).also { page ->
            page.setOnDismissListener { settingsPage = null }
            page.show()
        }
    }

    private fun updateJourneyLocation(location: Location) {
        if (SystemClock.elapsedRealtimeNanos() - location.elapsedRealtimeNanos in 0..30_000_000_000L) {
            val accuracy = if (location.hasAccuracy()) location.accuracy else Float.NaN
            val speed = location.speed.takeIf { location.hasSpeed() }
            tec.onJourneyLocation(
                TecPoint(location.latitude, location.longitude), accuracy,
                location.elapsedRealtimeNanos / 1_000_000, speed,
            )
        }
    }

    private fun openLocationSettings() {
        val intent = if (hasLocationPermission()) {
            Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
        } else {
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))
        }
        startActivity(intent)
    }

    private fun showLocationStatus(message: Int, settings: Int = 0) {
        screen.showLocationStatus(getString(message), settings)
    }

    /**
     * Opens the map where the user last was: Android's last known fix when location is allowed, else the last
     * position this app saw, else Namur.
     */
    @SuppressLint("MissingPermission")
    private fun initialCamera(): Pair<LatLng, Double> {
        val fix = if (hasLocationPermission()) runCatching {
            listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER)
                .filter { manager.allProviders.contains(it) }
                .mapNotNull { manager.getLastKnownLocation(it) }
                .maxByOrNull { it.elapsedRealtimeNanos }
        }.getOrNull() else null
        if (fix != null) return LatLng(fix.latitude, fix.longitude) to 15.0
        val saved = getPreferences(MODE_PRIVATE)
        if (saved.contains(LAST_LATITUDE) && saved.contains(LAST_LONGITUDE)) {
            return LatLng(saved.getFloat(LAST_LATITUDE, 0f).toDouble(), saved.getFloat(LAST_LONGITUDE, 0f).toDouble()) to 15.0
        }
        return LatLng(TecMap.NAMUR.latitude, TecMap.NAMUR.longitude) to 13.4
    }

    private var positionSavedAt = 0L

    private fun rememberPosition(location: Location) {
        val now = SystemClock.elapsedRealtime()
        if (positionSavedAt != 0L && now - positionSavedAt < 60_000) return
        positionSavedAt = now
        getPreferences(MODE_PRIVATE).edit()
            .putFloat(LAST_LATITUDE, location.latitude.toFloat())
            .putFloat(LAST_LONGITUDE, location.longitude.toFloat())
            .apply()
    }

    private var appUpdateDialog: AlertDialog? = null

    /** The release whose install waits for the "install unknown apps" permission the user was sent to grant. */
    private var appUpdateAwaitingPermission: AppRelease? = null

    /** Looks for a newer signed version on GitHub; [manual] also reports "up to date" and errors. */
    private fun checkAppUpdate(manual: Boolean) {
        lifecycleScope.launch {
            val result = withContext(Dispatchers.IO) { runCatching { AppUpdates.check() } }
            // Only the last version of the former app has a successor, offered once that version itself is up to date.
            val successor = if (result.getOrNull() == null) withContext(Dispatchers.IO) { AppTransition.successor() } else null
            AppUpdates.checked(this@MainActivity)
            if (isFinishing || appUpdateDialog?.isShowing == true) return@launch
            val release = result.getOrNull()
            when {
                successor != null && (manual || !AppUpdates.snoozed(this@MainActivity, successor)) -> offerSuccessor(successor)
                release != null && (manual || !AppUpdates.snoozed(this@MainActivity, release)) -> offerAppUpdate(release)
                !manual -> Unit
                result.isFailure -> appUpdateMessage(getString(R.string.app_update_check_failed))
                else -> appUpdateMessage(getString(R.string.app_update_none, BuildConfig.VERSION_NAME))
            }
        }
    }

    private fun appUpdateMessage(text: String) {
        appUpdateDialog = AlertDialog.Builder(this).setTitle(R.string.app_update_title)
            .setMessage(text).setPositiveButton(R.string.tec_close, null).show()
    }

    private fun offerAppUpdate(release: AppRelease) {
        val size = "%.1f".format(java.util.Locale.FRANCE, release.size / 1e6)
        val text = buildString {
            append(getString(R.string.app_update_message, BuildConfig.VERSION_NAME, release.versionName, size))
            if (release.notes.isNotBlank()) append("\n\n").append(release.notes)
        }
        appUpdateDialog = AlertDialog.Builder(this)
            .setTitle(getString(R.string.app_update_available_title, getString(R.string.app_name), release.versionName))
            .setMessage(text)
            .setPositiveButton(R.string.app_update_install) { _, _ -> startAppUpdate(release) }
            .setNegativeButton(R.string.tec_schedule_stale_later) { _, _ -> AppUpdates.snooze(this, release) }
            .show()
    }

    /** The app now continues under another application id: installs it, or opens it once installed. */
    private fun offerSuccessor(release: AppRelease) {
        val name = release.appName.ifBlank { getString(R.string.successor_new_app) }
        val current = getString(R.string.app_name)
        val installed = AppTransition.successorInstalled(this)
        val size = "%.0f".format(java.util.Locale.FRANCE, release.size / 1e6)
        appUpdateDialog = AlertDialog.Builder(this)
            .setTitle(getString(R.string.successor_title, current))
            .setMessage(
                if (installed) getString(R.string.successor_installed_text, name, current)
                else getString(R.string.successor_install_text, name, current, size)
            )
            .setPositiveButton(if (installed) R.string.successor_open else R.string.successor_install) { _, _ ->
                if (installed) AppTransition.openSuccessor(this) else startAppUpdate(release)
            }
            .setNegativeButton(R.string.tec_schedule_stale_later) { _, _ -> AppUpdates.snooze(this, release) }
            .show()
    }

    private fun startAppUpdate(release: AppRelease) {
        if (!AppUpdates.canInstall(this)) {
            appUpdateDialog = AlertDialog.Builder(this).setTitle(R.string.app_update_title)
                .setMessage(R.string.app_update_permission_text)
                .setPositiveButton(R.string.app_update_permission_open) { _, _ ->
                    runCatching { startActivity(AppUpdates.installPermissionIntent(this)) }
                        .onSuccess { appUpdateAwaitingPermission = release }
                }
                .setNegativeButton(R.string.tec_close, null).show()
            return
        }
        val label = TextView(this).apply { setText(R.string.app_update_downloading) }
        val bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply { max = 1000 }
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = (20 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad / 2, pad, 0)
            addView(label)
            addView(bar)
        }
        val progress = AlertDialog.Builder(this).setTitle(getString(R.string.app_update_available_title, release.appName.ifBlank { getString(R.string.app_name) }, release.versionName))
            .setView(box).setCancelable(false).show()
        appUpdateDialog = progress
        lifecycleScope.launch {
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    var shown = -1
                    val apk = AppUpdates.download(this@MainActivity, release) { done, total ->
                        val step = (1000 * done / total.coerceAtLeast(1)).toInt()
                        if (step / 5 != shown / 5) {
                            shown = step
                            runOnUiThread { bar.progress = step }
                        }
                    }
                    AppUpdates.install(this@MainActivity, apk, release.packageName)
                }
            }
            progress.dismiss()
            result.exceptionOrNull()?.let { error ->
                appUpdateMessage(getString(R.string.app_update_failed_text) + "\n\n" + error.message.orEmpty())
            }
        }
    }

    private fun hasLocationPermission() =
        checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    @SuppressLint("MissingPermission")
    private fun startLocation() {
        if (!started || !hasLocationPermission()) return
        if (!LocationManagerCompat.isLocationEnabled(manager)) {
            showLocationStatus(R.string.location_disabled, R.string.location_settings)
            return
        }
        if (tracking) return
        showLocationStatus(R.string.location_searching)
        try {
            val fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            val providers = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).filter {
                manager.allProviders.contains(it) && (it != LocationManager.GPS_PROVIDER || fine)
            }
            providers.forEach { provider ->
                manager.requestLocationUpdates(provider, 3000L, 5f, listener, mainLooper)
            }
            tracking = providers.isNotEmpty()
            if (!tracking) showLocationStatus(R.string.location_unavailable)
            providers.mapNotNull { manager.getLastKnownLocation(it) }
                .filter { SystemClock.elapsedRealtimeNanos() - it.elapsedRealtimeNanos in 0L..120_000_000_000L }
                .maxByOrNull { it.elapsedRealtimeNanos }?.let(listener::onLocationChanged)
        } catch (_: SecurityException) {
            stopLocation()
            showLocationStatus(R.string.location_permission_removed, R.string.permission_settings)
        } catch (_: IllegalArgumentException) {
            stopLocation()
            showLocationStatus(R.string.location_unavailable)
        }
    }
    private fun restartLocation() { stopLocation(); startLocation() }
    private fun stopLocation() { manager.removeUpdates(listener); tracking = false }
    private fun renderPosition() {
        val current = position ?: return
        val ready = map ?: return
        if (ready.style == null) return
        val point = LatLng(current.latitude, current.longitude)
        val marker = positionMarker
        if (marker == null) {
            positionMarker = ready.addMarker(MarkerOptions().position(point).icon(positionIcon).title(getString(R.string.my_location)))
        } else if (marker.position != point) {
            marker.position = point
        }
        if (follow && (followNeedsRecenter || ready.cameraPosition.target != point)) {
            val update = if (followNeedsRecenter) CameraUpdateFactory.newLatLngZoom(point, 14.0)
                else CameraUpdateFactory.newLatLng(point)
            followNeedsRecenter = false
            ready.animateCamera(update)
        }
    }
    private fun renderDestination() {
        val ready = map ?: return
        if (ready.style == null) return
        destinationMarker?.let(ready::removeMarker)
        destinationMarker = destination?.takeUnless { tec.isJourneyMapOpen }?.let {
            ready.addMarker(
                MarkerOptions().position(LatLng(it.latitude, it.longitude)).icon(destinationIcon)
                    .title(getString(R.string.destination_section))
            )
        }
    }

    private fun clearDestination() {
        destinationMarker?.let { map?.removeMarker(it) }
        destinationMarker = null
        destination = null
        screen.showDestination(null)
    }
    private fun currentOrigin() = position?.takeIf {
        hasLocationPermission() && LocationManagerCompat.isLocationEnabled(manager) &&
            SystemClock.elapsedRealtimeNanos() - it.elapsedRealtimeNanos in 0L..120_000_000_000L
    }?.let { JourneyPlace(getString(R.string.my_location), TecPoint(it.latitude, it.longitude)) }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        openJourneyAlert(intent)
    }

    /** A departure reminder was tapped: show its journey, calculated with live data, ready to be followed. */
    private fun openJourneyAlert(intent: Intent?) {
        val key = intent?.getStringExtra(EXTRA_JOURNEY_ALERT) ?: return
        intent.removeExtra(EXTRA_JOURNEY_ALERT)
        val alert = JourneyAlerts(this)[key] ?: return
        lifecycleScope.launch {
            val shown = withContext(Dispatchers.IO) { JourneyAlertScheduler.alertJourneyCache(this@MainActivity, key).load() }
            if (shown != null) return@launch tec.openJourney(shown.journey)
            val here = currentOrigin().takeIf { alert.fromCurrentLocation }
            tec.openSavedJourney(here?.let { alert.journey.copy(from = it) } ?: alert.journey)
        }
    }

    private fun openTecSearch(journey: Boolean) {
        val pin = destination?.let {
            JourneyPlace(getString(R.string.tec_journey_pin), TecPoint(it.latitude, it.longitude))
        }
        tec.showSearch(journey = journey, position = currentOrigin(), pin = pin)
    }
    override fun onStart() { super.onStart(); started = true; mapView.onStart(); if (hasLocationPermission()) startLocation() }
    override fun onResume() {
        super.onResume()
        mapView.onResume()
        tec.start()
        AppUpdates.foreground = true
        val awaiting = appUpdateAwaitingPermission
        appUpdateAwaitingPermission = null
        when {
            // Back from the permission screen: carry on with the install the user already asked for.
            awaiting != null && AppUpdates.canInstall(this) && appUpdateDialog?.isShowing != true -> startAppUpdate(awaiting)
            AppUpdates.shouldCheck(this) -> checkAppUpdate(manual = false)
        }
        transition.offerOnce()
        if (tec.isJourneyFollowActive && hasLocationPermission()) JourneyLocationService.start(this)
        if (hasLocationPermission()) startLocation()
    }
    override fun onPause() {
        AppUpdates.foreground = false
        tec.stop()
        mapView.onPause()
        super.onPause()
    }
    override fun onStop() { started = false; stopLocation(); mapView.onStop(); super.onStop() }
    override fun onDestroy() {
        settingsPage?.dismiss()
        transition.close()
        JourneyLocationService.stop(this)
        tec.close()
        mapView.onDestroy()
        super.onDestroy()
    }
    override fun onLowMemory() { super.onLowMemory(); mapView.onLowMemory() }
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        mapView.onSaveInstanceState(outState)
        tec.saveBrowsingState(outState)
        outState.putBoolean("settings_open", settingsPage?.isShowing == true)
        outState.putBoolean("focused_map", screen.isMapFocused)
        outState.putBoolean("tec_live", tec.enabled)
        outState.putString("tec_line", tec.lineFilter)
        outState.putString("tec_route_id", tec.routeFilter)
        outState.putString("tec_line_direction", tec.lineCourseDirection)
        destination?.let { outState.putDouble("destination_lat", it.latitude); outState.putDouble("destination_lon", it.longitude) }
    }
}

private const val CC_BY_LICENCE = "https://creativecommons.org/licenses/by/4.0/deed.fr"
