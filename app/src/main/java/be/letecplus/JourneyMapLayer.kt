package be.letecplus

import android.content.Context
import android.graphics.Color
import be.letecplus.tec.JourneySegment
import be.letecplus.tec.TecMode
import be.letecplus.tec.TecPoint
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.android.maps.Style
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.LineString
import org.maplibre.geojson.Point

internal class JourneyMapLayer(private val context: Context) {
    private var source: GeoJsonSource? = null

    fun detach() {
        source = null
    }

    fun install(style: Style) {
        source = GeoJsonSource(SOURCE, FeatureCollection.fromFeatures(emptyList<Feature>())).also(style::addSource)
        val solid = Expression.eq(Expression.get("kind"), Expression.literal("solid"))
        val dotted = Expression.eq(Expression.get("kind"), Expression.literal("dot"))
        style.addLayer(LineLayer("journey-outline", SOURCE).withFilter(solid).withProperties(
            PropertyFactory.lineColor(Color.WHITE), PropertyFactory.lineWidth(10f),
            PropertyFactory.lineCap(Property.LINE_CAP_ROUND), PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
        ))
        style.addLayer(LineLayer("journey-solid", SOURCE).withFilter(solid).withProperties(
            PropertyFactory.lineColor(Expression.toColor(Expression.get("tone"))), PropertyFactory.lineWidth(6f),
            PropertyFactory.lineCap(Property.LINE_CAP_ROUND), PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
        ))
        style.addLayer(CircleLayer("journey-dots", SOURCE).withFilter(dotted).withProperties(
            PropertyFactory.circleRadius(3f), PropertyFactory.circleColor(Expression.toColor(Expression.get("tone"))),
            PropertyFactory.circleStrokeWidth(1f), PropertyFactory.circleStrokeColor(Color.WHITE),
        ))
        style.addLayer(CircleLayer("journey-stops", SOURCE)
            .withFilter(Expression.eq(Expression.get("kind"), Expression.literal("stop"))).withProperties(
                PropertyFactory.circleRadius(6f), PropertyFactory.circleColor(context.getColor(R.color.explorer_lime)),
                PropertyFactory.circleStrokeWidth(2f), PropertyFactory.circleStrokeColor(context.getColor(R.color.explorer_forest)),
            ))
    }

    fun render(segments: List<JourneySegment>) {
        val features = mutableListOf<Feature>()
        segments.forEach { segment ->
            val color = context.getColor(when {
                segment.mode == TecMode.METRO -> R.color.journey_metro
                segment.approximate -> R.color.explorer_muted
                else -> R.color.explorer_forest
            })
            val tone = "#%06X".format(color and 0xFFFFFF)
            if (segment.approximate) {
                features += dottedPath(segment.points).map {
                    Feature.fromGeometry(it).apply {
                        addStringProperty("kind", "dot")
                        addStringProperty("tone", tone)
                    }
                }
            } else {
                val points = segment.points.map { Point.fromLngLat(it.longitude, it.latitude) }
                features += Feature.fromGeometry(LineString.fromLngLats(points)).apply {
                    addStringProperty("kind", "solid")
                    addStringProperty("tone", tone)
                }
            }
        }
        segments.flatMap { listOf(it.points.first(), it.points.last()) }.distinct().forEach {
            features += Feature.fromGeometry(Point.fromLngLat(it.longitude, it.latitude)).apply {
                addStringProperty("kind", "stop")
            }
        }
        source?.setGeoJson(FeatureCollection.fromFeatures(features))
    }

    private fun dottedPath(points: List<TecPoint>): List<Point> {
        val edges = points.zipWithNext()
        val total = edges.sumOf { (start, end) -> start.distanceKm(end) }
        val spacing = maxOf(0.025, total / 180)
        val dots = mutableListOf<Point>()
        var next = minOf(spacing, total / 2)
        for ((start, end) in edges) {
            val length = start.distanceKm(end)
            if (length == 0.0) continue
            while (next < length) {
                val fraction = next / length
                dots += Point.fromLngLat(
                    start.longitude + (end.longitude - start.longitude) * fraction,
                    start.latitude + (end.latitude - start.latitude) * fraction,
                )
                next += spacing
            }
            next -= length
        }
        return dots
    }

    private companion object {
        const val SOURCE = "tec-itinerary"
    }
}
