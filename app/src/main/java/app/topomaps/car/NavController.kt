package app.topomaps.car

import android.location.Location
import androidx.car.app.CarContext
import androidx.car.app.CarToast
import androidx.car.app.navigation.NavigationManager
import androidx.car.app.navigation.NavigationManagerCallback
import androidx.car.app.navigation.model.Destination
import androidx.car.app.navigation.model.Trip
import app.topomaps.nav.LngLat
import app.topomaps.nav.LocationHub
import app.topomaps.nav.Place
import app.topomaps.nav.Progress
import app.topomaps.nav.Route
import app.topomaps.nav.Router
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
    suspend fun preview(place: Place): Route {
        val from = here() ?: throw IllegalStateException("Noch kein GPS-Standort")
        val r = try {
            withContext(Dispatchers.IO) { Router.route(from, place.coord) }
        } catch (e: Exception) {
            CarLog.e("Routing fehlgeschlagen", e); throw e
        }
        route = r
        dest = place
        renderer.addHistory(place)
        renderer.setRoute(r)
        renderer.fitRoute()
        return r
    }

    fun cancelPreview() {
        if (navigating) return
        route = null
        dest = null
        renderer.clearRoute()
        renderer.recenter()
        notifyListeners()
    }

    fun start() {
        val r = route ?: return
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
        pushLocation(l)
        if (!navigating) return
        val p = tracker?.update(LngLat(l.longitude, l.latitude)) ?: return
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

    private fun reroute() {
        val to = dest ?: return
        val from = here() ?: return
        rerouting = true
        lastReroute = System.currentTimeMillis()
        scope.launch {
            try {
                val r = withContext(Dispatchers.IO) { Router.route(from, to.coord) }
                if (!navigating) return@launch
                route = r
                tracker = Tracker(r)
                renderer.setRoute(r)
                CarToast.makeText(car, "Route neu berechnet", CarToast.LENGTH_SHORT).show()
            } catch (_: Exception) {
            } finally {
                rerouting = false
            }
        }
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
