package app.topomaps.nav

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.Locale
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

data class LngLat(val lon: Double, val lat: Double)

data class Place(val name: String, val sub: String, val coord: LngLat, val rank: Int = 0)

/** A saved route from the phone: points in order; a null place means "my location". */
data class SavedRoute(val name: String, val points: List<Place?>)

data class RouteStep(
    val type: String,
    val modifier: String?,
    val exit: Int?,
    val name: String,
    val exits: String = "",
    val last: Boolean = true,
    val ref: String = "",
    val destinations: String = "",
    val duration: Double,
    val at: Double,            // distance along route of the maneuver (m)
    val coord: LngLat,
    /** roundabout: exit direction relative to the way in (0 = straight on, 90 = right …) */
    val exitAngle: Double? = null,
    /** lanes at the maneuver, left to right */
    val lanes: List<LaneInfo> = emptyList(),
) {
    val text: String get() = Instructions.text(this)
}

data class LaneInfo(val indications: List<String>, val valid: Boolean)

class Route(
    val coords: List<LngLat>,
    val cum: DoubleArray,
    val steps: List<RouteStep>,
    val distance: Double,
    val duration: Double,
    /** speed limit per segment in km/h; -1 = no limit, 0 = unknown; null if unavailable */
    val maxspeeds: IntArray?,
    /** German motorway ids on the route, e.g. "A7" */
    val refs: List<String>,
) {
    val total: Double get() = cum.last()

    fun maxspeedsJson(): String = maxspeeds?.joinToString(",", "[", "]") ?: "null"

    fun refsJson(): String = refs.joinToString(",", "[", "]") { JSONObject.quote(it) }

    fun coordsJson(): String = coords.joinToString(",", "[", "]") {
        String.format(Locale.US, "[%.6f,%.6f]", it.lon, it.lat)
    }
}

data class Progress(
    val step: RouteStep,
    val after: RouteStep?,
    val distToStep: Double,
    val remaining: Double,
    val timeRemaining: Double,
    val offRoute: Boolean,
    val arrived: Boolean,
)

object Geo {
    private const val R = 6371008.8
    private fun rad(d: Double) = Math.toRadians(d)

    fun dist(a: LngLat, b: LngLat): Double {
        val dLat = rad(b.lat - a.lat)
        val dLon = rad(b.lon - a.lon)
        val h = sin(dLat / 2).let { it * it } +
            cos(rad(a.lat)) * cos(rad(b.lat)) * sin(dLon / 2).let { it * it }
        return 2 * R * asin(min(1.0, sqrt(h)))
    }

    fun bearing(a: LngLat, b: LngLat): Double {
        val y = sin(rad(b.lon - a.lon)) * cos(rad(b.lat))
        val x = cos(rad(a.lat)) * sin(rad(b.lat)) - sin(rad(a.lat)) * cos(rad(b.lat)) * cos(rad(b.lon - a.lon))
        return (Math.toDegrees(Math.atan2(y, x)) + 360) % 360
    }

    /** returns Pair(t in 0..1, distance in m) */
    fun project(p: LngLat, a: LngLat, b: LngLat): Pair<Double, Double> {
        val k = cos(rad(p.lat))
        val ax = a.lon * k; val ay = a.lat
        val bx = b.lon * k; val by = b.lat
        val px = p.lon * k; val py = p.lat
        val dx = bx - ax; val dy = by - ay
        val len2 = dx * dx + dy * dy
        var t = if (len2 > 0) ((px - ax) * dx + (py - ay) * dy) / len2 else 0.0
        t = t.coerceIn(0.0, 1.0)
        val q = LngLat(a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t)
        return t to dist(p, q)
    }
}

object Http {
    fun getText(url: String, timeoutMs: Int = 15_000): String {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = minOf(10_000, timeoutMs)
        c.readTimeout = timeoutMs
        c.setRequestProperty("User-Agent", "TopoMaps-Android/0.3 (github.com/julianochs-gh/topomaps)")
        c.setRequestProperty("Accept", "application/json")
        try {
            val code = c.responseCode
            if (code !in 200..299) throw RuntimeException("HTTP $code")
            return c.inputStream.bufferedReader().use { it.readText() }
        } finally {
            c.disconnect()
        }
    }

