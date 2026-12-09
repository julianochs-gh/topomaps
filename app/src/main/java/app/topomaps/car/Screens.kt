package app.topomaps.car

import android.text.SpannableString
import android.text.Spanned
import androidx.car.app.CarContext
import androidx.car.app.CarToast
import androidx.car.app.Screen
import androidx.car.app.model.Action
import androidx.car.app.model.ActionStrip
import androidx.car.app.model.CarColor
import androidx.car.app.model.CarText
import androidx.car.app.model.DistanceSpan
import androidx.car.app.model.DurationSpan
import androidx.car.app.model.ItemList
import androidx.car.app.model.Row
import androidx.car.app.model.SearchTemplate
import androidx.car.app.model.Template
import androidx.car.app.navigation.model.NavigationTemplate
import androidx.car.app.navigation.model.RoutePreviewNavigationTemplate
import androidx.car.app.navigation.model.RoutingInfo
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import app.topomaps.R
import app.topomaps.nav.Geocoder
import app.topomaps.nav.Instructions
import app.topomaps.nav.Place
import app.topomaps.nav.Route
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext


/** Base screen that re-renders when the navigation state changes. */
abstract class NavScreen(car: CarContext, protected val nav: NavController) : Screen(car) {
    private val listener = { invalidate() }

    init {
        lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) = nav.addListener(listener)
            override fun onStop(owner: LifecycleOwner) = nav.removeListener(listener)
        })
    }

    protected fun mapActions(): ActionStrip {
        val b = ActionStrip.Builder()
            .addAction(Action.PAN)
            .addAction(
                Action.Builder().setIcon(CarUi.buttonIcon(carContext, R.drawable.ic_zoom_in))
                    .setOnClickListener { nav.renderer.zoom(1f) }.build()
            )
            .addAction(
                Action.Builder().setIcon(CarUi.buttonIcon(carContext, R.drawable.ic_zoom_out))
                    .setOnClickListener { nav.renderer.zoom(-1f) }.build()
            )
        if (!nav.renderer.follow) {
            b.addAction(
                Action.Builder().setIcon(CarUi.buttonIcon(carContext, R.drawable.ic_recenter))
                    .setOnClickListener { nav.renderer.recenter() }.build()
            )
        }
        return b.build()
    }
}

/** Main map screen: free browsing or turn-by-turn guidance. */
class MapScreen(car: CarContext, nav: NavController) : NavScreen(car, nav) {

    override fun onGetTemplate(): Template {
        val b = NavigationTemplate.Builder()
            .setBackgroundColor(nav.renderer.bannerColor().let { CarColor.createCustom(it, it) })
            .setMapActionStrip(mapActions())
            .setPanModeListener { }

        val strip = ActionStrip.Builder()
            // Android Auto allows only one action with a title here, so 3D is an icon
            .addAction(Action.Builder().setIcon(CarUi.buttonIcon(carContext, R.drawable.ic_3d)).setOnClickListener { nav.renderer.toggle3d() }.build())
        if (nav.navigating) {
            if (nav.stops.isNotEmpty()) {
                strip.addAction(
                    Action.Builder().setIcon(CarUi.buttonIcon(carContext, R.drawable.ic_skip))
                        .setOnClickListener { nav.skipStop() }.build()
                )
            }
            strip.addAction(
                Action.Builder().setTitle("Beenden")
                    .setOnClickListener { nav.stop() }.build()
            )
        } else {
            strip.addAction(
                Action.Builder().setIcon(CarUi.buttonIcon(carContext, R.drawable.ic_search))
                    .setOnClickListener { screenManager.push(SearchScreen(carContext, nav)) }.build()
            )
        }
        b.setActionStrip(strip.build())

        if (nav.navigating) {
            val p = nav.progress
            if (p == null) {
                b.setNavigationInfo(RoutingInfo.Builder().setLoading(true).build())
            } else {
                val ri = RoutingInfo.Builder()
                    .setCurrentStep(CarUi.step(carContext, p.step), CarUi.distance(p.distToStep))
                p.after?.let { ri.setNextStep(CarUi.step(carContext, it)) }
                b.setNavigationInfo(ri.build())
                b.setDestinationTravelEstimate(CarUi.travelEstimate(p.remaining, p.timeRemaining))
            }
        }
        return b.build()
    }
}

/** Destination search with the car keyboard (or voice). */
class SearchScreen(car: CarContext, nav: NavController) : NavScreen(car, nav) {
    private var results: List<Place> = emptyList()
    private var loading = false
    private var message: String? = null
    private var job: Job? = null

    private fun runSearch(q: String, debounce: Boolean) {
        job?.cancel()
        if (q.isBlank()) {
            results = emptyList(); message = null; loading = false; invalidate(); return
        }
        job = lifecycleScope.launch {
            if (debounce) delay(600)
            loading = true; invalidate()
            try {
                results = withContext(Dispatchers.IO) { Geocoder.search(q, nav.here()) }
                message = if (results.isEmpty()) "Nichts gefunden" else null
            } catch (e: Exception) {
                results = emptyList(); message = "Suche fehlgeschlagen"
            }
            loading = false; invalidate()
        }
    }

