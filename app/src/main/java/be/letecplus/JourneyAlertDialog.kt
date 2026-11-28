package be.letecplus

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.app.NotificationManager
import android.app.TimePickerDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.core.view.ViewCompat
import be.letecplus.tec.FavoriteJourney
import be.letecplus.tec.JourneyAlert
import be.letecplus.tec.JourneyAlertStatus
import be.letecplus.tec.JourneyAlerts
import be.letecplus.tec.nextTrigger
import be.letecplus.tec.tecZone
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalTime
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale

internal val alertHour: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")
private val alertDay: DateTimeFormatter = DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.FRENCH)
private val weekdays = setOf(DayOfWeek.MONDAY, DayOfWeek.TUESDAY, DayOfWeek.WEDNESDAY, DayOfWeek.THURSDAY, DayOfWeek.FRIDAY)

/** Short description shown under a favourite journey, e.g. "Rappel à 07:45 · en semaine". */
internal fun Activity.journeyAlertLabel(alert: JourneyAlert?): String {
    alert ?: return ""
    val time = alertHour.format(alert.time)
    return when {
        !alert.enabled -> getString(R.string.journey_alert_summary_paused, time)
        !alert.repeats -> getString(R.string.journey_alert_summary_once, time)
        alert.days.size == 7 -> getString(R.string.journey_alert_summary_daily, time)
        alert.days == weekdays -> getString(R.string.journey_alert_summary_weekdays, time)
        else -> getString(R.string.journey_alert_summary_days, time,
            alert.days.sorted().joinToString(", ") { it.getDisplayName(TextStyle.SHORT, Locale.FRENCH) })
    }
}

internal fun showJourneyAlertDialog(
    activity: Activity,
    journey: FavoriteJourney,
    requestNotificationPermission: () -> Unit,
    changed: () -> Unit,
) = JourneyAlertPage(activity, journey, requestNotificationPermission, changed).show()

/** Removes the reminder tied to a favourite journey that is no longer saved. */
internal fun forgetJourneyAlert(activity: Activity, journey: FavoriteJourney) {
    JourneyAlerts(activity).remove(journey.key)
    JourneyAlertScheduler.cancel(activity, journey.key)
}