    fun getJson(url: String): JSONObject {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 10_000
        c.readTimeout = 15_000
        c.setRequestProperty("User-Agent", "TopoMaps-Android/0.1 (github.com/julianochs-gh/topomaps)")
        c.setRequestProperty("Accept", "application/json")
        try {
            val code = c.responseCode
            if (code !in 200..299) throw RuntimeException("HTTP $code")
            return JSONObject(c.inputStream.bufferedReader().use { it.readText() })
        } finally {
            c.disconnect()
        }
    }
}

object Geocoder {
    private const val URL_BASE = "https://photon.komoot.io/api/"

    /** Photon at once, Nominatim joins after 1.2 s if Photon has not answered; first useful answer wins. */
    private val PLACE_RANK = mapOf("city" to 5, "state" to 5, "town" to 4, "municipality" to 3, "village" to 2, "suburb" to 1, "hamlet" to 1, "locality" to 1)

    /** "Bremen" means the city, not the village near Soest: biggest exact name match first. */
    private fun rerank(q: String, list: List<Place>): List<Place> {
        fun n(s: String) = s.lowercase().trim().replace(Regex("\\s+"), " ")
        val best = list.filter { n(it.name) == n(q) && it.rank > 0 }.maxByOrNull { it.rank } ?: return list
        if (list.first() === best || list.first().rank >= best.rank) return list
        return listOf(best) + list.filter { it !== best }
    }

    fun search(q: String, near: LngLat?): List<Place> = rerank(q, searchHedged(q, near))

    private fun searchHedged(q: String, near: LngLat?): List<Place> {
        val results = java.util.concurrent.LinkedBlockingQueue<Result<List<Place>>>()
        Thread { results.put(runCatching { searchPhoton(q, near) }) }.start()
        var first = results.poll(2000, java.util.concurrent.TimeUnit.MILLISECONDS)
        if (first != null && first.getOrNull()?.isNotEmpty() == true) return first.getOrThrow()
        Thread { results.put(runCatching { searchNominatim(q, near) }) }.start()
        var waiting = if (first == null) 2 else 1
        var fallback: Result<List<Place>>? = first
        while (waiting > 0) {
            val r = results.poll(10, java.util.concurrent.TimeUnit.SECONDS) ?: break
            waiting--
            if (r.getOrNull()?.isNotEmpty() == true) return r.getOrThrow()
            if (fallback == null || fallback.isFailure) fallback = r
        }
        return fallback?.getOrThrow() ?: throw RuntimeException("Suche nicht erreichbar")
    }

    private fun searchNominatim(q: String, near: LngLat?): List<Place> {
        val sb = StringBuilder("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&addressdetails=1&accept-language=de&q=")
            .append(URLEncoder.encode(q, "UTF-8"))
        if (near != null && q.any { it.isDigit() }) sb.append(String.format(Locale.US, "&viewbox=%.3f,%.3f,%.3f,%.3f", near.lon - 1, near.lat + 0.6, near.lon + 1, near.lat - 0.6))
        val arr = org.json.JSONArray(Http.getText(sb.toString(), 8_000))
        val out = ArrayList<Place>()
        for (i in 0 until arr.length()) {
            val r = arr.getJSONObject(i)
            val a = r.optJSONObject("address") ?: JSONObject()
            val name = r.optString("name")
                .ifEmpty { a.optString("road").let { rd -> if (rd.isEmpty()) "" else rd + a.optString("house_number").let { if (it.isEmpty()) "" else " $it" } } }
                .ifEmpty { r.optString("display_name").substringBefore(",") }.ifEmpty { "Ort" }
            val street = a.optString("road").let { if (it.isEmpty()) "" else it + a.optString("house_number").let { n -> if (n.isEmpty()) "" else " $n" } }
            val city = listOf("city", "town", "village", "municipality").map { a.optString(it) }.firstOrNull { it.isNotEmpty() } ?: ""
            val rank = PLACE_RANK[r.optString("addresstype").ifEmpty { r.optString("type") }] ?: 0
            val sub = listOf(street, a.optString("postcode"), city, if (rank > 0) a.optString("county") else "", a.optString("state"), a.optString("country"))
                .filter { it.isNotEmpty() && it != name }.distinct().joinToString(", ")
            out += Place(name, sub, LngLat(r.optString("lon").toDouble(), r.optString("lat").toDouble()), rank)
        }
        return out
    }

