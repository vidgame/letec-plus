package be.letecplus

import android.content.Context
import android.graphics.Color
import androidx.core.graphics.drawable.toBitmap
import be.letecplus.tec.JourneySegment
import be.letecplus.tec.TecPoint
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.LineString
import org.maplibre.geojson.Point

private val journeyLegColors = intArrayOf(
    0xFF214FE2.toInt(), 0xFFB24518.toInt(), 0xFF126744.toInt(), 0xFF6737AA.toInt(),
    0xFF137885.toInt(), 0xFFAF2C61.toInt(), 0xFF645216.toInt(),
)

internal fun journeyLegColor(index: Int): Int = journeyLegColors[index % journeyLegColors.size]

internal class JourneyMapLayer(private val context: Context) {
    private var source: GeoJsonSource? = null

    fun detach() {
        source = null
    }

    fun install(style: Style) {
        source = GeoJsonSource(SOURCE, FeatureCollection.fromFeatures(emptyList<Feature>())).also(style::addSource)
        val solid = filter("ride")
        val approximate = filter("approximate")
        val walking = filter("walk")
        val color = Expression.toColor(Expression.get("tone"))
        val opacity = Expression.get("opacity")
        style.addLayer(LineLayer("journey-outline", SOURCE)
            .withFilter(Expression.any(solid, approximate, walking)).withProperties(
                PropertyFactory.lineColor(Color.WHITE), PropertyFactory.lineWidth(9f),
                PropertyFactory.lineOpacity(opacity),
                PropertyFactory.lineCap(Property.LINE_CAP_ROUND), PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
            ))
        style.addLayer(LineLayer("journey-solid", SOURCE).withFilter(solid).withProperties(
            PropertyFactory.lineColor(color), PropertyFactory.lineWidth(6f), PropertyFactory.lineOpacity(opacity),
            PropertyFactory.lineCap(Property.LINE_CAP_ROUND), PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
        ))
        style.addLayer(LineLayer("journey-approximate", SOURCE).withFilter(approximate).withProperties(
            PropertyFactory.lineColor(color), PropertyFactory.lineWidth(5f), PropertyFactory.lineOpacity(opacity),
            PropertyFactory.lineDasharray(arrayOf(2f, 2f)), PropertyFactory.lineCap(Property.LINE_CAP_ROUND),
            PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
        ))
        style.addLayer(LineLayer("journey-walk", SOURCE).withFilter(walking).withProperties(
            PropertyFactory.lineColor(color), PropertyFactory.lineWidth(4f), PropertyFactory.lineOpacity(opacity),
            PropertyFactory.lineDasharray(arrayOf(0.3f, 2f)), PropertyFactory.lineCap(Property.LINE_CAP_ROUND),
            PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
        ))
        style.addLayer(CircleLayer("journey-stops", SOURCE)
            .withFilter(filter("stop")).withProperties(
                PropertyFactory.circleRadius(5f), PropertyFactory.circleColor(Color.WHITE),
                PropertyFactory.circleStrokeWidth(2f), PropertyFactory.circleStrokeColor(color),
                PropertyFactory.circleOpacity(opacity), PropertyFactory.circleStrokeOpacity(opacity),
            ))
    }

    fun installDestination(style: Style) {
        style.addImage(DESTINATION, requireNotNull(context.getDrawable(R.drawable.ic_destination_marker)).toBitmap())
        style.addLayer(SymbolLayer("journey-arrival", SOURCE)
            .withFilter(filter("arrival")).withProperties(
                PropertyFactory.iconImage(DESTINATION), PropertyFactory.iconAnchor(Property.ICON_ANCHOR_BOTTOM),
                PropertyFactory.iconAllowOverlap(true), PropertyFactory.iconIgnorePlacement(true),
            ))
    }

    fun render(segments: List<JourneySegment>, destination: TecPoint?, activeLegIndex: Int? = null) {
        val ready = source ?: return
        val features = mutableListOf<Feature>()
        val stops = mutableMapOf<TecPoint, JourneySegment>()
        for (segment in segments) {
            if (segment.points.size < 2) continue
            val kind = when {
                segment.mode == null -> "walk"
                segment.approximate -> "approximate"
                else -> "ride"
            }
            val points = segment.points.map { it.geoJson() }
            features += Feature.fromGeometry(LineString.fromLngLats(points)).apply {
                style(kind, segment.legIndex, activeLegIndex)
            }
            stops[segment.points.first()] = segment
            stops[segment.points.last()] = segment
        }
        for ((point, segment) in stops) {
            if (point == destination) continue
            features += Feature.fromGeometry(point.geoJson()).apply { style("stop", segment.legIndex, activeLegIndex) }
        }
        if (destination != null) {
            features += Feature.fromGeometry(destination.geoJson()).apply {
                addStringProperty("kind", "arrival")
            }
        }
        ready.setGeoJson(FeatureCollection.fromFeatures(features))
    }

    private fun filter(kind: String) = Expression.eq(Expression.get("kind"), Expression.literal(kind))

    private fun Feature.style(kind: String, legIndex: Int, activeLegIndex: Int?) {
        addStringProperty("kind", kind)
        addStringProperty("tone", "#%06X".format(journeyLegColor(legIndex) and 0xFFFFFF))
        addNumberProperty("opacity", if (activeLegIndex != null && legIndex < activeLegIndex) 0.45 else 1.0)
    }

    private fun TecPoint.geoJson() = Point.fromLngLat(longitude, latitude)

    private companion object {
        const val SOURCE = "tec-itinerary"
        const val DESTINATION = "tec-itinerary-destination"
    }
}
