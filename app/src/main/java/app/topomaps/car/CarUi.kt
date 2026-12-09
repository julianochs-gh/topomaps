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
        val b = Step.Builder(cue(s)).setManeuver(maneuver(ctx, s))
        if (s.name.isNotEmpty()) b.setRoad(s.name)
        return b.build()
    }

    // ---- sign-like cue: [71] [A 7] Göttingen / Hannover ----
    private val signCache = HashMap<String, CarIcon>()

    private fun sign(text: String, bg: Int, fg: Int, border: Int?): CarIcon = signCache.getOrPut("$text|$bg") {
        val p = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
            textSize = 44f; typeface = android.graphics.Typeface.DEFAULT_BOLD; color = fg
        }
        val w = (p.measureText(text) + 28).toInt()
        val h = 60
        val bmp = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888)
        val c = android.graphics.Canvas(bmp)
        val r = android.graphics.RectF(2f, 2f, w - 2f, h - 2f)
        c.drawRoundRect(r, 10f, 10f, android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply { color = bg })
        if (border != null) c.drawRoundRect(r, 10f, 10f, android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
            color = border; style = android.graphics.Paint.Style.STROKE; strokeWidth = 4f })
        c.drawText(text, 14f, h / 2f - (p.descent() + p.ascent()) / 2f, p)
        CarIcon.Builder(IconCompat.createWithBitmap(bmp)).build()
    }

    private fun shield(ref: String): CarIcon = when {
        Regex("^A\\s?\\d").containsMatchIn(ref) -> sign(ref, 0xFF1F5FBF.toInt(), 0xFFFFFFFF.toInt(), null)
        Regex("^B\\s?\\d").containsMatchIn(ref) -> sign(ref, 0xFFF6C400.toInt(), 0xFF111111.toInt(), null)
        else -> sign(ref, 0xFFFFFFFF.toInt(), 0xFF111111.toInt(), 0xFF555555.toInt())
    }

    private fun cue(s: RouteStep): CharSequence {
        var refs = emptyList<String>()
        var dest = ""
        if (s.destinations.isNotEmpty()) {
            val parts = s.destinations.split(":")
            if (parts.size > 1) { refs = parts[0].split(",").map { it.trim() }.filter { it.isNotEmpty() }; dest = parts.drop(1).joinToString(":") }
            else dest = parts[0]
        }
        if (refs.isEmpty() && s.ref.isNotEmpty()) refs = s.ref.split(";").map { it.trim() }.filter { it.isNotEmpty() }
        val destText = dest.split(",").map { it.trim() }.filter { it.isNotEmpty() }.take(3).joinToString(" / ")
        val exit = s.exits.split(";").firstOrNull()?.trim().orEmpty()
        if (exit.isEmpty() && refs.isEmpty()) return s.text
        val sb = android.text.SpannableStringBuilder()
        fun icon(ic: CarIcon) {
            val start = sb.length
            sb.append("\u00a0")
            sb.setSpan(androidx.car.app.model.CarIconSpan.create(ic, androidx.car.app.model.CarIconSpan.ALIGN_CENTER),
                start, sb.length, android.text.Spanned.SPAN_INCLUSIVE_EXCLUSIVE)
            sb.append(" ")
        }
        if (exit.isNotEmpty()) icon(sign(exit, 0x00000000, 0xFFFFFFFF.toInt(), 0xFFFFFFFF.toInt()))
        refs.take(2).forEach { icon(shield(it)) }
        sb.append(if (destText.isNotEmpty()) destText else s.text)
        return sb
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
