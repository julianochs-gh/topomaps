package app.topomaps.car

import android.location.Location
import androidx.car.app.CarContext
import androidx.car.app.CarToast
import androidx.car.app.navigation.NavigationManager
import androidx.car.app.navigation.NavigationManagerCallback
import androidx.car.app.navigation.model.Destination
import androidx.car.app.navigation.model.Trip
import app.topomaps.nav.LngLat
import app.topomaps.nav.Instructions
import app.topomaps.nav.LocationHub
import app.topomaps.nav.Place
import app.topomaps.nav.Progress
import app.topomaps.nav.Route
import app.topomaps.nav.Router
import app.topomaps.nav.SavedRoute
import app.topomaps.nav.Tracker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Navigation state for the car session. Screens observe it via [addListener]. */
class NavController(
    private val car: CarContext,
    val renderer: CarMapRenderer,
    private val scope: CoroutineScope,
) {
    var route: Route? = null
        private set
    var dest: Place? = null
        private set
    var navigating = false
        private set
    var progress: Progress? = null
        private set

    /** Favourites and recent destinations, mirrored from the web map's storage. */
    var favorites: List<Place> = emptyList()
        private set
    var history: List<Place> = emptyList()
        private set
    var savedRoutes: List<SavedRoute> = emptyList()
        private set
    /** Route options of the current preview (main route first) and the chosen one. */
    var alternatives: List<Route> = emptyList()
        private set
    var altIndex = 0
        private set

    fun selectAlternative(i: Int) {
        val r = alternatives.getOrNull(i) ?: return
        altIndex = i
        route = r
        renderer.setRoute(r)
        renderer.setAlternatives(alternatives, i)
        notifyListeners()
    }

    /** Stops still ahead (between here and [dest]). */
    var stops: MutableList<Place> = ArrayList()
        private set

    private var tracker: Tracker? = null
    private var labelledStep: app.topomaps.nav.RouteStep? = null
    private var lastReroute = 0L
    private var rerouting = false
    private val listeners = LinkedHashSet<() -> Unit>()

    private val navManager = car.getCarService(NavigationManager::class.java)

    init {
        navManager.setNavigationManagerCallback(object : NavigationManagerCallback {
            override fun onStopNavigation() = stop()
            override fun onAutoDriveEnabled() {}
        })
        renderer.onMapReady = {
            route?.let { renderer.setRoute(it) }
            if (navigating) renderer.setNavigating(true)
            LocationHub.location.value?.let(::pushLocation)
        }
        renderer.onFollowChanged = { notifyListeners() }
        renderer.onThemeChanged = { notifyListeners() }
        renderer.onPlaces = { json -> parsePlaces(json); notifyListeners() }
        renderer.onTrafficAhead = { text ->
            if (text.isNotEmpty() && navigating) CarToast.makeText(car, text, CarToast.LENGTH_LONG).show()
        }
        scope.launch {
            LocationHub.location.collect { l -> if (l != null) onLocation(l) }
        }
    }

    fun addListener(l: () -> Unit) { listeners += l }
    fun removeListener(l: () -> Unit) { listeners -= l }
    private fun notifyListeners() = listeners.toList().forEach { it() }

    fun here(): LngLat? = LocationHub.location.value?.let { LngLat(it.longitude, it.latitude) }

    /** Computes a route to [place] and shows it on the map. */
    suspend fun preview(place: Place): Route = previewPlan(listOf(null, place), addToHistory = true)

    /**
     * Route through a plan. null entries mean "my location". In the car we always drive from
     * here: a different start simply becomes the first stop.
     */
    suspend fun previewPlan(points: List<Place?>, addToHistory: Boolean = false): Route {
        val from = here() ?: throw IllegalStateException("Noch kein GPS-Standort")
        val places = points.filterNotNull()
        if (places.isEmpty()) throw IllegalStateException("Route ohne Ziel")
        val target = places.last()
        val via = places.dropLast(1)
        val all = try {
            withContext(Dispatchers.IO) { Router.routes(listOf(from) + via.map { it.coord } + target.coord, null, alternatives = true) }
        } catch (e: Exception) {
            CarLog.e("Routing fehlgeschlagen", e); throw e
        }
        val r = all.first()
        alternatives = all
        altIndex = 0
        renderer.setAlternatives(all, 0)
        route = r
        dest = target
        stops = via.toMutableList()
        if (addToHistory) renderer.addHistory(target)
        renderer.setRoute(r)
        renderer.setStops(stops)
        renderer.fitRoute()
        if (all.size == 1 && via.isEmpty()) {
            // alternatives arrive a moment later; the main route is usable right away
            scope.launch {
                val extra = try {
                    withContext(Dispatchers.IO) { Router.detours(from, target.coord, r) }
                } catch (e: Exception) { emptyList() }
                if (extra.isNotEmpty() && route === r && !navigating) {
                    alternatives = listOf(r) + extra
                    renderer.setAlternatives(alternatives, altIndex)
                    notifyListeners()
                }
            }
        }
        return r
    }

    fun cancelPreview() {
        if (navigating) return
        route = null
        dest = null
        stops = ArrayList()
        alternatives = emptyList()
        renderer.setAlternatives(emptyList(), 0)
        renderer.setStops(stops)
        renderer.clearRoute()
        renderer.recenter()
        notifyListeners()
    }

    fun start() {
        val r = route ?: return
        alternatives = emptyList()
        renderer.setAlternatives(emptyList(), 0)
        CarLog.i("Navigation gestartet: ${dest?.name}")
        navManager.navigationStarted()
        navigating = true
        tracker = Tracker(r)
        renderer.setNavigating(true)
        here()?.let { progress = tracker?.update(it) }
        notifyListeners()
    }

    fun stop() {
        if (navigating) navManager.navigationEnded()
        navigating = false
        route = null
        dest = null
        tracker = null
        progress = null
        labelledStep = null
        stops = ArrayList()
        renderer.setStops(stops)
        renderer.setManeuverLabel(null, "")
        renderer.clearRoute()
        renderer.setNavigating(false)
        notifyListeners()
    }

    private fun parsePlaces(json: String) {
        fun list(a: org.json.JSONArray?): List<Place> {
            if (a == null) return emptyList()
            val out = ArrayList<Place>()
            for (i in 0 until a.length()) {
                val o = a.optJSONObject(i) ?: continue
                val c = o.optJSONArray("coord") ?: continue
                out += Place(o.optString("name", "Ort"), o.optString("sub"), LngLat(c.optDouble(0), c.optDouble(1)))
            }
            return out
        }
        try {
            val o = org.json.JSONObject(json)
            favorites = list(o.optJSONArray("fav"))
            history = list(o.optJSONArray("hist"))
            val rs = o.optJSONArray("routes")
            val out = ArrayList<SavedRoute>()
            if (rs != null) for (i in 0 until rs.length()) {
                val r = rs.optJSONObject(i) ?: continue
                val pts = r.optJSONArray("points") ?: continue
                val list = ArrayList<Place?>()
                for (k in 0 until pts.length()) {
                    val p = pts.optJSONObject(k) ?: continue
                    if (p.optBoolean("me")) { list += null; continue }
                    val c = p.optJSONArray("coord") ?: continue
                    list += Place(p.optString("name", "Ort"), p.optString("sub"), LngLat(c.optDouble(0), c.optDouble(1)))
                }
                if (list.filterNotNull().isNotEmpty()) out += SavedRoute(r.optString("name", "Route"), list)
            }
            savedRoutes = out
        } catch (_: Exception) {
        }
    }

    private fun pushLocation(l: Location) {
        renderer.setLocation(
            LngLat(l.longitude, l.latitude),
            if (l.hasBearing() && l.speed > 1f) l.bearing else null,
            if (l.hasSpeed()) l.speed else null,
            if (l.hasAccuracy()) l.accuracy else null,
        )
    }

    private fun onLocation(l: Location) {
        lastLocation = l
        pushLocation(l)
        if (!navigating) return
        val here = LngLat(l.longitude, l.latitude)
        stops.firstOrNull()?.let { s ->
            // Reached when we are at the stop's place on the route (or simply close to it)
            val arrive = route?.steps?.firstOrNull { it.type == "arrive" && !it.last }
            val along = progressAlong(here)
            if (app.topomaps.nav.Geo.dist(here, s.coord) < 40 || (arrive != null && along != null && along >= arrive.at - 30)) {
                stops.removeAt(0)
                renderer.setStops(stops)
                CarToast.makeText(car, "Zwischenstopp erreicht: ${s.name}", CarToast.LENGTH_SHORT).show()
            }
        }
        val p = tracker?.update(here) ?: return
        progress = p
        if (p.step !== labelledStep && p.step.type != "arrive") {
            labelledStep = p.step
            val s = p.step
            val text = if (s.type == "off ramp" && s.exits.isNotEmpty())
                "Ausfahrt ${s.exits}" + (if (s.name.isNotEmpty()) " · ${s.name}" else "") else s.name
            renderer.setManeuverLabel(if (text.isNotEmpty()) s.coord else null, text)
        }
        if (p.arrived) {
            CarToast.makeText(car, "Ziel erreicht", CarToast.LENGTH_LONG).show()
            stop()
            return
        }
        if (p.offRoute && !rerouting && System.currentTimeMillis() - lastReroute > 15_000) reroute()
        updateTrip(p)
        notifyListeners()
    }

    private var lastLocation: Location? = null

    private fun heading(): Float? = lastLocation?.let { if (it.hasBearing() && it.speed > 2f) it.bearing else null }

    private fun progressAlong(here: LngLat): Double? = progress?.let { route?.let { r -> r.total - it.remaining } }

    private fun reroute() {
        val to = dest ?: return
        val from = here() ?: return
        val before = progress?.timeRemaining
        rerouting = true
        lastReroute = System.currentTimeMillis()
        scope.launch {
            try {
                val pts = listOf(from) + stops.map { it.coord } + to.coord
                val r = withContext(Dispatchers.IO) { Router.route(pts, heading()) }
                if (!navigating) return@launch
                applyRoute(r)
                CarToast.makeText(car, "Route neu berechnet", CarToast.LENGTH_SHORT).show()
                // Big detour caused by the next stop: say so, the driver can skip it with the button
                if (stops.isNotEmpty() && before != null && r.duration > before * 1.6 + 600) {
                    val alt = withContext(Dispatchers.IO) { Router.route(listOf(from) + stops.drop(1).map { it.coord } + to.coord, heading()) }
                    val saved = r.duration - alt.duration
                    if (saved > 300) {
                        detourSaving = saved
                        CarToast.makeText(car, "Ohne „${stops[0].name}“ ${Instructions.formatDuration(saved)} schneller – Stopp auslassen?", CarToast.LENGTH_LONG).show()
                        notifyListeners()
                    }
                }
            } catch (_: Exception) {
            } finally {
                rerouting = false
            }
        }
    }

    /** Set when a reroute found that skipping the next stop saves a lot of time. */
    var detourSaving: Double? = null
        private set

    private fun applyRoute(r: Route) {
        route = r
        tracker = Tracker(r)
        renderer.setRoute(r)
        renderer.setStops(stops)
    }

    /** Leave out the next stop and route on. */
    fun skipStop() {
        if (stops.isEmpty()) return
        val s = stops.removeAt(0)
        detourSaving = null
        renderer.setStops(stops)
        CarToast.makeText(car, "Zwischenstopp „${s.name}“ ausgelassen", CarToast.LENGTH_SHORT).show()
        lastReroute = 0
        reroute()
        notifyListeners()
    }

    private fun updateTrip(p: Progress) {
        try {
            val est = CarUi.travelEstimate(p.remaining, p.timeRemaining)
            val trip = Trip.Builder()
                .addStep(CarUi.step(car, p.step), CarUi.travelEstimate(p.distToStep, 0.0))
                .addDestination(
                    Destination.Builder().setName(dest?.name ?: "Ziel").build(),
                    est,
                )
                .apply { if (p.step.name.isNotEmpty()) setCurrentRoad(p.step.name) }
                .build()
            navManager.updateTrip(trip)
        } catch (_: Exception) {
            // Cluster/HUD updates are best effort.
        }
    }
}
