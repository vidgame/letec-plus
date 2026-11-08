package be.letecplus

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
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
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.location.LocationManagerCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.maplibre.android.MapLibre
import org.maplibre.android.annotations.Marker
import org.maplibre.android.annotations.MarkerOptions
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import java.util.Locale

@Suppress("DEPRECATION")
class MainActivity : ComponentActivity() {
    private lateinit var mapView: MapView
    private lateinit var status: TextView
    private lateinit var destinationLabel: TextView
    private lateinit var navigate: Button
    private lateinit var manager: LocationManager
    private var map: MapLibreMap? = null
    private var position: Location? = null
    private var destination: Destination? = null
    private var destinationMarker: Marker? = null
    private var positionMarker: Marker? = null
    private var tracking = false
    private var started = false
    private var follow = false
    private var mapFailed = false
    private val permissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (hasLocationPermission()) startLocation() else {
            follow = false
            status.text = "Localisation refusée. La carte reste disponible. Autorisez-la dans les réglages pour utiliser le GPS."
        }
    }
    private val listener = object : LocationListener {
        override fun onLocationChanged(location: Location) {
            position = location
            status.text = String.format(Locale.FRANCE, "Position reçue · précision ± %.0f m", location.accuracy)
            renderPosition()
        }
        override fun onProviderEnabled(provider: String) { restartLocation() }
        override fun onProviderDisabled(provider: String) {
            if (!LocationManagerCompat.isLocationEnabled(manager)) status.text = "Localisation désactivée. Activez-la dans les réglages."
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        MapLibre.getInstance(this)
        manager = getSystemService(LocationManager::class.java)
        if (savedInstanceState?.containsKey("destination_lat") == true) {
            destination = Destination(savedInstanceState.getDouble("destination_lat"), savedInstanceState.getDouble("destination_lon"))
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(246, 248, 245))
            setPadding(dp(16), dp(8), dp(16), dp(8))
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.setPadding(dp(16) + bars.left, dp(8) + bars.top, dp(16) + bars.right, dp(8) + bars.bottom)
            insets
        }
        root.addView(label("letec+", 30).apply { setTextColor(Color.rgb(18, 107, 80)) })
        root.addView(label("Votre prochain départ commence ici.", 16))
        root.addView(label("EXPLORER  ·  Carte & mobilité", 12).apply { setPadding(0, dp(16), 0, dp(8)) })
        mapView = MapView(this)
        mapView.onCreate(savedInstanceState)
        root.addView(mapView, LinearLayout.LayoutParams(-1, 0, 1f))
        val zoom = LinearLayout(this)
        zoom.addView(button("−", "Zoom arrière") { map?.animateCamera(CameraUpdateFactory.zoomOut()) }, LinearLayout.LayoutParams(0, -2, 1f))
        zoom.addView(button("+", "Zoom avant") { map?.animateCamera(CameraUpdateFactory.zoomIn()) }, LinearLayout.LayoutParams(0, -2, 1f))
        zoom.addView(button("Ma position") { locate() }, LinearLayout.LayoutParams(0, -2, 2f))
        root.addView(zoom)
        status = label("Carte disponible sans GPS. Touchez « Ma position » pour vous localiser.", 14)
        root.addView(status)
        destinationLabel = label("Où allez-vous ?\nAppuyez longuement sur la carte pour choisir une destination.", 16)
        destinationLabel.setPadding(0, dp(12), 0, dp(8))
        root.addView(destinationLabel)
        navigate = button("Ouvrir le guidage") { openNavigation() }
        root.addView(navigate)
        val actions = LinearLayout(this)
        actions.addView(button("Effacer") {
            destinationMarker?.let { map?.removeMarker(it) }
            destinationMarker = null
            destination = null
            updateDestination()
        }, LinearLayout.LayoutParams(0, -2, 1f))
        actions.addView(button("Réglages GPS") { startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)) }, LinearLayout.LayoutParams(0, -2, 1f))
        actions.addView(button("Réessayer carte") { loadStyle() }, LinearLayout.LayoutParams(0, -2, 1f))
        root.addView(actions)
        setContentView(root)
        updateDestination()
        mapView.addOnDidFailLoadingMapListener {
            mapFailed = true
            status.text = "Carte indisponible. Vérifiez Internet puis touchez « Réessayer carte »."
        }
        mapView.getMapAsync { ready ->
            map = ready
            ready.uiSettings.isCompassEnabled = true
            if (savedInstanceState == null) ready.moveCamera(CameraUpdateFactory.newLatLngZoom(LatLng(50.4669, 4.8675), 12.0))
            ready.addOnMapLongClickListener { point ->
                destination = Destination(point.latitude, point.longitude)
                renderDestination()
                updateDestination()
                true
            }
            ready.addOnCameraMoveStartedListener { reason ->
                if (reason == MapLibreMap.OnCameraMoveStartedListener.REASON_API_GESTURE) follow = false
            }
            loadStyle()
        }
    }

    private fun loadStyle() {
        map?.setStyle("https://tiles.openfreemap.org/styles/liberty") {
            if (mapFailed) status.text = "Carte chargée. Appuyez longuement pour choisir une destination."
            mapFailed = false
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
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
            } else {
                getPreferences(MODE_PRIVATE).edit().putBoolean("asked_location", true).apply()
                permissions.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
            }
        } else {
            startLocation()
            renderPosition()
        }
    }
    private fun hasLocationPermission() =
        checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    @SuppressLint("MissingPermission")
    private fun startLocation() {
        if (!started || !hasLocationPermission()) return
        if (!LocationManagerCompat.isLocationEnabled(manager)) {
            status.text = "Localisation désactivée. Activez-la dans les réglages GPS."
            return
        }
        if (tracking) return
        status.text = "Recherche de votre position…"
        try {
            val fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            val providers = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).filter {
                manager.allProviders.contains(it) && (it != LocationManager.GPS_PROVIDER || fine)
            }
            providers.forEach { provider ->
                manager.requestLocationUpdates(provider, 3000L, 5f, listener, mainLooper)
            }
            tracking = providers.isNotEmpty()
            if (!tracking) status.text = "Aucun fournisseur de position disponible sur cet appareil."
            providers.mapNotNull { manager.getLastKnownLocation(it) }
                .filter { SystemClock.elapsedRealtimeNanos() - it.elapsedRealtimeNanos in 0L..120_000_000_000L }
                .maxByOrNull { it.elapsedRealtimeNanos }?.let(listener::onLocationChanged)
        } catch (_: SecurityException) {
            stopLocation()
            status.text = "Autorisation de localisation retirée. Touchez « Ma position »."
        } catch (_: IllegalArgumentException) {
            stopLocation()
            status.text = "GPS indisponible sur cet appareil."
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
        positionMarker = ready.addMarker(MarkerOptions().position(point).title("Ma position"))
        if (follow) ready.animateCamera(CameraUpdateFactory.newLatLngZoom(point, 16.0))
    }
    private fun renderDestination() {
        val ready = map ?: return
        if (ready.style == null) return
        destinationMarker?.let(ready::removeMarker)
        destinationMarker = destination?.let {
            ready.addMarker(MarkerOptions().position(LatLng(it.latitude, it.longitude)).title("Destination"))
        }
    }
    private fun updateDestination() {
        navigate.isEnabled = destination != null
        destinationLabel.text = destination?.let { "Destination choisie\n${it.coordinates()}" }
            ?: "Où allez-vous ?\nAppuyez longuement sur la carte pour choisir une destination."
    }
    private fun openNavigation() {
        val selected = destination ?: return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(selected.navigationUri())))
        } catch (_: ActivityNotFoundException) {
            status.text = "Installez une application de navigation compatible pour ouvrir le guidage."
        }
    }
    private fun label(value: String, size: Int) = TextView(this).apply {
        text = value; textSize = size.toFloat(); setTextColor(Color.rgb(28, 44, 38))
    }
    private fun button(value: String, description: String = value, action: () -> Unit) = Button(this).apply {
        text = value; contentDescription = description; isAllCaps = false
        minHeight = dp(48); gravity = Gravity.CENTER; setOnClickListener { action() }
    }
    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    override fun onStart() { super.onStart(); started = true; mapView.onStart(); if (hasLocationPermission()) startLocation() }
    override fun onResume() { super.onResume(); mapView.onResume(); if (hasLocationPermission()) startLocation() }
    override fun onPause() { mapView.onPause(); super.onPause() }
    override fun onStop() { started = false; stopLocation(); mapView.onStop(); super.onStop() }
    override fun onDestroy() { mapView.onDestroy(); super.onDestroy() }
    override fun onLowMemory() { super.onLowMemory(); mapView.onLowMemory() }
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        mapView.onSaveInstanceState(outState)
        destination?.let { outState.putDouble("destination_lat", it.latitude); outState.putDouble("destination_lon", it.longitude) }
    }
}