    /** Biased to where we are, plus one unbiased query so well-known places are always among the results. */
    private fun searchPhoton(q: String, near: LngLat?): List<Place> {
        if (near == null) return searchPhoton1(q, null)
        var wide: List<Place> = emptyList()
        val t = Thread { wide = try { searchPhoton1(q, null) } catch (_: Exception) { emptyList() } }.also { it.start() }
        val a = searchPhoton1(q, near)
        t.join(6000)
        val seen = a.map { String.format(Locale.US, "%.3f,%.3f", it.coord.lon, it.coord.lat) }.toSet()
        return a + wide.filter { it.rank >= 3 && String.format(Locale.US, "%.3f,%.3f", it.coord.lon, it.coord.lat) !in seen }
    }

    private fun searchPhoton1(q: String, near: LngLat?): List<Place> {
        val sb = StringBuilder(URL_BASE)
            .append("?q=").append(URLEncoder.encode(q, "UTF-8"))
            .append("&limit=8&lang=de&location_bias_scale=0.5&zoom=10")
        if (near != null) sb.append(String.format(Locale.US, "&lat=%.5f&lon=%.5f", near.lat, near.lon))
        val feats = JSONObject(Http.getText(sb.toString(), 5_000)).getJSONArray("features")
        val out = ArrayList<Place>()
        for (i in 0 until feats.length()) {
            val f = feats.getJSONObject(i)
            val p = f.getJSONObject("properties")
            val c = f.getJSONObject("geometry").getJSONArray("coordinates")
            val name = p.optString("name").ifEmpty { p.optString("street").let { s -> if (s.isEmpty()) "Ort" else s + p.optString("housenumber").let { if (it.isEmpty()) "" else " $it" } } }
            val street = p.optString("street").let { s ->
                if (s.isEmpty()) "" else s + p.optString("housenumber").let { if (it.isEmpty()) "" else " $it" }
            }
            val city = listOf("city", "town", "village").map { p.optString(it) }.firstOrNull { it.isNotEmpty() } ?: ""
            val rank = if (p.optString("osm_key") == "place") PLACE_RANK[p.optString("osm_value")] ?: 0
                else if (p.optString("type") == "city" || p.optString("type") == "state") 5 else 0
            val sub = listOf(street, p.optString("postcode"), city, if (rank > 0) p.optString("county") else "", p.optString("state"), p.optString("country"))
                .filter { it.isNotEmpty() && it != name }.distinct().joinToString(", ")
            out += Place(name, sub, LngLat(c.getDouble(0), c.getDouble(1)), rank)
        }
        return out
    }
}

object Router {
    private const val URL_BASE = "https://routing.openstreetmap.de/routed-car/route/v1/driving/"

    fun route(from: LngLat, to: LngLat): Route = route(listOf(from, to))

    /**
     * Route through all points in order (start, stops…, destination). [bearing] is the current
     * heading: the route then starts on our carriageway, in our direction. U-turns at stops allowed.
     */
    fun route(points: List<LngLat>, bearing: Float? = null): Route = routes(points, bearing, false).first()

    /** Main route first; with [alternatives] (only between two points) up to two more. */
    fun routes(points: List<LngLat>, bearing: Float? = null, alternatives: Boolean = false): List<Route> {
        return fetch(points, bearing, alternatives && points.size == 2, false)
    }