private class JourneyAlertPage(
    private val activity: Activity,
    private val journey: FavoriteJourney,
    private val requestNotificationPermission: () -> Unit,
    private val changed: () -> Unit,
) : Dialog(activity, R.style.AppTheme) {
    private val ui = TransitUi(activity)
    private val alerts = JourneyAlerts(activity)
    private val existing = alerts[journey.key]
    private val danger = activity.getColor(R.color.trip_very_late)
    private val warn = activity.getColor(R.color.trip_late)
    private var time = existing?.time ?: LocalTime.of(7, 30)
    private val days = (existing?.takeIf { it.enabled || it.repeats }?.days ?: weekdays).toMutableSet()

    private var fromHere = existing?.fromCurrentLocation
        ?: (journey.from.stop == null && journey.from.name == activity.getString(R.string.tec_favorite_saved_position))
    private val hereSwitch = Switch(activity).apply {
        isChecked = fromHere
        setOnCheckedChangeListener { _, checked ->
            fromHere = checked
            render()
        }
    }
    private val hereWarning by lazy {
        warning(R.string.journey_alert_here_permission) {
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${activity.packageName}"))
        }
    }
    private val clock = ui.text("", 56, ui.ink, bold = true).apply { gravity = Gravity.CENTER }
    private val dayButtons = DayOfWeek.entries.associateWith(::dayButton)
    private val presets = mutableListOf<Pair<TextView, () -> Boolean>>()
    private val schedule = ui.text("", 14, ui.muted).apply { gravity = Gravity.CENTER_HORIZONTAL }
    private val lastRun = ui.text("", 13, ui.muted).apply {
        gravity = Gravity.CENTER_HORIZONTAL
        setLineSpacing(0f, 1.15f)
    }

    init {
        setTitle(R.string.journey_alert_dialog_title)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val title = ui.text(activity.getString(R.string.journey_alert_dialog_title), 25, ui.ink, bold = true)
        val body = ui.column().apply {
            setPadding(ui.dp(16), ui.dp(8), ui.dp(16), ui.dp(24))
            addView(routeCard(), ui.block())
            addView(hereCard(), ui.block(10))
            addView(hereWarning, ui.block(10))
            addView(sectionTitle(R.string.journey_alert_when), ui.block(22))
            addView(timeCard(), ui.block(8))
            addView(sectionTitle(R.string.journey_alert_days), ui.block(22))
            addView(daysCard(), ui.block(8))
            warnings().forEach { addView(it, ui.block(12)) }
            addView(sectionTitle(R.string.journey_alert_content), ui.block(22))
            addView(contentCard(), ui.block(8))
            addView(offlineNote(), ui.block(12))
        }
        val page = ui.column().apply {
            setBackgroundColor(ui.paper)
            addView(ui.pageHeader(title, ::dismiss))
            addView(ScrollView(activity).apply { addView(body) }, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
            addView(ui.rule(), MATCH_PARENT, ui.dp(1))
            addView(actionBar())
        }
        fitTransitPage(page)
        render()
    }

    // Back from the Android settings: the location permission may have changed.
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) render()
    }

    // Sections

    private fun routeCard() = card().apply {
        setPadding(ui.dp(16), ui.dp(14), ui.dp(16), ui.dp(14))
        addView(place(R.drawable.ic_journey_board, R.string.journey_alert_from, journey.from.name))
        addView(View(activity).apply { background = ui.shape(ui.line, 1) },
            LinearLayout.LayoutParams(ui.dp(2), ui.dp(14)).apply {
                marginStart = ui.dp(15); topMargin = ui.dp(4); bottomMargin = ui.dp(4)
            })
        addView(place(R.drawable.ic_journey_alight, R.string.journey_alert_to, journey.to.name))
    }

    private fun hereCard() = card().apply {
        setPadding(ui.dp(16), ui.dp(12), ui.dp(12), ui.dp(12))
        addView(ui.row().apply {
            addView(ui.icon(R.drawable.ic_explorer_locate, ui.primary).apply { background = ui.shape(ui.lime, 16) },
                ui.dp(32), ui.dp(32))
            addView(ui.column().apply {
                addView(ui.text(activity.getString(R.string.journey_alert_here_title), 15, ui.ink, bold = true))
                addView(ui.text(activity.getString(R.string.journey_alert_here_detail), 13, ui.muted).apply {
                    setLineSpacing(0f, 1.15f)
                }, ui.block(4))
            }, ui.grow().apply { marginStart = ui.dp(12); marginEnd = ui.dp(8) })
            addView(hereSwitch)
            transitAction(activity.getString(R.string.journey_alert_here_title)) { hereSwitch.toggle() }
        })
    }

    private fun backgroundLocationAllowed() = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
        activity.checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun place(@DrawableRes icon: Int, @StringRes label: Int, name: String) = ui.row().apply {
        addView(ui.icon(icon, ui.primary).apply { background = ui.shape(ui.lime, 16) }, ui.dp(32), ui.dp(32))
        addView(ui.column().apply {
            addView(ui.text(activity.getString(label), 12, ui.muted))
            addView(ui.text(name, 16, ui.ink, bold = true).apply { maxLines = 2 }, ui.block(3))
        }, ui.grow().apply { marginStart = ui.dp(12) })
    }

    private fun timeCard() = card().apply {
        setPadding(ui.dp(16), ui.dp(18), ui.dp(16), ui.dp(16))
        addView(ui.row().apply {
            gravity = Gravity.CENTER
            addView(stepButton("−5", R.string.journey_alert_minus) { shift(-5) }, ui.dp(52), ui.dp(52))
            addView(clock.apply {
                background = ui.ripple(ui.white, 16)
                setPadding(ui.dp(12), ui.dp(6), ui.dp(12), ui.dp(6))
                transitAction(activity.getString(R.string.journey_alert_pick_time)) { pickTime() }
            }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply {
                marginStart = ui.dp(8); marginEnd = ui.dp(8)
            })
            addView(stepButton("+5", R.string.journey_alert_plus) { shift(5) }, ui.dp(52), ui.dp(52))
        }, MATCH_PARENT, WRAP_CONTENT)
        addView(ui.text(activity.getString(R.string.journey_alert_tap_time), 13, ui.muted).apply {
            gravity = Gravity.CENTER_HORIZONTAL
        }, ui.block(6))
    }

    private fun daysCard() = card().apply {
        setPadding(ui.dp(12), ui.dp(16), ui.dp(12), ui.dp(14))
        addView(ui.row().apply {
            dayButtons.values.forEach { button ->
                addView(button, LinearLayout.LayoutParams(0, ui.dp(44), 1f).apply {
                    marginStart = ui.dp(3); marginEnd = ui.dp(3)
                })
            }
        }, MATCH_PARENT, WRAP_CONTENT)
        addView(ui.row().apply {
            gravity = Gravity.CENTER
            addView(preset(R.string.journey_alert_preset_weekdays, { days == weekdays }) { setDays(weekdays) })
            addView(preset(R.string.journey_alert_preset_daily, { days.size == 7 }) { setDays(DayOfWeek.entries.toSet()) },
                LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = ui.dp(8) })
            addView(preset(R.string.journey_alert_preset_once, { days.isEmpty() }) { setDays(emptySet()) },
                LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = ui.dp(8) })
        }, ui.block(14))
        addView(ui.rule(), LinearLayout.LayoutParams(MATCH_PARENT, ui.dp(1)).apply { topMargin = ui.dp(14) })
        addView(schedule, ui.block(12))
        addView(lastRun, ui.block(6))
    }

    private fun contentCard() = card().apply {
        setPadding(ui.dp(16), ui.dp(4), ui.dp(16), ui.dp(4))
        listOf(
            R.drawable.ic_journey_board to R.string.journey_alert_content_stop,
            R.drawable.ic_transit_vehicles to R.string.journey_alert_content_line,
            R.drawable.ic_journey_clock to R.string.journey_alert_content_live,
            R.drawable.ic_refresh_departures to R.string.journey_alert_content_delay,
            R.drawable.ic_journey_alight to R.string.journey_alert_content_arrival,
        ).forEachIndexed { index, (icon, text) ->
            if (index > 0) addView(ui.rule(), MATCH_PARENT, ui.dp(1))
            addView(ui.row().apply {
                setPadding(0, ui.dp(10), 0, ui.dp(10))
                addView(ui.icon(icon, ui.primary).apply { background = ui.shape(ui.lime, 10) }, ui.dp(34), ui.dp(34))
                addView(ui.text(activity.getString(text), 15, ui.ink), ui.grow().apply { marginStart = ui.dp(12) })
            })
        }
    }

    private fun offlineNote() = ui.row().apply {
        background = ui.shape(ui.soft, 14)
        setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(12))
        addView(ui.icon(R.drawable.ic_refresh_departures, ui.muted), ui.dp(20), ui.dp(20))
        addView(ui.text(activity.getString(R.string.journey_alert_offline), 13, ui.muted).apply {
            setLineSpacing(0f, 1.15f)
        }, ui.grow().apply { marginStart = ui.dp(10) })
    }

    private fun warnings() = buildList {
        if (!activity.getSystemService(NotificationManager::class.java).areNotificationsEnabled()) {
            add(warning(R.string.journey_alert_notifications_off) {
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
            })
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !JourneyAlertScheduler.canScheduleExact(activity)) {
            add(warning(R.string.journey_alert_exact) {
                Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${activity.packageName}"))
            })
        }
        if (!activity.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(activity.packageName)) {
            add(warning(R.string.journey_alert_battery) {
                @SuppressLint("BatteryLife")
                val request = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${activity.packageName}"))
                request
            })
        }
    }

    private fun lastRunLabel(): String? {
        val (time, status) = alerts.status(journey.key) ?: return null
        val at = Instant.ofEpochSecond(time).atZone(tecZone)
        val day = when (at.toLocalDate()) {
            ZonedDateTime.now(tecZone).toLocalDate() -> activity.getString(R.string.journey_alert_today)
            ZonedDateTime.now(tecZone).toLocalDate().minusDays(1) -> activity.getString(R.string.journey_alert_yesterday)
            else -> alertDay.format(at)
        }
        val outcome = activity.getString(when (status) {
            JourneyAlertStatus.WAITING -> R.string.journey_alert_status_waiting
            JourneyAlertStatus.SHOWN -> R.string.journey_alert_status_shown
            JourneyAlertStatus.NO_SERVICE -> R.string.journey_alert_status_no_service
            JourneyAlertStatus.NO_SCHEDULE -> R.string.journey_alert_status_no_schedule
            JourneyAlertStatus.BLOCKED -> R.string.journey_alert_status_blocked
            JourneyAlertStatus.TOO_LATE -> R.string.journey_alert_status_too_late
            JourneyAlertStatus.FAILED -> R.string.journey_alert_status_failed
        })
        return activity.getString(R.string.journey_alert_last_run, day, alertHour.format(at), outcome)
    }

    private fun actionBar() = ui.column().apply {
        setBackgroundColor(ui.paper)
        setPadding(ui.dp(16), ui.dp(12), ui.dp(16), ui.dp(12))
        val label = activity.getString(if (existing == null) R.string.journey_alert_enable else R.string.journey_alert_save)
        addView(ui.text(label, 16, ui.white, bold = true).apply {
            gravity = Gravity.CENTER
            background = ui.ripple(ui.primary, 16)
            transitAction(label) { save() }
        }, MATCH_PARENT, ui.dp(54))
        if (existing != null) {
            val remove = activity.getString(R.string.journey_alert_delete)
            addView(ui.text(remove, 15, danger, bold = true).apply {
                gravity = Gravity.CENTER
                background = ui.ripple(ui.paper, 16)
                transitAction(remove) { delete() }
            }, LinearLayout.LayoutParams(MATCH_PARENT, ui.dp(46)).apply { topMargin = ui.dp(6) })
        }
    }

    // Building blocks

    private fun card() = ui.column().apply { background = ui.shape(ui.white, 16, ui.line) }

    private fun sectionTitle(@StringRes text: Int) = ui.text(activity.getString(text), 15, ui.primary, bold = true).apply {
        setPadding(ui.dp(4), 0, ui.dp(4), 0)
        ViewCompat.setAccessibilityHeading(this, true)
    }

    private fun stepButton(label: String, @StringRes description: Int, action: () -> Unit) =
        ui.text(label, 15, ui.primary, bold = true).apply {
            gravity = Gravity.CENTER
            background = ui.ripple(ui.lime, 26)
            transitAction(activity.getString(description), action)
        }

    private fun dayButton(day: DayOfWeek) = ui.text(
        day.getDisplayName(TextStyle.NARROW, Locale.FRENCH).uppercase(Locale.FRENCH), 15, ui.ink, bold = true,
    ).apply {
        gravity = Gravity.CENTER
        transitAction(day.getDisplayName(TextStyle.FULL, Locale.FRENCH)) {
            if (!days.remove(day)) days += day
            render()
        }
    }

    private fun preset(@StringRes label: Int, active: () -> Boolean, action: () -> Unit): TextView {
        val text = activity.getString(label)
        return ui.text(text, 13, ui.ink, bold = true).apply {
            gravity = Gravity.CENTER
            setPadding(ui.dp(14), ui.dp(9), ui.dp(14), ui.dp(9))
            transitAction(text, action)
            presets += this to active
        }
    }

    private fun warning(@StringRes text: Int, intent: () -> Intent) = ui.row().apply {
        background = ui.ripple(0xFFFFF4E5.toInt(), 14, 0xFFF3D19C.toInt())
        setPadding(ui.dp(14), ui.dp(12), ui.dp(12), ui.dp(12))
        addView(ui.text(activity.getString(text), 13, warn).apply { setLineSpacing(0f, 1.15f) }, ui.grow())
        addView(ui.icon(R.drawable.ic_tec_search_chevron, warn), ui.dp(18), ui.dp(18))
        transitAction(activity.getString(text)) { runCatching { activity.startActivity(intent()) } }
    }

    // State

    private fun render() {
        val hour = alertHour.format(time)
        clock.text = hour
        clock.contentDescription = activity.getString(R.string.journey_alert_time, hour)
        dayButtons.forEach { (day, button) ->
            val on = day in days
            button.background = ui.ripple(if (on) ui.primary else ui.soft, 22)
            button.setTextColor(if (on) ui.white else ui.muted)
            ViewCompat.setStateDescription(button, activity.getString(
                if (on) R.string.journey_alert_day_on else R.string.journey_alert_day_off))
        }
        presets.forEach { (view, active) ->
            val on = active()
            view.background = if (on) ui.ripple(ui.lime, 18, ui.primary) else ui.ripple(ui.white, 18, ui.line)
            view.setTextColor(if (on) ui.primary else ui.ink)
        }
        schedule.text = nextLabel()
        val last = lastRunLabel()
        lastRun.text = last.orEmpty()
        lastRun.visibility = if (last == null) View.GONE else View.VISIBLE
        hereWarning.visibility = if (fromHere && !backgroundLocationAllowed()) View.VISIBLE else View.GONE
    }

    private fun nextLabel(): String {
        val now = ZonedDateTime.now(tecZone)
        val next = JourneyAlert(journey, time, days).nextTrigger(now) ?: return ""
        val day = when (next.toLocalDate()) {
            now.toLocalDate() -> activity.getString(R.string.journey_alert_today)
            now.toLocalDate().plusDays(1) -> activity.getString(R.string.journey_alert_tomorrow)
            else -> alertDay.format(next)
        }
        return activity.getString(
            if (days.isEmpty()) R.string.journey_alert_next_once else R.string.journey_alert_next, day, alertHour.format(next))
    }

    private fun shift(minutes: Long) {
        time = time.plusMinutes(minutes)
        render()
    }

    private fun setDays(selection: Set<DayOfWeek>) {
        days.clear()
        days += selection
        render()
    }

    private fun pickTime() = TimePickerDialog(activity, { _, hour, minute ->
        time = LocalTime.of(hour, minute)
        render()
    }, time.hour, time.minute, true).show()

    private fun save() {
        val alert = JourneyAlert(journey, time, days.toSet(), fromCurrentLocation = fromHere)
        alerts.save(alert)
        JourneyAlertScheduler.schedule(activity, alert)
        requestNotificationPermission()
        changed()
        dismiss()
    }

    private fun delete() {
        alerts.remove(journey.key)
        JourneyAlertScheduler.cancel(activity, journey.key)
        changed()
        dismiss()
    }
}
