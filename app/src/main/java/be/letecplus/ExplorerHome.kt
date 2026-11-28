package be.letecplus

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.view.Gravity

internal class ExplorerHome(
    private val context: Context,
    private val compact: Boolean,
    onPlan: () -> Unit,
    onNearby: () -> Unit,
    onLines: () -> Unit,
    onFavorites: () -> Unit,
    onMapSize: () -> Unit,
) {
    private val ui = TransitUi(context)
    val expand = ui.iconButton(R.drawable.ic_map_expand, R.string.explorer_map_expand, onMapSize)

    val searchBar = with(ui) {
        val label = context.getString(R.string.explorer_search)
        row().apply {
            minimumHeight = dp(50)
            setPaddingRelative(dp(14), dp(6), dp(12), dp(6))
            background = ripple(soft, 15)
            addView(icon(R.drawable.ic_explorer_search, primary), dp(24), dp(24))
            addView(text(label, 16, ink, true), grow().apply { marginStart = dp(10); marginEnd = dp(6) })
            addView(icon(R.drawable.ic_explorer_arrow, muted), dp(24), dp(24))
            transitAction(label, onPlan)
        }
    }

    val shortcuts = with(ui) {
        row().apply {
            gravity = Gravity.CENTER
            setPaddingRelative(dp(6), dp(4), dp(6), dp(4))
            addView(shortcut(R.drawable.ic_explorer_pin, R.string.explorer_nearby, onNearby), grow())
            addView(shortcut(R.drawable.ic_transit_timetable, R.string.explorer_timetables, onLines), grow())
            addView(shortcut(R.drawable.ic_tec_favorite, R.string.tec_favorites, onFavorites), grow())
        }
    }

    private fun shortcut(iconId: Int, title: Int, action: () -> Unit) = with(ui) {
        val name = context.getString(title)
        column().apply {
            gravity = Gravity.CENTER
            minimumHeight = dp(if (compact) 48 else 60)
            setPadding(dp(2), dp(4), dp(2), dp(4))
            background = ripple(Color.TRANSPARENT, 14)
            addView(icon(iconId, forest), dp(26), dp(24))
            addView(text(name, 13, ink, true).apply {
                gravity = Gravity.CENTER
                typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            }, block(3))
            transitAction(name, action)
        }
    }

    fun mapFocused(focused: Boolean) {
        expand.setImageResource(if (focused) R.drawable.ic_map_reduce else R.drawable.ic_map_expand)
        expand.contentDescription = context.getString(if (focused) R.string.explorer_map_reduce else R.string.explorer_map_expand)
        expand.tooltipText = expand.contentDescription
    }
}