    /** The server returns no alternatives: probe detours through points left/right of the main route. */
    fun detours(from: LngLat, to: LngLat, best: Route, bearing: Float? = null): List<Route> {
        val main = listOf(best)
        val d = Geo.dist(from, to)
        val dx = (to.lon - from.lon) * Math.cos(Math.toRadians((from.lat + to.lat) / 2)); val dy = to.lat - from.lat
        val len = Math.hypot(dx, dy).takeIf { it > 0 } ?: return emptyList()
        val px = -dy / len; val py = dx / len // unit perpendicular (in "metric degrees")
        val vias = listOf(0.5 to 0.22, 0.5 to -0.22, 0.33 to 0.18, 0.33 to -0.18, 0.67 to 0.18, 0.67 to -0.18).map { (f, k) ->
            val mid = best.coords[((best.coords.size - 1) * f).toInt()]
            val off = (d * k).coerceIn(-40000.0, 40000.0).let { if (Math.abs(it) < 2000) Math.signum(it) * 2000 else it }
            val deg = off / 111320.0
            LngLat(mid.lon + px * deg / Math.cos(Math.toRadians(mid.lat)), mid.lat + py * deg)
        }
        // two at a time (the public server throttles bursts), stop once two good ones are found
        val out = ArrayList(main)
        for (pair in vias.chunked(2)) {
            if (out.size >= 3) break
            val found = java.util.Collections.synchronizedList(ArrayList<Route>())
            val threads = pair.map { v ->
                Thread {
                    try { fetch(listOf(from, v, to), bearing, false, true).firstOrNull()?.let { found += it } } catch (_: Exception) { }
                }.also { it.start() }
            }
            val until = System.currentTimeMillis() + 9000
            threads.forEach { it.join(maxOf(1L, until - System.currentTimeMillis())) }
            for (c in found.toList().sortedBy { it.duration }) {
                if (out.size >= 3) break
                if (c.duration > best.duration * 1.5 || c.distance > best.distance * 1.6) continue
                if (out.any { shared(c, it) > 0.8 }) continue
                out += c
            }
        }
        return out.drop(1).sortedBy { it.duration }
    }

    /** Share of [a]'s length that runs along [b] (coarse grid match, ~80 m). */
    private fun shared(a: Route, b: Route): Double {
        val cells = HashSet<Long>()
        fun key(x: Int, y: Int) = x.toLong() * 4_000_000L + y
        for (i in 1 until b.coords.size) {
            val p = b.coords[i - 1]; val q = b.coords[i]
            val n = (Geo.dist(p, q) / 40).toInt() + 1
            for (k in 0..n) {
                val t = k.toDouble() / n
                cells += key(((p.lon + (q.lon - p.lon) * t) / 0.001).toInt(), ((p.lat + (q.lat - p.lat) * t) / 0.0007).toInt())
            }
        }
        var on = 0.0; var all = 0.0
        for (i in 1 until a.coords.size) {
            val p = a.coords[i - 1]; val q = a.coords[i]
            val seg = Geo.dist(p, q); all += seg
            val x = ((p.lon + q.lon) / 2 / 0.001).toInt(); val y = ((p.lat + q.lat) / 2 / 0.0007).toInt()
            var hit = false
            for (ix in -1..1) for (iy in -1..1) if (key(x + ix, y + iy) in cells) hit = true
            if (hit) on += seg
        }
        return if (all > 0) on / all else 1.0
    }

