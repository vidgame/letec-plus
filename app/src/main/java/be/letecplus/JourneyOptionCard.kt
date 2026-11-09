package be.letecplus

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.isVisible
import be.letecplus.tec.JourneyLeg
import be.letecplus.tec.TecJourney
import be.letecplus.tec.TecMode
import be.letecplus.tec.tecZone
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

internal class JourneyOptionCard(
    context: Context,
    journey: TecJourney,
    index: Int,
    compared: Boolean,
    onMap: () -> Unit,
) : LinearLayout(context) {
    private val forest = context.getColor(R.color.explorer_forest)
    private val lime = context.getColor(R.color.explorer_lime)
    private val ink = context.getColor(R.color.explorer_text)
    private val muted = context.getColor(R.color.explorer_muted)
    private val soft = context.getColor(R.color.explorer_soft_green)
    private val line = context.getColor(R.color.explorer_line)
    private val white = Color.WHITE

    init {
        val first = index == 0
        orientation = VERTICAL
        background = surface(white, 22, line)
        val summary = column().apply {
            background = surface(if (first) forest else soft, 18)
            setPadding(dp(14), dp(12), dp(14), dp(12))
        }
        val foreground = if (first) white else ink
        val secondary = if (first) lime else muted
        val category = when {
            first && !compared && journey.rides == 0 -> context.getString(R.string.tec_journey_on_foot)
            first -> context.getString(R.string.tec_journey_best)
            else -> context.getString(R.string.tec_journey_option, index + 1)
        }
        summary.addView(text(category, 13, secondary, bold = true).apply {
            ViewCompat.setAccessibilityHeading(this, true)
        })
        summary.addView(text(context.getString(R.string.tec_journey_time_range,
            hour(journey.departure), hour(journey.arrival)), 26, foreground, bold = true), spacing(top = 3))
        val transfers = journey.rides - 1
        val transferLabel = when {
            journey.rides == 0 -> context.getString(R.string.tec_journey_on_foot)
            transfers == 0 -> context.getString(R.string.tec_journey_direct)
            else -> resources.getQuantityString(R.plurals.tec_journey_transfers, transfers, transfers)
        }
        val duration = context.getString(R.string.tec_journey_minutes, minutes(journey.arrival - journey.departure))
        summary.addView(text(context.getString(R.string.tec_journey_summary, duration, transferLabel), 13, foreground),
            spacing(top = 3))
        if (journey.walkingMetres > 0) {
            summary.addView(text(context.getString(R.string.tec_journey_walk_distance, journey.walkingMetres), 12,
                secondary), spacing(top = 3))
        }
        summary.addView(modeStrip(journey.legs), spacing(top = 10))
        addView(summary, spacing(inset = 4))

        val details = column().apply { isVisible = first }
        val actions = LinearLayout(context)
        val toggle = action(if (first) R.string.tec_journey_hide_steps else R.string.tec_journey_show_steps, soft, ink) {
            details.isVisible = !details.isVisible
            it.setText(if (details.isVisible) R.string.tec_journey_hide_steps else R.string.tec_journey_show_steps)
        }
        actions.addView(toggle, LayoutParams(0, WRAP_CONTENT, 1f))
        actions.addView(action(R.string.tec_journey_show_map, lime, ink, R.drawable.ic_journey_map) { onMap() },
            LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(6) })
        addView(actions, spacing(top = 9, bottom = 9, inset = 10))
        val firstRide = journey.services.firstOrNull()
        journey.legs.forEachIndexed { index, leg ->
            val isLast = index == journey.legs.lastIndex
            val previous = journey.legs.getOrNull(index - 1)
            val wait = previous?.let { leg.departure - it.arrival } ?: 0L
            if (leg !== firstRide && wait >= 60) {
                val caption = context.getString(R.string.tec_journey_wait, minutes(wait))
                details.addView(timeline(R.drawable.ic_journey_clock, muted, last = false) {
                    addView(text(caption, 13, muted))
                })
            }
            details.addView(timeline(icon(leg), tone(leg), isLast) {
                when (leg) {
                    is JourneyLeg.Walk -> {
                        addView(text(context.getString(R.string.tec_journey_walk,
                            minutes(leg.arrival - leg.departure), leg.metres), 15, ink, bold = true))
                        addView(text(context.getString(R.string.tec_journey_walk_to, leg.to), 14, muted), spacing(top = 3))
                    }
                    is JourneyLeg.Ride -> {
                        val mode = context.getString(if (leg.trip.mode == TecMode.METRO) R.string.tec_search_metro else R.string.tec_search_bus)
                        addView(text(context.getString(R.string.tec_journey_vehicle, mode, leg.trip.line), 16, tone(leg), bold = true))
                        if (leg.trip.headsign.isNotBlank()) {
                            addView(text(context.getString(R.string.tec_journey_direction, leg.trip.headsign), 13, muted), spacing(top = 2))
                        }
                        addView(stop(leg.from, leg.departure, leg.board.liveDeparture, R.string.tec_journey_board), spacing(top = 9))
                        addView(stop(leg.to, leg.arrival, leg.exit.liveArrival, R.string.tec_journey_alight), spacing(top = 6))
                    }
                }
            })
        }
        addView(details, spacing(top = 2, bottom = 7, inset = 12))
    }

    private fun stop(name: String, time: Long, live: Boolean, action: Int) = column().apply {
        val source = context.getString(if (live) R.string.tec_journey_live else R.string.tec_journey_planned)
        addView(text(context.getString(R.string.tec_journey_stop_time, hour(time), source), 13,
            if (live) context.getColor(R.color.trip_on_time) else muted, bold = true))
        addView(text(context.getString(action, name), 14, ink))
    }

    private fun modeStrip(legs: List<JourneyLeg>) = HorizontalScrollView(context).apply {
        isHorizontalScrollBarEnabled = false
        val modes = LinearLayout(context).apply { gravity = Gravity.CENTER_VERTICAL }
        legs.forEach { leg ->
            val chip = LinearLayout(context).apply {
                gravity = Gravity.CENTER_VERTICAL
                background = surface(white, 12)
                setPadding(dp(5), dp(4), dp(9), dp(4))
                addView(glyph(icon(leg), tone(leg)), LayoutParams(dp(24), dp(24)))
                val caption = when (leg) {
                    is JourneyLeg.Walk -> context.getString(R.string.tec_journey_minutes, minutes(leg.arrival - leg.departure))
                    is JourneyLeg.Ride -> leg.trip.line
                }
                addView(text(caption, 13, tone(leg), bold = true), LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                    marginStart = dp(3)
                })
                contentDescription = when (leg) {
                    is JourneyLeg.Walk -> context.getString(R.string.tec_journey_walk,
                        minutes(leg.arrival - leg.departure), leg.metres)
                    is JourneyLeg.Ride -> context.getString(R.string.tec_journey_vehicle,
                        context.getString(if (leg.trip.mode == TecMode.METRO) R.string.tec_search_metro else R.string.tec_search_bus),
                        leg.trip.line)
                }
                isFocusable = true
            }
            modes.addView(chip, LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginEnd = dp(5) })
        }
        addView(modes)
    }

    private fun timeline(icon: Int, tone: Int, last: Boolean, content: LinearLayout.() -> Unit) =
        LinearLayout(context).apply {
            val rail = FrameLayout(context)
            if (!last) rail.addView(View(context).apply { setBackgroundColor(line) },
                FrameLayout.LayoutParams(dp(2), MATCH_PARENT, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
                    topMargin = dp(16)
                })
            rail.addView(glyph(icon, tone), FrameLayout.LayoutParams(dp(30), dp(30), Gravity.TOP or Gravity.CENTER_HORIZONTAL))
            addView(rail, LayoutParams(dp(32), MATCH_PARENT))
            addView(column().apply {
                setPadding(dp(8), dp(4), 0, dp(12))
                content()
            }, LayoutParams(0, WRAP_CONTENT, 1f))
        }

    private fun glyph(icon: Int, color: Int) = ImageView(context).apply {
        setImageResource(icon)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        if (icon != R.drawable.ic_tec_bus && icon != R.drawable.ic_tec_metro) {
            background = surface(color, 20)
            setPadding(dp(4), dp(4), dp(4), dp(4))
            setColorFilter(white)
        }
    }

    private fun icon(leg: JourneyLeg) = when (leg) {
        is JourneyLeg.Walk -> R.drawable.ic_journey_walk
        is JourneyLeg.Ride -> if (leg.trip.mode == TecMode.METRO) R.drawable.ic_tec_metro else R.drawable.ic_tec_bus
    }

    private fun tone(leg: JourneyLeg) = when (leg) {
        is JourneyLeg.Walk -> muted
        is JourneyLeg.Ride -> if (leg.trip.mode == TecMode.METRO) context.getColor(R.color.journey_metro) else forest
    }

    private fun action(resource: Int, fill: Int, color: Int, icon: Int = 0, click: (Button) -> Unit) =
        Button(context).apply {
            setText(resource)
            setTextColor(color)
            isAllCaps = false
            minHeight = dp(48)
            background = surface(fill, 13)
            setPadding(dp(7), dp(4), dp(7), dp(4))
            if (icon != 0) {
                val drawable = context.getDrawable(icon)?.mutate()
                drawable?.setTint(color)
                drawable?.setBounds(0, 0, dp(18), dp(18))
                setCompoundDrawablesRelative(drawable, null, null, null)
            }
            setOnClickListener { click(this) }
        }

    private fun text(value: String, size: Int, color: Int, bold: Boolean = false) = TextView(context).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(color)
        if (bold) setTypeface(typeface, Typeface.BOLD)
    }
    private fun column() = LinearLayout(context).apply { orientation = VERTICAL }
    private fun surface(color: Int, radius: Int, border: Int? = null) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
        border?.let { setStroke(dp(1), it) }
    }
    private fun spacing(top: Int = 0, bottom: Int = 0, inset: Int = 0) = LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
        setMargins(dp(inset), dp(top), dp(inset), dp(bottom))
    }
    private fun dp(value: Int) = (value * resources.displayMetrics.density).roundToInt()
    private fun minutes(seconds: Long) = ((seconds + 59) / 60).toInt()
    private fun hour(seconds: Long) = clock.format(Instant.ofEpochSecond(seconds))

    private companion object {
        val clock: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm", Locale.FRANCE).withZone(tecZone)
    }
}
