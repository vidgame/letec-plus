package be.letecplus.tec

/**
 * Step-by-step tracking of a journey shown on the map: the active leg, boarding, the alighting alert and the
 * last usable GPS fix. Kept free of Android views so the rules can be tested; the map renders what it holds.
 */
internal class JourneyFollowState {
    var journey: TecJourney? = null
        private set

    /** Index of the active leg; `null` when the journey is only shown, `legs.size` once it is completed. */
    var index: Int? = null
        private set
    var boarded = false
        private set
    var alightingAlertSent = false
        private set
    var fix: TecPoint? = null
        private set
    var accuracy = Float.NaN
        private set
    private var rideProgress: JourneyRideProgress? = null
    private var lastFixMillis = Long.MIN_VALUE

    val isOpen get() = journey != null
    val leg: JourneyLeg? get() = index?.let { journey?.legs?.getOrNull(it) }
    val isActive get() = leg != null

    /** Where the traveller should head now: the end of the walk, or the stop to board at or alight at. */
    val target: TecPoint?
        get() = when (val leg = leg) {
            is JourneyLeg.Walk -> leg.end
            is JourneyLeg.Ride -> (if (boarded) leg.exit else leg.board).stop.point
            null -> null
        }

    fun open(journey: TecJourney, cached: JourneyFollowSnapshot? = null) {
        this.journey = journey
        index = cached?.activeLegIndex
        boarded = cached?.boarded == true
        alightingAlertSent = cached?.alightingAlertSent == true
        clearFix()
    }

    fun close() {
        journey = null
        index = null
    }

    fun clearFix() {
        fix = null
        rideProgress = null
    }

    fun resetRideProgress() {
        rideProgress = null
    }

    /** Moves to leg [next] (or stops following with `null`); returns true when following has ended. */
    fun moveTo(next: Int?): Boolean {
        val journey = journey ?: return false
        index = next
        boarded = false
        rideProgress = null
        alightingAlertSent = false
        val ended = next == null || next == journey.legs.size
        if (ended) {
            clearFix()
            lastFixMillis = Long.MIN_VALUE
        }
        return ended
    }

    fun board() {
        boarded = true
    }

    enum class Toggle { START, STOP, CLOSE }

    /** What the follow button does: start at the first leg, stop following, or close a completed journey. */
    fun toggle(): Toggle? {
        val journey = journey ?: return null
        return when (index) {
            journey.legs.size -> Toggle.CLOSE
            null -> Toggle.START
            else -> Toggle.STOP
        }
    }

    enum class Advance { NEXT_LEG, BOARD }

    /** What the « done » button does on the active leg. */
    fun advance(): Advance? = when (leg) {
        is JourneyLeg.Ride -> if (boarded) Advance.NEXT_LEG else Advance.BOARD
        is JourneyLeg.Walk -> Advance.NEXT_LEG
        null -> null
    }

    /** Outcome of a GPS fix: [boarded] and [alightingAlertSent] changed now, [nextLeg] means the leg is over. */
    data class FixOutcome(val boarded: Boolean = false, val alightingAlertSent: Boolean = false, val nextLeg: Boolean = false)

    /**
     * Applies a GPS fix while following; returns null when it is ignored (not following, inaccurate or out of date).
     * [vehicle] gives the live vehicle of a trip, [approachingExit] raises the alighting alert and says if it was shown.
     */
    fun onLocation(
        point: TecPoint,
        accuracyMetres: Float,
        elapsedMillis: Long,
        speedMetresPerSecond: Float?,
        automatic: Boolean,
        geometry: List<JourneySegment>,
        vehicle: (TecTripKey) -> TecVehicle?,
        approachingExit: (stop: String) -> Boolean,
    ): FixOutcome? {
        val index = index ?: return null
        val leg = leg ?: return null
        if (accuracyMetres !in 0f..80f || elapsedMillis <= lastFixMillis) return null
        lastFixMillis = elapsedMillis
        fix = point
        accuracy = accuracyMetres
        if (leg is JourneyLeg.Walk) {
            return FixOutcome(nextLeg = automatic && leg.reachesEnd(point, accuracyMetres))
        }
        leg as JourneyLeg.Ride
        val event = if (automatic) {
            val progress = rideProgress ?: JourneyRideProgress(leg).also { rideProgress = it }
            val routeShape = geometry.firstOrNull { it.legIndex == index && !it.approximate }?.points.orEmpty()
            progress.update(point, accuracyMetres, elapsedMillis, speedMetresPerSecond, boarded,
                leg.trip.key?.let(vehicle), routeShape)
        } else null
        val boardedNow = event == RideProgressEvent.BOARD
        if (boardedNow) boarded = true
        val alertNow = !alightingAlertSent &&
            leg.alightingProximity(fix, accuracyMetres, boarded) != AlightingProximity.AHEAD &&
            approachingExit(leg.to)
        if (alertNow) alightingAlertSent = true
        return FixOutcome(boardedNow, alertNow, nextLeg = event == RideProgressEvent.ALIGHT)
    }

    /** What to keep so following resumes after the app is closed; null when no leg is active. */
    fun snapshot(geometry: List<JourneySegment>): JourneyFollowSnapshot? {
        val journey = journey ?: return null
        val index = index?.takeIf { it in journey.legs.indices } ?: return null
        return JourneyFollowSnapshot(journey, geometry, index, boarded, alightingAlertSent)
    }
}