    private fun fetch(points: List<LngLat>, bearing: Float?, alt: Boolean, viaDetour: Boolean): List<Route> {
        var url = URL_BASE + points.joinToString(";") { String.format(Locale.US, "%.6f,%.6f", it.lon, it.lat) } +
            "?overview=full&geometries=geojson&steps=true&alternatives=${if (alt) "3" else "false"}&continue_straight=${viaDetour}"
        if (bearing != null) {
            url += "&bearings=" + (listOf("${((bearing.toInt() % 360) + 360) % 360},45") + points.drop(1).map { "" }).joinToString(";")
            url += "&radiuses=" + (listOf("60") + points.drop(1).map { "unlimited" }).joinToString(";")
        }
        val j = try {
            Http.getJson("$url&annotations=maxspeed")
        } catch (e: Exception) {
            Http.getJson(url) // server without maxspeed annotations
        }
        if (j.optString("code") != "Ok") throw RuntimeException("Keine Route gefunden")
        val routes = j.getJSONArray("routes")
        if (routes.length() == 0) throw RuntimeException("Keine Route gefunden")
        val out = ArrayList<Route>()
        for (ri in 0 until minOf(3, routes.length())) {
        val rt = routes.getJSONObject(ri)

        val ca = rt.getJSONObject("geometry").getJSONArray("coordinates")
        val coords = ArrayList<LngLat>(ca.length())
        for (i in 0 until ca.length()) {
            val p = ca.getJSONArray(i)
            coords += LngLat(p.getDouble(0), p.getDouble(1))
        }
        val cum = DoubleArray(coords.size)
        for (i in 1 until coords.size) cum[i] = cum[i - 1] + Geo.dist(coords[i - 1], coords[i])

        val steps = ArrayList<RouteStep>()
        val refs = LinkedHashSet<String>()
        val refRx = Regex("""\bA\s?(\d{1,3})\b""")
        var searchFrom = 0
        val legs = rt.getJSONArray("legs")
        val speeds = ArrayList<Int>()
        var speedsOk = true
        for (l in 0 until legs.length()) {
            val ms = legs.getJSONObject(l).optJSONObject("annotation")?.optJSONArray("maxspeed")
            if (ms == null) { speedsOk = false; break }
            for (i in 0 until ms.length()) {
                val m = ms.optJSONObject(i)
                speeds += when {
                    m == null -> 0
                    m.optBoolean("none") -> -1
                    m.has("speed") -> {
                        val v = m.optDouble("speed")
                        (if (m.optString("unit") == "mph") v * 1.609 else v).toInt()
                    }
                    else -> 0
                }
            }
        }
        for (l in 0 until legs.length()) {
            val sa = legs.getJSONObject(l).getJSONArray("steps")
            for (s in 0 until sa.length()) {
                val st = sa.getJSONObject(s)
                val m = st.getJSONObject("maneuver")
                // a detour point is not a stop: no "arrive"/"depart" there
                if (viaDetour && ((m.optString("type") == "arrive" && l < legs.length() - 1) || (m.optString("type") == "depart" && l > 0))) continue
                val loc = m.getJSONArray("location").let { LngLat(it.getDouble(0), it.getDouble(1)) }
                var best = searchFrom
                var bd = Double.MAX_VALUE
                for (i in searchFrom until coords.size) {
                    val d = Geo.dist(loc, coords[i])
                    if (d < bd) { bd = d; best = i }
                    if (bd < 1 && i > best + 3) break
                }
                searchFrom = best
                val name = st.optString("name").ifEmpty { st.optString("ref") }
                for (t in listOf(st.optString("ref"), st.optString("name"))) {
                    refRx.findAll(t).forEach { refs += "A" + it.groupValues[1] }
                }
                steps += RouteStep(
                    type = m.optString("type"),
                    modifier = m.optString("modifier").ifEmpty { null },
                    exit = if (m.has("exit")) m.optInt("exit") else null,
                    name = name,
                    exits = st.optString("exits"),
                    last = l == legs.length() - 1,
                    ref = st.optString("ref"),
                    destinations = st.optString("destinations"),
                    duration = st.optDouble("duration", 0.0),
                    at = cum[best],
                    coord = loc,
                    exitAngle = run {
                        val t = m.optString("type")
                        if (!(t.contains("roundabout") || t.contains("rotary")) || t.startsWith("exit") || !m.has("bearing_before")) return@run null
                        val target = cum[best] + st.optDouble("distance", 0.0)
                        var j = best; while (j < coords.size - 1 && cum[j] < target) j++
                        var k = j; while (k < coords.size - 1 && cum[k] < cum[j] + 25) k++
                        if (k > j) (Geo.bearing(coords[j], coords[k]) - m.optDouble("bearing_before") + 720) % 360 else null
                    },
                    lanes = st.optJSONArray("intersections")?.optJSONObject(0)?.optJSONArray("lanes")?.let { la ->
                        (0 until la.length()).map { i ->
                            val o = la.getJSONObject(i)
                            val ind = o.optJSONArray("indications")
                            LaneInfo((0 until (ind?.length() ?: 0)).map { ind!!.getString(it) }, o.optBoolean("valid"))
                        }
                    } ?: emptyList(),
                )
            }
        }
        val maxspeeds = if (speedsOk && speeds.size == coords.size - 1) speeds.toIntArray() else null
        out += Route(
            coords, cum, steps, rt.getDouble("distance"), rt.getDouble("duration"),
            maxspeeds, refs.toList(),
        )
        }
        return out
    }
}

