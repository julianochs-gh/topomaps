package app.topomaps.car

import androidx.car.app.CarContext
import androidx.car.app.model.CarColor
import androidx.car.app.model.CarIcon
import androidx.car.app.model.DateTimeWithZone
import androidx.car.app.model.Distance
import androidx.car.app.navigation.model.Maneuver
import androidx.car.app.navigation.model.Step
import androidx.car.app.navigation.model.TravelEstimate
import androidx.core.graphics.drawable.IconCompat
import app.topomaps.R
import app.topomaps.nav.RouteStep
import java.util.TimeZone
import kotlin.math.roundToInt

object CarUi {

    /** Maneuver icon: drawn white on our own guidance card. */
    fun icon(ctx: CarContext, res: Int): CarIcon =
        CarIcon.Builder(IconCompat.createWithResource(ctx, res)).build()

    /** Button icon: tinted by the host so it reads in day and night mode. */
    fun buttonIcon(ctx: CarContext, res: Int): CarIcon =
        CarIcon.Builder(IconCompat.createWithResource(ctx, res)).setTint(CarColor.DEFAULT).build()

    fun distance(m: Double): Distance = when {
        m >= 10_000 -> Distance.create((m / 1000).roundToInt().toDouble(), Distance.UNIT_KILOMETERS)
        m >= 1000 -> Distance.create(((m / 100).roundToInt() / 10.0), Distance.UNIT_KILOMETERS_P1)
        m >= 100 -> Distance.create(((m / 50).roundToInt() * 50).toDouble(), Distance.UNIT_METERS)
        else -> Distance.create(((m / 10).roundToInt() * 10).coerceAtLeast(0).toDouble(), Distance.UNIT_METERS)
    }

    fun travelEstimate(remainingM: Double, remainingS: Double): TravelEstimate {
        val arrival = System.currentTimeMillis() + (remainingS * 1000).toLong()
        return TravelEstimate.Builder(
            distance(remainingM),
            DateTimeWithZone.create(arrival, TimeZone.getDefault()),
        ).setRemainingTimeSeconds(remainingS.toLong().coerceAtLeast(0)).build()
    }

    fun step(ctx: CarContext, s: RouteStep): Step {
        val b = Step.Builder(s.text).setManeuver(maneuver(ctx, s))
        if (s.name.isNotEmpty()) b.setRoad(s.name)
        return b.build()
    }

    private fun maneuver(ctx: CarContext, s: RouteStep): Maneuver {
        val left = s.modifier?.contains("left") == true
        val right = s.modifier?.contains("right") == true
        var exit: Int? = null
        val (type, iconRes) = when (s.type) {
            "depart" -> Maneuver.TYPE_DEPART to R.drawable.ic_m_straight
            "arrive" -> when {
                left -> Maneuver.TYPE_DESTINATION_LEFT
                right -> Maneuver.TYPE_DESTINATION_RIGHT
                else -> Maneuver.TYPE_DESTINATION
            } to R.drawable.ic_m_arrive
            "roundabout", "rotary", "roundabout turn" ->
                if (s.exit != null && s.exit > 0) {
                    exit = s.exit
                    Maneuver.TYPE_ROUNDABOUT_ENTER_AND_EXIT_CCW to R.drawable.ic_m_roundabout
                } else Maneuver.TYPE_ROUNDABOUT_ENTER_CCW to R.drawable.ic_m_roundabout
            "exit roundabout", "exit rotary" -> Maneuver.TYPE_ROUNDABOUT_EXIT_CCW to R.drawable.ic_m_roundabout
            "merge" -> Maneuver.TYPE_MERGE_SIDE_UNSPECIFIED to R.drawable.ic_m_straight
            "on ramp" -> (if (left) Maneuver.TYPE_ON_RAMP_NORMAL_LEFT else Maneuver.TYPE_ON_RAMP_NORMAL_RIGHT) to
                (if (left) R.drawable.ic_m_slight_left else R.drawable.ic_m_slight_right)
            "off ramp" -> (if (left) Maneuver.TYPE_OFF_RAMP_NORMAL_LEFT else Maneuver.TYPE_OFF_RAMP_NORMAL_RIGHT) to
                (if (left) R.drawable.ic_m_slight_left else R.drawable.ic_m_slight_right)
            "fork" -> (if (left) Maneuver.TYPE_FORK_LEFT else Maneuver.TYPE_FORK_RIGHT) to
                (if (left) R.drawable.ic_m_slight_left else R.drawable.ic_m_slight_right)
            else -> byModifier(s.modifier)
        }
        val b = Maneuver.Builder(type).setIcon(icon(ctx, iconRes))
        exit?.let { b.setRoundaboutExitNumber(it) }
        return b.build()
    }

    private fun byModifier(m: String?): Pair<Int, Int> = when (m) {
        "left" -> Maneuver.TYPE_TURN_NORMAL_LEFT to R.drawable.ic_m_left
        "right" -> Maneuver.TYPE_TURN_NORMAL_RIGHT to R.drawable.ic_m_right
        "slight left" -> Maneuver.TYPE_TURN_SLIGHT_LEFT to R.drawable.ic_m_slight_left
        "slight right" -> Maneuver.TYPE_TURN_SLIGHT_RIGHT to R.drawable.ic_m_slight_right
        "sharp left" -> Maneuver.TYPE_TURN_SHARP_LEFT to R.drawable.ic_m_sharp_left
        "sharp right" -> Maneuver.TYPE_TURN_SHARP_RIGHT to R.drawable.ic_m_sharp_right
        "uturn" -> Maneuver.TYPE_U_TURN_LEFT to R.drawable.ic_m_uturn
        else -> Maneuver.TYPE_STRAIGHT to R.drawable.ic_m_straight
    }
}
