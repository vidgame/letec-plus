package be.letecplus

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.StringRes
import androidx.core.view.ViewCompat
import androidx.core.view.isVisible
import be.letecplus.tec.JourneyLeg
import be.letecplus.tec.TecJourney
import be.letecplus.tec.TecMode
import be.letecplus.tec.TecTripKey
import be.letecplus.tec.TecVehicle
import be.letecplus.tec.liveVehicle
import be.letecplus.tec.tecZone
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

internal class JourneyOptionCard(
    context: Context,
    journey: TecJourney,
    recommended: Boolean,
    @StringRes distinction: Int,
    onMap: () -> Unit,
) : LinearLayout(context) {
    private val primary = context.getColor(R.color.transit_primary)
    private val accent = context.getColor(R.color.explorer_lime)
    private val ink = context.getColor(R.color.explorer_text)
    private val muted = context.getColor(R.color.explorer_muted)
    private val soft = context.getColor(R.color.explorer_soft_green)
    private val line = context.getColor(R.color.explorer_line)
    private val white = Color.WHITE
    private val liveGreen = context.getColor(R.color.trip_on_time)
    private val positionLabels = mutableListOf<PositionLabel>()
    private var vehiclesByTrip = emptyMap<TecTripKey, TecVehicle>()

    init {
        orientation = VERTICAL
        background = surface(white, 16, if (recommended) primary else line)
        addView(summary(journey, recommended, distinction), spacing(inset = 16, top = 14, bottom = 14))
        addView(divider(), LayoutParams(MATCH_PARENT, dp(1)).apply {
            marginStart = dp(16)
            marginEnd = dp(16)
        })

        val details = column().apply { isVisible = false }
        val actions = LinearLayout(context).apply { gravity = Gravity.CENTER_VERTICAL }
        val toggle = action(R.string.tec_journey_steps_action, R.string.tec_journey_show_steps,
            Color.TRANSPARENT, ink, R.drawable.ic_journey_detail) { button ->
            if (details.childCount == 0) {
                buildDetails(journey, details)
                updatePositions(vehiclesByTrip)
            }
            details.isVisible = !details.isVisible
            button.isSelected = details.isVisible
            button.contentDescription = context.getString(
                if (details.isVisible) R.string.tec_journey_hide_steps else R.string.tec_journey_show_steps,
            )
        }
        actions.addView(toggle, LayoutParams(0, WRAP_CONTENT, 1f))
        actions.addView(action(R.string.tec_journey_map_action, R.string.tec_journey_show_map,
            if (recommended) primary else accent, if (recommended) white else primary, R.drawable.ic_journey_map) {
            onMap()
        }, LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(8) })
        addView(actions, spacing(top = 5, bottom = 5, inset = 12))
        addView(details, spacing(top = 6, bottom = 5, inset = 16))
    }

    private fun summary(journey: TecJourney, recommended: Boolean, @StringRes distinction: Int) = column().apply {
        if (distinction != 0) {
            addView(text(context.getString(distinction), 12, primary, bold = true))
        }
        val duration = context.getString(R.string.tec_journey_minutes, minutes(journey.arrival - journey.departure))
        addView(LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(text(context.getString(R.string.tec_journey_time_range,
                hour(journey.departure), hour(journey.arrival)), 24, ink, bold = true).apply {
                fontFeatureSettings = "tnum"
                ViewCompat.setAccessibilityHeading(this, true)
            }, LayoutParams(0, WRAP_CONTENT, 1f))
            addView(text(duration, 14, if (recommended) primary else ink, bold = true).apply {
                gravity = Gravity.END
                background = surface(if (recommended) accent else soft, 8)
                setPadding(dp(8), dp(4), dp(8), dp(4))
                fontFeatureSettings = "tnum"
            }, LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = dp(8) })
        }, spacing(top = if (distinction == 0) 0 else 4))
        val transfers = journey.rides - 1
        val transferLabel = when {
            journey.rides == 0 -> context.getString(R.string.tec_journey_on_foot)
            transfers == 0 -> context.getString(R.string.tec_journey_direct)
            else -> resources.getQuantityString(R.plurals.tec_journey_transfers, transfers, transfers)
        }
        val tripSummary = if (journey.walkingMetres > 0 && journey.rides > 0) {
            context.getString(R.string.tec_journey_summary, transferLabel,
                context.getString(R.string.tec_journey_walk_distance, journey.walkingMetres))
        } else if (journey.walkingMetres > 0) {
            context.getString(R.string.tec_journey_walk_distance, journey.walkingMetres)
        } else {
            transferLabel
        }
        addView(text(tripSummary, 13, muted), spacing(top = 5))
        if (journey.rides > 0) addView(modeStrip(journey.legs), spacing(top = 11))
    }

    private fun buildDetails(journey: TecJourney, details: LinearLayout) {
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
            details.addView(timeline(icon(leg), journeyLegColor(index), isLast) {
                when (leg) {
                    is JourneyLeg.Walk -> {
                        addView(text(context.getString(R.string.tec_journey_walk,
                            minutes(leg.arrival - leg.departure), leg.metres), 15, ink, bold = true))
                        addView(text(context.getString(R.string.tec_journey_walk_to, leg.to), 14, muted), spacing(top = 3))
                    }
                    is JourneyLeg.Ride -> {
                        addView(text(vehicleName(leg), 16, ink, bold = true))
                        addView(text("", 12, muted).also { positionLabels += PositionLabel(leg, it) }, spacing(top = 2))
                        if (leg.trip.headsign.isNotBlank()) {
                            addView(text(context.getString(R.string.tec_journey_direction, leg.trip.headsign), 13, muted), spacing(top = 2))
                        }
                        addView(stop(leg.from, leg.departure, leg.board.liveDeparture, leg.board.gpsDeparture,
                            R.string.tec_journey_board), spacing(top = 9))
                        addView(stop(leg.to, leg.arrival, leg.exit.liveArrival, leg.exit.gpsArrival,
                            R.string.tec_journey_alight), spacing(top = 6))
                    }
                }
            })
        }
    }

    fun updatePositions(vehicles: Map<TecTripKey, TecVehicle>) {
        vehiclesByTrip = vehicles
        for ((ride, label, chip) in positionLabels) {
            val live = ride.liveVehicle(vehicles) != null
            val status = if (chip == null) {
                if (live) R.string.tec_journey_position_live_full else R.string.tec_journey_position_missing_full
            } else {
                if (live) R.string.tec_journey_position_live else R.string.tec_journey_position_missing
            }
            if (label.tag == status) continue
            label.tag = status
            label.setText(status)
            label.setTextColor(if (live) liveGreen else muted)
            val dot = surface(if (live) liveGreen else muted, 4).apply { setBounds(0, 0, dp(5), dp(5)) }
            label.compoundDrawablePadding = dp(4)
            label.setCompoundDrawablesRelative(dot, null, null, null)
            if (chip != null) {
                val description = if (live) R.string.tec_journey_position_live_full else R.string.tec_journey_position_missing_full
                chip.contentDescription = context.getString(R.string.tec_journey_summary,
                    vehicleName(ride), context.getString(description))
            }
        }
    }

    private fun stop(name: String, time: Long, live: Boolean, gps: Boolean, action: Int) = column().apply {
        val source = context.getString(when {
            gps -> R.string.tec_trip_gps_eta
            live -> R.string.tec_journey_live
            else -> R.string.tec_journey_planned
        })
        addView(text(context.getString(R.string.tec_journey_stop_time, hour(time), source), 13,
            if (live && !gps) context.getColor(R.color.trip_on_time) else muted, bold = true))
        addView(text(context.getString(action, name), 14, ink))
    }

    private fun modeStrip(legs: List<JourneyLeg>) = JourneyLegStrip(context, dp(6)).apply {
        legs.forEachIndexed { index, leg ->
            val color = journeyLegColor(index)
            val chip = LinearLayout(context).apply {
                val chipView = this
                gravity = Gravity.CENTER_VERTICAL
                background = surface(if (leg is JourneyLeg.Walk) soft else accent, 8, color)
                setPadding(dp(6), dp(5), dp(8), dp(5))
                minimumHeight = dp(36)
                addView(glyph(icon(leg), color), LayoutParams(dp(20), dp(20)))
                val caption = when (leg) {
                    is JourneyLeg.Walk -> context.getString(R.string.tec_journey_minutes, minutes(leg.arrival - leg.departure))
                    is JourneyLeg.Ride -> leg.trip.line
                }
                addView(column().apply {
                    addView(text(caption, 13, ink, bold = true))
                    if (leg is JourneyLeg.Ride) {
                        addView(text("", 11, muted, bold = true).also {
                            positionLabels += PositionLabel(leg, it, chipView)
                        })
                    }
                }, LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                    marginStart = dp(5)
                })
                contentDescription = when (leg) {
                    is JourneyLeg.Walk -> context.getString(R.string.tec_journey_walk,
                        minutes(leg.arrival - leg.departure), leg.metres)
                    is JourneyLeg.Ride -> vehicleName(leg)
                }
                ViewCompat.setScreenReaderFocusable(this, true)
            }
            addView(chip, ViewGroup.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        }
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
        } else {
            background = surface(white, 20, color)
            setPadding(dp(2), dp(2), dp(2), dp(2))
        }
    }

    private fun icon(leg: JourneyLeg) = when (leg) {
        is JourneyLeg.Walk -> R.drawable.ic_journey_walk
        is JourneyLeg.Ride -> if (leg.trip.mode == TecMode.METRO) R.drawable.ic_tec_metro else R.drawable.ic_tec_bus
    }

    private fun vehicleName(leg: JourneyLeg.Ride): String = context.getString(R.string.tec_journey_vehicle,
        context.getString(if (leg.trip.mode == TecMode.METRO) R.string.tec_search_metro else R.string.tec_search_bus),
        leg.trip.line)

    private fun action(resource: Int, description: Int, fill: Int, color: Int, icon: Int, click: (Button) -> Unit) =
        Button(context).apply {
            setText(resource)
            contentDescription = context.getString(description)
            setTextColor(color)
            textSize = 14f
            isAllCaps = false
            stateListAnimator = null
            minHeight = dp(48)
            minimumWidth = 0
            background = RippleDrawable(ColorStateList.valueOf(0x25214FE2), surface(fill, 8), surface(white, 8))
            setPadding(dp(7), dp(4), dp(7), dp(4))
            compoundDrawablePadding = dp(4)
            val drawable = context.getDrawable(icon)?.mutate()
            drawable?.setTint(color)
            drawable?.setBounds(0, 0, dp(18), dp(18))
            setCompoundDrawablesRelative(drawable, null, null, null)
            setOnClickListener { click(this) }
        }

    private fun text(value: String, size: Int, color: Int, bold: Boolean = false) = TextView(context).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(color)
        if (bold) setTypeface(typeface, Typeface.BOLD)
    }
    private fun column() = LinearLayout(context).apply { orientation = VERTICAL }
    private fun divider() = View(context).apply { setBackgroundColor(line) }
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

    private data class PositionLabel(val ride: JourneyLeg.Ride, val label: TextView, val chip: View? = null)

    private companion object {
        val clock: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm", Locale.FRANCE).withZone(tecZone)
    }
}

