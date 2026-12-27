package be.letecplus

import android.app.Activity
import android.app.Dialog
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.format.Formatter
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import androidx.core.view.ViewCompat
import kotlin.math.roundToInt

internal class SettingsPage(
    activity: Activity,
    alerts: Boolean,
    automatic: Boolean,
    mobileUpdates: Boolean,
    mobileLimitMb: Int,
    detailedMap: Boolean,
    onAlertsChanged: (Boolean) -> Unit,
    onAutomaticChanged: (Boolean) -> Unit,
    onMobileUpdatesChanged: (Boolean) -> Unit,
    onMobileLimitChanged: (Int) -> Unit,
    onDetailedMapChanged: (Boolean) -> Unit,
    onGps: () -> Unit,
    onPermissions: () -> Unit,
    onNotificationSettings: () -> Unit,
    onDataInfo: () -> Unit,
    onDataSource: () -> Unit,
    appAutoUpdate: Boolean = true,
    onAppAutoUpdateChanged: (Boolean) -> Unit = {},
    onCheckAppUpdate: () -> Unit = {},
    onLegal: () -> Unit = {},
    onBackupExport: () -> Unit = {},
    onBackupImport: () -> Unit = {},
    /** Shown only while the former app is installed. */
    onPredecessorImport: (() -> Unit)? = null,
) : Dialog(activity, R.style.AppTheme) {
    private val ink = context.getColor(R.color.explorer_text)
    private val muted = context.getColor(R.color.explorer_muted)
    private val primary = context.getColor(R.color.transit_primary)
    private val background = context.getColor(R.color.explorer_background)
    private val divider = context.getColor(R.color.explorer_line)
    private var limitMb = mobileLimitMb
    private val limitRow = valueRow(R.string.tec_settings_mobile_limit, ::limitText) { row ->
        val limits = be.letecplus.tec.ScheduleMobileData.LIMITS_MB
        android.app.AlertDialog.Builder(context)
            .setTitle(R.string.tec_settings_mobile_limit)
            .setSingleChoiceItems(limits.map(::limitLabel).toTypedArray(), limits.indexOf(limitMb)) { dialog, index ->
                limitMb = limits[index]
                row.text = limitText()
                onMobileLimitChanged(limitMb)
                dialog.dismiss()
            }
            .setNegativeButton(R.string.tec_close, null)
            .show()
    }.apply { setLimitEnabled(this, mobileUpdates) }

    private val content = column().apply {
        setPadding(dp(16), dp(16), dp(16), dp(24))
        addView(section(R.string.map_appearance,
            toggle(R.string.map_detailed, R.string.map_detailed_hint, detailedMap, onDetailedMapChanged),
        ))
        addView(section(R.string.tec_settings_journey,
            toggle(R.string.tec_settings_alighting_alerts, R.string.tec_settings_alerts_detail, alerts, onAlertsChanged),
            toggle(R.string.tec_settings_automatic_progress, R.string.tec_settings_automatic_detail, automatic, onAutomaticChanged),
        ))
        addView(section(R.string.tec_settings_android,
            link(R.string.location_settings, onGps),
            link(R.string.permission_settings, onPermissions),
            link(R.string.tec_settings_android_notifications, onNotificationSettings),
        ))
        addView(section(R.string.tec_settings_data,
            toggle(
                R.string.tec_settings_mobile_updates,
                R.string.tec_settings_mobile_updates_detail,
                mobileUpdates,
            ) { enabled ->
                setLimitEnabled(limitRow, enabled)
                onMobileUpdatesChanged(enabled)
            },
            limitRow,
            storageRow(),
            link(R.string.tec_data_info, onDataInfo),
            link(R.string.tec_settings_source, onDataSource),
        ))
        addView(section(R.string.backup_section, *listOfNotNull(
            onPredecessorImport?.let { link(R.string.predecessor_import, it) },
            link(R.string.backup_export, onBackupExport),
            link(R.string.backup_import, onBackupImport),
        ).toTypedArray()))
        addView(section(R.string.app_update_section,
            toggle(R.string.app_update_auto, R.string.app_update_auto_detail, appAutoUpdate, onAppAutoUpdateChanged),
            link(R.string.app_update_check, onCheckAppUpdate),
        ))
        addView(section(R.string.tec_settings_about,
            link(R.string.tec_settings_legal, onLegal),
        ))
        addView(text(R.string.unofficial_notice, 13, muted).apply {
            text = context.getString(R.string.unofficial_notice, context.getString(R.string.app_name))
            setPadding(dp(4), 0, dp(4), 0)
        })
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val page = column().apply {
            setBackgroundColor(this@SettingsPage.background)
            addView(TransitUi(context).pageHeader(text(R.string.tec_settings, 25, ink, true), ::dismiss))
            addView(ScrollView(context).apply { addView(content) }, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        }
        fitTransitPage(page)
    }

    private fun section(title: Int, vararg rows: LinearLayout) = column().apply {
        addView(text(title, 14, primary, true).apply {
            setPadding(dp(4), dp(8), dp(4), dp(8))
            ViewCompat.setAccessibilityHeading(this, true)
        })
        addView(column().apply {
            background = GradientDrawable().apply {
                setColor(Color.WHITE)
                cornerRadius = dp(14).toFloat()
                setStroke(dp(1), divider)
            }
            clipToOutline = true
            rows.forEachIndexed { index, row ->
                if (index > 0) addView(android.view.View(context).apply { setBackgroundColor(divider) }, MATCH_PARENT, dp(1))
                addView(row)
            }
        }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { bottomMargin = dp(12) })
    }

    private fun toggle(title: Int, detail: Int, enabled: Boolean, onChanged: (Boolean) -> Unit) = row().apply {
        setPadding(dp(16), dp(12), dp(16), dp(12))
        addView(Switch(context).apply {
            setText(title)
            textSize = 16f
            setTextColor(ink)
            switchPadding = dp(12)
            isChecked = enabled
            minimumHeight = dp(48)
            thumbTintList = ColorStateList(arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()), intArrayOf(primary, muted))
            setOnCheckedChangeListener { _, checked -> onChanged(checked) }
        }.let { control ->
            column().apply {
                addView(control, MATCH_PARENT, WRAP_CONTENT)
                addView(text(detail, 14, muted))
            }
        }, MATCH_PARENT, WRAP_CONTENT)
    }

    private fun link(title: Int, action: () -> Unit) = row().apply {
        minimumHeight = dp(52)
        setPadding(dp(16), dp(8), dp(16), dp(8))
        setBackgroundResource(selectableBackground())
        addView(text(title, 16, ink), LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        addView(ImageView(context).apply {
            setImageResource(R.drawable.ic_tec_search_chevron)
            setColorFilter(muted)
        }, dp(18), dp(18))
        isFocusable = true
        setOnClickListener { action() }
    }

    /** Read-only: the space the offline schedule takes, measured off the main thread. */
    private fun storageRow() = row().apply {
        minimumHeight = dp(52)
        setPadding(dp(16), dp(12), dp(16), dp(12))
        val value = text(R.string.tec_settings_storage_measuring, 15, primary)
        val detail = TextView(context).apply {
            textSize = 14f
            setTextColor(muted)
            visibility = android.view.View.GONE
        }
        addView(column().apply {
            addView(text(R.string.tec_settings_storage, 16, ink))
            addView(detail)
        }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        addView(value, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = dp(12) })
        val appContext = context.applicationContext
        Thread {
            val storage = be.letecplus.tec.ScheduleStorage.measure(appContext)
            fun size(bytes: Long) = Formatter.formatShortFileSize(appContext, bytes)
            post {
                value.text = size(storage.total)
                if (storage.updates > 0) {
                    detail.text = context.getString(R.string.tec_settings_storage_detail, size(storage.database), size(storage.updates))
                    detail.visibility = android.view.View.VISIBLE
                }
            }
        }.apply { isDaemon = true }.start()
    }

    private fun limitLabel(mb: Int) = context.getString(R.string.tec_settings_mobile_limit_value, mb)
    private fun limitText() = limitLabel(limitMb)

    private fun setLimitEnabled(row: LinearLayout, enabled: Boolean) {
        row.isEnabled = enabled
        row.isClickable = enabled
        row.alpha = if (enabled) 1f else 0.45f
    }

    /** A row showing a setting's current value; [action] receives the value view to update it. */
    private fun valueRow(title: Int, value: () -> String, action: (TextView) -> Unit): LinearLayout {
        val valueView = TextView(context).apply {
            text = value()
            textSize = 15f
            setTextColor(primary)
        }
        return row().apply {
            minimumHeight = dp(52)
            setPadding(dp(16), dp(8), dp(16), dp(8))
            setBackgroundResource(selectableBackground())
            addView(text(title, 16, ink), LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            addView(valueView, WRAP_CONTENT, WRAP_CONTENT)
            isFocusable = true
            setOnClickListener { if (isEnabled) action(valueView) }
        }
    }

    private fun selectableBackground() = TypedValue().apply {
        context.theme.resolveAttribute(android.R.attr.selectableItemBackground, this, true)
    }.resourceId

    private fun row() = LinearLayout(context).apply { gravity = Gravity.CENTER_VERTICAL }
    private fun column() = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    private fun text(resource: Int, size: Int, color: Int, heading: Boolean = false) = TextView(context).apply {
        setText(resource)
        textSize = size.toFloat()
        setTextColor(color)
        if (heading) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    }
    private fun dp(value: Int) = (value * context.resources.displayMetrics.density).roundToInt()
}
