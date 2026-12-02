package be.letecplus

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.util.Log
import androidx.core.location.LocationManagerCompat
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow

internal class JourneyLocationService : Service() {
    private val manager by lazy { getSystemService(LocationManager::class.java) }
    private var tracking = false
    private val listener = object : LocationListener {
        override fun onLocationChanged(location: Location) {
            locationUpdates.tryEmit(location)
        }

        override fun onProviderEnabled(provider: String) = Unit
        override fun onProviderDisabled(provider: String) = Unit
        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (tracking) return START_NOT_STICKY
        // startForegroundService() requires startForeground() even when the service stops at once: Android 8.0
        // kills the app otherwise. A permission withdrawn since start() is therefore checked only afterwards.
        try {
            val notification = trackingNotification()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(TRACKING_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
            } else {
                startForeground(TRACKING_ID, notification)
            }
            tracking = hasLocationPermission(this) && requestLocations()
            if (!tracking) stopSelf()
        } catch (error: SecurityException) {
            Log.w(TAG, "Impossible de démarrer le suivi de position", error)
            stopSelf()
        } catch (error: IllegalStateException) {
            Log.w(TAG, "Impossible de démarrer le suivi de position", error)
            stopSelf()
        }
        return START_NOT_STICKY
    }

    @SuppressLint("MissingPermission")
    private fun requestLocations(): Boolean {
        val fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val providers = manager.allProviders
        val requested = buildList {
            if (fine && LocationManager.GPS_PROVIDER in providers) add(LocationManager.GPS_PROVIDER)
            if (LocationManager.NETWORK_PROVIDER in providers) add(LocationManager.NETWORK_PROVIDER)
        }
        for (provider in requested) {
            manager.requestLocationUpdates(provider, 3_000L, 0f, listener, mainLooper)
        }
        return requested.isNotEmpty()
    }

    private fun trackingNotification(): Notification {
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel(
            TRACKING_CHANNEL,
            getString(R.string.tec_follow_tracking_channel),
            NotificationManager.IMPORTANCE_LOW,
        ).apply { setShowBadge(false) })
        return Notification.Builder(this, TRACKING_CHANNEL)
            .setSmallIcon(R.drawable.ic_explorer_locate)
            .setContentTitle(getString(R.string.tec_follow_tracking_title))
            .setContentIntent(journeyContentIntent(this))
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        manager.removeUpdates(listener)
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    companion object {
        private const val TAG = "JourneyLocationService"
        private const val TRACKING_CHANNEL = "journey_tracking"
        private const val TRACKING_ID = 2
        private val locationUpdates = MutableSharedFlow<Location>(extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)
        val locations = locationUpdates.asSharedFlow()

        fun start(context: Context): Boolean {
            if (!hasLocationPermission(context) ||
                !LocationManagerCompat.isLocationEnabled(context.getSystemService(LocationManager::class.java))) return false
            return try {
                context.startForegroundService(Intent(context, JourneyLocationService::class.java)) != null
            } catch (error: SecurityException) {
                Log.w(TAG, "Impossible de démarrer le suivi de position", error)
                false
            } catch (error: IllegalStateException) {
                Log.w(TAG, "Impossible de démarrer le suivi de position", error)
                false
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, JourneyLocationService::class.java))
        }

        private fun hasLocationPermission(context: Context) =
            context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
    }
}
