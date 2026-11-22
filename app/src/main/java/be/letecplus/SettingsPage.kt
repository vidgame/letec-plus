package be.letecplus

import android.app.Activity
import android.app.Dialog
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.roundToInt

internal class SettingsPage(
    activity: Activity,
    alerts: Boolean,
    automatic: Boolean,
    allowSmallMobileUpdates: Boolean,
    onAlertsChanged: (Boolean) -> Unit,
    onAutomaticChanged: (Boolean) -> Unit,
    onSmallMobileUpdatesChanged: (Boolean) -> Unit,
    onGps: () -> Unit,
    onPermissions: () -> Unit,
    onNotificationSettings: () -> Unit,
    onDataInfo: () -> Unit,
    onDataSource: () -> Unit,
) : Dialog(activity, R.style.AppTheme) {
    private val ink = context.getColor(R.color.explorer_text)
    private val muted = context.getColor(R.color.explorer_muted)
    private val primary = context.getColor(R.color.transit_primary)
    private val background = context.getColor(R.color.explorer_background)
    private val divider = context.getColor(R.color.explorer_line)

    private val content = column().apply {
        setPadding(dp(16), dp(16), dp(16), dp(24))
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
                R.string.tec_settings_small_mobile_updates,
                R.string.tec_settings_small_mobile_updates_detail,
                allowSmallMobileUpdates,
                onSmallMobileUpdatesChanged,
            ),
            link(R.string.tec_data_info, onDataInfo),
            link(R.string.tec_settings_source, onDataSource),
        ))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val page = column().apply {
            setBackgroundColor(this@SettingsPage.background)
            addView(row().apply {
                setBackgroundColor(Color.WHITE)
                addView(ImageButton(context).apply {
                    setImageResource(R.drawable.ic_tec_search_back)
                    setColorFilter(ink)
                    contentDescription = context.getString(R.string.tec_close)
                    setBackgroundResource(selectableBackground())
                    setOnClickListener { dismiss() }
                }, LinearLayout.LayoutParams(dp(56), dp(56)))
                addView(text(R.string.tec_settings, 22, ink, true).apply {
                    ViewCompat.setAccessibilityHeading(this, true)
                })
            })
            addView(ScrollView(context).apply { addView(content) }, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        }
        ViewCompat.setOnApplyWindowInsetsListener(page) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(page)
        window?.setLayout(MATCH_PARENT, MATCH_PARENT)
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
