package be.letecplus

import android.app.Dialog
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import kotlin.math.roundToInt

internal class TransitUi(val context: Context) {
    val ink = context.getColor(R.color.explorer_text)
    val forest = context.getColor(R.color.explorer_forest)
    val primary = context.getColor(R.color.transit_primary)
    val lime = context.getColor(R.color.explorer_lime)
    val muted = context.getColor(R.color.explorer_muted)
    val paper = context.getColor(R.color.explorer_background)
    val line = context.getColor(R.color.explorer_line)
    val soft = context.getColor(R.color.explorer_soft_green)
    val white = Color.WHITE

    fun dp(size: Int) = (context.resources.displayMetrics.density * size).roundToInt()
    fun column() = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    fun row() = LinearLayout(context).apply { gravity = Gravity.CENTER_VERTICAL }
    fun grow() = LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f)
    fun block(top: Int = 0) = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(top) }
    fun text(value: CharSequence, size: Int, color: Int, bold: Boolean = false) = TextView(context).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(color)
        typeface = if (bold) Typeface.create("sans-serif", Typeface.BOLD) else Typeface.DEFAULT
        includeFontPadding = false
    }

    fun shape(color: Int, radius: Int, border: Int? = null) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
        if (border != null) setStroke(dp(1), border)
    }

    fun ripple(color: Int, radius: Int, border: Int? = null) =
        RippleDrawable(ColorStateList.valueOf(0x20324B78), shape(color, radius, border), null)

    fun icon(resource: Int, tint: Int) = ImageView(context).apply {
        setImageResource(resource)
        setColorFilter(tint)
        scaleType = ImageView.ScaleType.CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    fun iconButton(resource: Int, description: Int, action: () -> Unit) = ImageButton(context).apply {
        setImageResource(resource)
        setColorFilter(ink)
        scaleType = ImageView.ScaleType.CENTER
        setPadding(0, 0, 0, 0)
        background = ripple(white, 16, line)
        contentDescription = context.getString(description)
        tooltipText = contentDescription
        setOnClickListener { action() }
    }

    fun pageHeader(title: TextView, back: () -> Unit) = row().apply {
        setPaddingRelative(dp(16), dp(8), dp(16), dp(8))
        setBackgroundColor(paper)
        addView(iconButton(R.drawable.ic_tec_search_back, R.string.nearby_back, back), dp(48), dp(48))
        ViewCompat.setAccessibilityHeading(title, true)
        addView(title, grow().apply { marginStart = dp(14) })
    }

    fun rule() = View(context).apply { setBackgroundColor(line) }
}

internal fun Dialog.fitTransitPage(page: View) {
    setContentView(page)
    window?.let { win ->
        win.setLayout(MATCH_PARENT, MATCH_PARENT)
        WindowCompat.setDecorFitsSystemWindows(win, false)
        WindowCompat.getInsetsController(win, page).apply {
            isAppearanceLightStatusBars = true
            isAppearanceLightNavigationBars = true
        }
    }
    ViewCompat.setOnApplyWindowInsetsListener(page) { view, insets ->
        val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
        insets
    }
}

internal fun View.transitAction(description: CharSequence, action: () -> Unit) {
    contentDescription = description
    isFocusable = true
    setOnClickListener { action() }
    ViewCompat.setAccessibilityDelegate(this, object : AccessibilityDelegateCompat() {
        override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
            super.onInitializeAccessibilityNodeInfo(host, info)
            info.className = Button::class.java.name
        }
    })
}
