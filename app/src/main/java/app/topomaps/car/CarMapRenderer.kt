package app.topomaps.car

import android.annotation.SuppressLint
import android.app.Presentation
import android.content.Context
import android.graphics.Rect
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.car.app.AppManager
import androidx.car.app.CarContext
import androidx.car.app.SurfaceCallback
import androidx.car.app.SurfaceContainer
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.webkit.WebViewAssetLoader
import app.topomaps.nav.LngLat
import java.util.Locale
import kotlin.math.ln

/**
 * Renders the shared web map (assets/map) onto the Android Auto surface by hosting a
 * WebView in a Presentation on a VirtualDisplay that draws into the car's Surface.
 */
class CarMapRenderer(
    private val car: CarContext,
    lifecycle: Lifecycle,
) : SurfaceCallback, DefaultLifecycleObserver {

    private var display: VirtualDisplay? = null
    private var presentation: Presentation? = null
    private var webView: WebView? = null
    private var ready = false
    private val pending = ArrayList<String>()
    private val main = Handler(Looper.getMainLooper())

    private var width = 0
    private var lastContainer: SurfaceContainer? = null
    private var height = 0
    private var dpi = 0
    private var density = 1f
    private var visible: Rect? = null

    var follow = true
        private set
    var onFollowChanged: ((Boolean) -> Unit)? = null
    /** Called whenever the web map (re)loaded and needs its state (route etc.) again. */
    var onMapReady: (() -> Unit)? = null
    var onThemeChanged: (() -> Unit)? = null
    var onPlaces: ((String) -> Unit)? = null
    var onTrafficAhead: ((String) -> Unit)? = null

    /** Accent colour chosen in the app settings (ARGB), reported by the web map. */
    var accent: Int = 0xFF46D6C4.toInt()
        private set

    /** Neutral dark colour for the guidance card, matching the map panels (white text stays readable). */
    fun bannerColor(): Int = 0xFF141B20.toInt()

    init {
        lifecycle.addObserver(this)
    }

    override fun onCreate(owner: LifecycleOwner) {
        car.getCarService(AppManager::class.java).setSurfaceCallback(this)
        CarLog.i("Kartenfläche angefordert (Car-API ${car.carAppApiLevel})")
    }

    override fun onDestroy(owner: LifecycleOwner) {
        release()
    }

    // ---------------- SurfaceCallback ----------------

    override fun onSurfaceAvailable(container: SurfaceContainer) {
        val surface = container.surface
        if (surface == null) { CarLog.e("Fläche ohne Surface"); return }
        lastContainer = container
        val sameGeometry = display != null && container.width == width &&
            container.height == height && container.dpi == dpi
        width = container.width
        height = container.height
        dpi = container.dpi
        density = dpi / 160f
        if (sameGeometry) {
            display?.surface = surface
            return
        }
        release()
        val dm = car.getSystemService(DisplayManager::class.java)
        val vd = dm.createVirtualDisplay(
            "TopoMaps", width, height, dpi, surface,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY,
        )
        display = vd
        CarLog.i("Fläche ${width}x$height, ${dpi} dpi – Karte wird erstellt")
        try {
            val p = Presentation(car, vd.display)
            // WebGL (MapLibre) needs a hardware-accelerated window; a window created from a
            // service context does not get one by default.
            p.window?.setFlags(
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
            )
            val wv = createWebView(p.context)
            p.setContentView(wv)
            p.show()
            presentation = p
            webView = wv
            CarLog.i("Kartenfenster angezeigt")
        } catch (e: Throwable) {
            CarLog.e("Kartenfenster fehlgeschlagen", e)
        }
    }

    override fun onSurfaceDestroyed(container: SurfaceContainer) {
        lastContainer = null
        // Keep the WebView alive; just detach the surface so the map survives template changes.
        display?.surface = null
    }

    override fun onVisibleAreaChanged(visibleArea: Rect) {
        visible = Rect(visibleArea)
        pushPadding()
    }

    override fun onStableAreaChanged(stableArea: Rect) {
        if (visible == null) {
            visible = Rect(stableArea)
            pushPadding()
        }
    }

    override fun onScroll(distanceX: Float, distanceY: Float) {
        setFollowLocal(false)
        js("topo.panBy(${f(distanceX / density)},${f(distanceY / density)})")
    }

    override fun onFling(velocityX: Float, velocityY: Float) {
        setFollowLocal(false)
        js("topo.fling(${f(-velocityX / density)},${f(-velocityY / density)})")
    }

    override fun onClick(x: Float, y: Float) {
        js("topo.tap(${f(x / density)},${f(y / density)})")
    }

    override fun onScale(focusX: Float, focusY: Float, scaleFactor: Float) {
        if (scaleFactor <= 0f) return
        val delta = ln(scaleFactor.toDouble()) / ln(2.0)
        val x = if (focusX < 0) -1f else focusX / density
        val y = if (focusY < 0) -1f else focusY / density
        js("topo.zoomBy(${f(delta.toFloat())},${f(x)},${f(y)})")
    }

    // ---------------- Map API ----------------

    fun setLocation(p: LngLat, bearing: Float?, speed: Float?, accuracy: Float?) {
        val b = bearing?.let { f(it) } ?: "null"
        val s = speed?.let { f(it) } ?: "null"
        val a = accuracy?.let { f(it) } ?: "0"
        js(String.format(Locale.US, "topo.setLocation(%.6f,%.6f,%s,%s,%s)", p.lon, p.lat, b, s, a))
    }

    fun setRoute(r: app.topomaps.nav.Route) =
        js("topo.setRoute(${r.coordsJson()},${r.maxspeedsJson()},${r.refsJson()})")

    fun addHistory(p: app.topomaps.nav.Place) = js(
        String.format(
            Locale.US, "topo.addHistory(%s,%s,%.6f,%.6f)",
            org.json.JSONObject.quote(p.name), org.json.JSONObject.quote(p.sub), p.coord.lon, p.coord.lat,
        )
    )
    fun clearRoute() = js("topo.clearRoute()")
    fun fitRoute() { setFollowLocal(false); js("topo.fitRoute()") }
    fun setNavigating(on: Boolean) { setFollowLocal(true); js("topo.setNavigating($on)") }
    fun recenter() { setFollowLocal(true); js("topo.recenter()") }
    fun zoom(delta: Float) = js("topo.zoomBy(${f(delta)},-1,-1)")
    fun toggle3d() = js("topo.toggle3d()")
    fun setAlternatives(routes: List<app.topomaps.nav.Route>, selected: Int) = js(
        "topo.setAlternatives([" + routes.joinToString(",") {
            "{\"c\":${it.coordsJson()},\"d\":${it.duration.toLong()},\"m\":${it.distance.toLong()}}"
        } + "],$selected)"
    )
    fun setStops(stops: List<app.topomaps.nav.Place>) = js(
        "topo.setStops(" + stops.joinToString(",", "[", "]") {
            String.format(Locale.US, "[%.6f,%.6f]", it.coord.lon, it.coord.lat)
        } + ")"
    )
    fun setManeuverLabel(p: LngLat?, text: String) = js(
        if (p == null) "topo.setManeuverLabel(null)"
        else String.format(Locale.US, "topo.setManeuverLabel(%.6f,%.6f,%s)", p.lon, p.lat, org.json.JSONObject.quote(text))
    )
    fun setSystemDark(dark: Boolean) = js("topo.setSystemDark($dark)")

    // ---------------- internals ----------------

    private fun setFollowLocal(v: Boolean) {
        if (follow != v) {
            follow = v
            onFollowChanged?.invoke(v)
        }
    }

    private fun pushPadding() {
        val v = visible ?: return
        if (width == 0) return
        val top = v.top / density
        val left = v.left / density
        val right = (width - v.right) / density
        val bottom = (height - v.bottom) / density
        js("topo.setPadding(${f(top)},${f(right)},${f(bottom)},${f(left)})")
    }

    private fun f(v: Float) = String.format(Locale.US, "%.3f", v)

    private fun js(code: String) {
        main.post {
            val wv = webView
            if (wv == null || !ready) {
                if (pending.size > 50) pending.removeAt(0)
                pending += code
            } else {
                wv.evaluateJavascript(code, null)
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView(ctx: Context): WebView {
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(ctx))
            .addPathHandler("/proxy/autobahn/", app.topomaps.nav.AutobahnProxy())
            .addPathHandler("/proxy/overpass/", app.topomaps.nav.OverpassProxy(ctx))
            .build()
        return WebView(ctx).apply {
            setBackgroundColor(0xFF0B0F12.toInt())
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView, request: WebResourceRequest,
                ): WebResourceResponse? = loader.shouldInterceptRequest(request.url)

                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    CarLog.e("WebView-Prozess beendet (crash=${detail.didCrash()}), Karte wird neu erstellt")
                    main.post {
                        this@CarMapRenderer.release()
                        this@CarMapRenderer.width = 0
                        this@CarMapRenderer.lastContainer?.let { this@CarMapRenderer.onSurfaceAvailable(it) }
                    }
                    return true
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                    val lvl = m.messageLevel()
                    if (lvl == ConsoleMessage.MessageLevel.ERROR || lvl == ConsoleMessage.MessageLevel.WARNING) {
                        val txt = m.message()
                        if (!txt.contains("Failed to load resource") && !txt.contains("same source for a color-relief"))
                            CarLog.i("JS ${lvl.name.lowercase()}: ${txt.take(200)} (${m.sourceId().substringAfterLast('/')}:${m.lineNumber()})")
                    }
                    return true
                }
            }
            addJavascriptInterface(Bridge(), "TopoBridge")
            loadUrl("https://appassets.androidplatform.net/assets/map/index.html?mode=car")
        }
    }

    private inner class Bridge {
        @JavascriptInterface
        fun onMapReady() {
            CarLog.i("Karte geladen")
            main.post {
                ready = true
                pushPadding()
                val wv = webView ?: return@post
                pending.forEach { wv.evaluateJavascript(it, null) }
                pending.clear()
                wv.evaluateJavascript("topo.setSystemDark(${car.isDarkMode})", null)
                this@CarMapRenderer.onMapReady?.invoke()
            }
        }

        @JavascriptInterface
        fun onTheme(accentHex: String, dark: Boolean) {
            main.post {
                try {
                    accent = android.graphics.Color.parseColor(accentHex)
                    this@CarMapRenderer.onThemeChanged?.invoke()
                } catch (_: IllegalArgumentException) {
                }
            }
        }

        @JavascriptInterface
        fun onPlaces(json: String) {
            main.post { this@CarMapRenderer.onPlaces?.invoke(json) }
        }

        @JavascriptInterface
        fun onTrafficAhead(text: String) {
            main.post { this@CarMapRenderer.onTrafficAhead?.invoke(text) }
        }

        @JavascriptInterface
        fun onFollowChanged(f: Boolean) {
            main.post { setFollowLocal(f) }
        }
    }

    private fun release() {
        ready = false
        webView?.let {
            it.removeJavascriptInterface("TopoBridge")
            it.destroy()
        }
        webView = null
        presentation?.dismiss()
        presentation = null
        display?.release()
        display = null
    }

    companion object {
        private const val TAG = "CarMapRenderer"
    }
}
