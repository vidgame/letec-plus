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
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.graphics.drawable.toBitmap
import androidx.core.location.LocationManagerCompat
import be.letecplus.tec.JourneyPlace
import be.letecplus.tec.TecPoint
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

@Suppress("DEPRECATION")
class MainActivity : ComponentActivity() {
    private lateinit var mapView: MapView
    private lateinit var screen: ExplorerScreen
    private lateinit var tec: TecMap
    private lateinit var manager: LocationManager
    private lateinit var destinationIcon: Icon
    private lateinit var positionIcon: Icon
    private var map: MapLibreMap? = null
    private var position: Location? = null
    private var destination: Destination? = null
    private var destinationMarker: Marker? = null
    private var positionMarker: Marker? = null
    private var tracking = false
    private var started = false
    private var follow = false
    private val permissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (hasLocationPermission()) startLocation() else {
            follow = false
            showLocationStatus(R.string.location_denied, R.string.permission_settings)
        }
    }
    private val listener = object : LocationListener {
        override fun onLocationChanged(location: Location) {
            position = location
            screen.clearLocationStatus()
            renderPosition()
            if (SystemClock.elapsedRealtimeNanos() - location.elapsedRealtimeNanos in 0..30_000_000_000L) {
                tec.onJourneyLocation(TecPoint(location.latitude, location.longitude), location.accuracy)
            }
        }
        override fun onProviderEnabled(provider: String) { restartLocation() }
        override fun onProviderDisabled(provider: String) {
            if (!LocationManagerCompat.isLocationEnabled(manager)) {
                showLocationStatus(R.string.location_disabled, R.string.location_settings)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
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
            onRetry = ::loadStyle,
            onLocationSettings = ::openLocationSettings,
            onTecToggle = { tec.toggle() },
            onTecLineSearch = { openTecSearch(journey = false) },
            onTecSource = { tec.openSource() },
            onTecInfo = { tec.showDataInfo() },
            onTripClose = { tec.closeTripOrShowCourses() },
            onTripFit = {
                follow = false
                tec.fitTrip()
            },
            onTripStop = { tec.focusStop(it) },
            onJourneyOptions = { tec.closeJourneyMap() },
            onJourneyFollow = { tec.toggleJourneyFollow() },
            onJourneyNext = { tec.advanceJourneyFollow() },
            onTripLayoutChanged = { tec.onTripLayoutChanged() },
        )
        tec = TecMap(
            this, screen, savedInstanceState?.getBoolean("tec_live") == true, savedInstanceState?.getString("tec_line"),
            savedInstanceState?.getString("tec_route_id"),
            reloadMap = ::loadStyle,
            onJourneyMapChanged = ::renderDestination,
            onFollowLocation = ::locate,
        ) { follow = false }
        onBackPressedDispatcher.addCallback(this) {
            if (!tec.closeJourneyMap() && !screen.collapseTecTrip() && !tec.closeTripOrShowCourses()) {
                isEnabled = false
                onBackPressedDispatcher.onBackPressed()
                isEnabled = true
            }
        }
        setContentView(screen.root)
        screen.showDestination(destination)
        mapView.addOnDidFailLoadingMapListener { screen.showMapState(ExplorerScreen.MapState.UNAVAILABLE) }
        mapView.getMapAsync { ready ->
            map = ready
            ready.uiSettings.isCompassEnabled = true
            if (savedInstanceState == null) ready.moveCamera(CameraUpdateFactory.newLatLngZoom(LatLng(50.4669, 4.8675), 12.0))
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
        ready.setStyle("https://tiles.openfreemap.org/styles/liberty") { style ->
            screen.showMapState(ExplorerScreen.MapState.READY)
            tec.styleLoaded(style)
            renderDestination()
            renderPosition()
        }
    }
    private fun locate() {
        follow = true
        if (!hasLocationPermission()) {
            if (getPreferences(MODE_PRIVATE).getBoolean("asked_location", false) &&
                !shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_COARSE_LOCATION) &&
                !shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_FINE_LOCATION)) {
                openLocationSettings()
            } else {
                getPreferences(MODE_PRIVATE).edit().putBoolean("asked_location", true).apply()
                permissions.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
            }
        } else {
            startLocation()
            renderPosition()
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
        positionMarker?.let(ready::removeMarker)
        val point = LatLng(current.latitude, current.longitude)
        positionMarker = ready.addMarker(MarkerOptions().position(point).icon(positionIcon).title(getString(R.string.my_location)))
        if (follow) ready.animateCamera(CameraUpdateFactory.newLatLngZoom(point, 14.0))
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
    private fun openTecSearch(journey: Boolean) {
        val origin = position?.takeIf {
            hasLocationPermission() && SystemClock.elapsedRealtimeNanos() - it.elapsedRealtimeNanos <= 120_000_000_000L
        }?.let { JourneyPlace(getString(R.string.my_location), TecPoint(it.latitude, it.longitude)) }
        val pin = destination?.let {
            JourneyPlace(getString(R.string.tec_journey_pin), TecPoint(it.latitude, it.longitude))
        }
        tec.showSearch(journey, origin, pin)
    }
    override fun onStart() { super.onStart(); started = true; mapView.onStart(); if (hasLocationPermission()) startLocation() }
    override fun onResume() {
        super.onResume()
        mapView.onResume()
        tec.start()
        if (hasLocationPermission()) startLocation()
    }
    override fun onPause() {
        tec.stop()
        mapView.onPause()
        super.onPause()
    }
    override fun onStop() { started = false; stopLocation(); mapView.onStop(); super.onStop() }
    override fun onDestroy() {
        tec.close()
        mapView.onDestroy()
        super.onDestroy()
    }
    override fun onLowMemory() { super.onLowMemory(); mapView.onLowMemory() }
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        mapView.onSaveInstanceState(outState)
        outState.putBoolean("tec_live", tec.enabled)
        outState.putString("tec_line", tec.lineFilter)
        outState.putString("tec_route_id", tec.routeFilter)
        destination?.let { outState.putDouble("destination_lat", it.latitude); outState.putDouble("destination_lon", it.longitude) }
    }
}