private class JourneyLegStrip(context: Context, private val gap: Int) : ViewGroup(context) {
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        for (index in 0 until childCount) measureChild(getChildAt(index), widthMeasureSpec, heightMeasureSpec)
        val available = if (MeasureSpec.getMode(widthMeasureSpec) == MeasureSpec.UNSPECIFIED) {
            (0 until childCount).sumOf { getChildAt(it).measuredWidth + gap } - gap
        } else MeasureSpec.getSize(widthMeasureSpec)
        val height = placeChips(available, layOut = false)
        setMeasuredDimension(resolveSize(available, widthMeasureSpec), resolveSize(height, heightMeasureSpec))
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        placeChips(right - left, layOut = true)
    }

    private fun placeChips(width: Int, layOut: Boolean): Int {
        var x = 0
        var y = 0
        var rowHeight = 0
        for (index in 0 until childCount) {
            val chip = getChildAt(index)
            if (x > 0 && x + chip.measuredWidth > width) {
                x = 0
                y += rowHeight + gap
                rowHeight = 0
            }
            if (layOut) {
                val start = if (layoutDirection == LAYOUT_DIRECTION_RTL) width - x - chip.measuredWidth else x
                chip.layout(start, y, start + chip.measuredWidth, y + chip.measuredHeight)
            }
            x += chip.measuredWidth + gap
            rowHeight = maxOf(rowHeight, chip.measuredHeight)
        }
        return y + rowHeight
    }
}
