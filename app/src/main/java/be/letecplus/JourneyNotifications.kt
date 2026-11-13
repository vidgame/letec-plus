package be.letecplus

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts

internal class JourneyNotifications(private val activity: ComponentActivity) {
    private val manager get() = activity.getSystemService(NotificationManager::class.java)
    private var requestingPermission = false
    private val permission = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        requestingPermission = false
    }

    fun requestPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || requestingPermission || hasPermission()) return
        requestingPermission = true
        permission.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    @SuppressLint("MissingPermission")
    fun showAlighting(stopName: String): Boolean {
        if (!hasPermission() || !manager.areNotificationsEnabled()) return false
        manager.createNotificationChannel(NotificationChannel(
            CHANNEL_ID,
            activity.getString(R.string.tec_follow_notification_channel),
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            enableVibration(true)
            setShowBadge(false)
        })
        if (manager.getNotificationChannel(CHANNEL_ID)?.importance == NotificationManager.IMPORTANCE_NONE) return false
        val title = activity.getString(R.string.tec_follow_notification_title)
        val publicNotification = Notification.Builder(activity, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_journey_alight)
            .setContentTitle(title)
            .build()
        val notification = Notification.Builder(activity, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_journey_alight)
            .setContentTitle(title)
            .setContentText(stopName)
            .setStyle(Notification.BigTextStyle().bigText(stopName))
            .setCategory(Notification.CATEGORY_NAVIGATION)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(publicNotification)
            .setContentIntent(journeyContentIntent(activity))
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setTimeoutAfter(180_000)
            .build()
        manager.notify(ALIGHTING_ID, notification)
        return true
    }

    fun clearAlighting() = manager.cancel(ALIGHTING_ID)

    private fun hasPermission() = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
        activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private companion object {
        const val CHANNEL_ID = "journey_alighting"
        const val ALIGHTING_ID = 1
    }
}

internal fun journeyContentIntent(context: Context): PendingIntent = PendingIntent.getActivity(
    context, 0,
    Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
    PendingIntent.FLAG_IMMUTABLE,
)