class Tracker(private val r: Route) {
    private var seg = 0
    private var off = 0

    fun update(p: LngLat): Progress? {
        val c = r.coords
        if (c.size < 2) return null
        val lo = max(0, seg - 5)
        val hi = min(c.size - 1, seg + 400)
        var bestT = 0.0
        var bestD = Double.MAX_VALUE
        var bi = seg
        for (i in lo until hi) {
            val (t, d) = Geo.project(p, c[i], c[i + 1])
            if (d < bestD) { bestD = d; bestT = t; bi = i }
        }
        if (bestD == Double.MAX_VALUE) return null
        seg = bi
        val along = r.cum[bi] + (r.cum[bi + 1] - r.cum[bi]) * bestT
        off = if (bestD > 50) off + 1 else 0

        val steps = r.steps
        var k = steps.indexOfFirst { it.at > along + 8 }
        if (k < 0) k = steps.size - 1
        val next = steps[k]
        val remaining = max(0.0, r.total - along)
        var tRem = 0.0
        if (k > 0) {
            val prev = steps[k - 1]
            val segLen = max(1.0, next.at - prev.at)
            tRem += prev.duration * min(1.0, (next.at - along) / segLen)
        }
        for (i in k until steps.size) tRem += steps[i].duration
        return Progress(
            step = next,
            after = steps.getOrNull(k + 1),
            distToStep = max(0.0, next.at - along),
            remaining = remaining,
            timeRemaining = tRem,
            offRoute = off >= 3,
            arrived = remaining < 25,
        )
    }
}

object Instructions {
    private val MOD = mapOf(
        "left" to "links", "right" to "rechts", "slight left" to "leicht links",
        "slight right" to "leicht rechts", "sharp left" to "scharf links",
        "sharp right" to "scharf rechts", "straight" to "geradeaus", "uturn" to "wenden",
    )

    private fun cap(s: String) = s.replaceFirstChar { it.uppercase() }

    fun text(s: RouteStep): String {
        val onto = if (s.name.isNotEmpty()) " auf ${s.name}" else ""
        val dir = MOD[s.modifier] ?: ""
        return when (s.type) {
            "depart" -> if (s.name.isNotEmpty()) "Losfahren auf ${s.name}" else "Losfahren"
            "arrive" -> if (s.last) "Ziel erreicht" else "Zwischenstopp erreicht"
            "roundabout", "rotary", "roundabout turn" ->
                if (s.exit != null) "Im Kreisverkehr ${s.exit}. Ausfahrt nehmen$onto" else "In den Kreisverkehr$onto"
            "exit roundabout", "exit rotary" -> "Kreisverkehr verlassen$onto"
            "merge" -> "Einfädeln$onto"
            "on ramp" -> "Auffahrt ${if (dir.isNotEmpty()) "$dir " else ""}nehmen$onto"
            "off ramp" -> "Ausfahrt ${if (dir.isNotEmpty()) "$dir " else ""}nehmen$onto"
            "fork" -> "An der Gabelung ${dir.ifEmpty { "weiter" }} halten$onto"
            "end of road" -> "Am Straßenende $dir abbiegen$onto"
            "continue", "new name" ->
                if (s.modifier != null && s.modifier != "straight") "${cap(dir)} halten$onto" else "Weiter$onto"
            else -> when (s.modifier) {
                "uturn" -> "Wenden$onto"
                "straight", null -> "Geradeaus$onto"
                else -> "${cap(dir)} abbiegen$onto"
            }
        }
    }

    fun formatDistance(m: Double): String = when {
        m >= 10_000 -> "${(m / 1000).roundToInt()} km"
        m >= 1000 -> String.format(Locale.GERMANY, "%.1f km", m / 1000)
        m >= 100 -> "${(m / 50).roundToInt() * 50} m"
        else -> "${max(0, (m / 10).roundToInt() * 10)} m"
    }

    fun formatDuration(s: Double): String {
        val min = (s / 60).roundToInt()
        return if (min < 60) "$min min" else "${min / 60} h ${"%02d".format(min % 60)} min"
    }
}