    private fun placeRow(p: Place, icon: Int): Row {
        val row = Row.Builder().setTitle(p.name).setImage(CarUi.buttonIcon(carContext, icon))
        if (p.sub.isNotEmpty()) row.addText(p.sub)
        row.setOnClickListener { screenManager.push(RoutePreviewScreen(carContext, nav, p)) }
        return row.build()
    }

    override fun onGetTemplate(): Template {
        val b = SearchTemplate.Builder(object : SearchTemplate.SearchCallback {
            override fun onSearchTextChanged(searchText: String) = runSearch(searchText, true)
            override fun onSearchSubmitted(searchText: String) = runSearch(searchText, false)
        })
            .setHeaderAction(Action.BACK)
            .setSearchHint("Ziel suchen")
            .setShowKeyboardByDefault(results.isEmpty())

        if (loading) {
            b.setLoading(true)
        } else if (results.isEmpty() && message == null) {
            // No query yet: favourites first, then recent destinations
            // No query yet: saved routes, then favourites, then recent destinations (6 rows max)
            val list = ItemList.Builder().setNoItemsMessage("Ziel eingeben oder sprechen")
            var room = 6
            nav.savedRoutes.take(3).forEach { r ->
                val row = Row.Builder().setTitle(r.name).setImage(CarUi.buttonIcon(carContext, R.drawable.ic_bookmark))
                    .addText(r.points.joinToString(" → ") { it?.name ?: "Mein Standort" })
                    .setOnClickListener { screenManager.push(RoutePreviewScreen(carContext, nav, r.points.last() ?: return@setOnClickListener, r)) }
                list.addItem(row.build()); room--
            }
            val favs = nav.favorites.take(room.coerceAtLeast(0))
            favs.forEach { list.addItem(placeRow(it, R.drawable.ic_star)) }
            room -= favs.size
            nav.history.filter { h -> favs.none { it.coord == h.coord } }.take(room.coerceAtLeast(0))
                .forEach { list.addItem(placeRow(it, R.drawable.ic_history)) }
            b.setItemList(list.build())
        } else {
            val list = ItemList.Builder()
            message?.let { list.setNoItemsMessage(it) }
            results.take(6).forEach { p ->
                val row = Row.Builder().setTitle(p.name)
                if (p.sub.isNotEmpty()) row.addText(p.sub)
                row.setOnClickListener { screenManager.push(RoutePreviewScreen(carContext, nav, p)) }
                list.addItem(row.build())
            }
            b.setItemList(list.build())
        }
        return b.build()
    }
}

/** Shows the computed route and lets the driver start guidance. */
class RoutePreviewScreen(
    car: CarContext, nav: NavController, private val place: Place,
    private val plan: app.topomaps.nav.SavedRoute? = null,
) : NavScreen(car, nav) {
    private var route: Route? = null
    private var error: String? = null

    init {
        lifecycleScope.launch {
            try {
                route = if (plan != null) nav.previewPlan(plan.points) else nav.preview(place)
            } catch (e: Exception) {
                error = e.message ?: "Routing fehlgeschlagen"
                CarToast.makeText(carContext, error!!, CarToast.LENGTH_LONG).show()
            }
            invalidate()
        }
        lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onDestroy(owner: LifecycleOwner) {
                if (!nav.navigating) nav.cancelPreview()
            }
        })
    }

    override fun onGetTemplate(): Template {
        val b = RoutePreviewNavigationTemplate.Builder()
            .setTitle(plan?.name ?: place.name)
            .setHeaderAction(Action.BACK)
            .setMapActionStrip(mapActions())
            .setPanModeListener { }
        val r = route
        if (r == null) {
            if (error == null) b.setLoading(true)
            else b.setItemList(ItemList.Builder().setNoItemsMessage(error!!).build())
            return b.build()
        }
        val options = nav.alternatives.ifEmpty { listOf(r) }
        val best = options.minOf { it.duration }
        val items = ItemList.Builder()
        options.forEachIndexed { i, opt ->
            val title = SpannableString("\u00a0")
            title.setSpan(DurationSpan.create(opt.duration.toLong()), 0, 1, Spanned.SPAN_INCLUSIVE_INCLUSIVE)
            val tag = if (i == 0 || opt.duration - best < 60) "schnellste" else "+" + Instructions.formatDuration(opt.duration - best)
            val dist = SpannableString("\u00a0 · $tag")
            dist.setSpan(DistanceSpan.create(CarUi.distance(opt.distance)), 0, 1, Spanned.SPAN_INCLUSIVE_INCLUSIVE)
            items.addItem(
                Row.Builder()
                    .setTitle(CarText.Builder(title).build())
                    .addText(CarText.Builder(dist).build())
                    .build()
            )
        }
        items.setSelectedIndex(nav.altIndex.coerceIn(0, options.size - 1))
        items.setOnSelectedListener { i -> nav.selectAlternative(i) }
        b.setItemList(items.build())
        b.setNavigateAction(
            Action.Builder().setTitle("Los")
                .setBackgroundColor(nav.renderer.accent.let { CarColor.createCustom(it, it) })
                .setOnClickListener {
                    nav.start()
                    screenManager.popToRoot()
                }.build()
        )
        return b.build()
    }
}
