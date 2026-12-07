package app.topomaps

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.widget.Toast
import android.view.WindowManager
import android.widget.FrameLayout
import android.webkit.GeolocationPermissions
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import app.topomaps.nav.LocationHub

/** Phone UI: the same web map with search and guidance, full screen. */
class MainActivity : ComponentActivity() {

    private lateinit var web: WebView
    private var pendingGeo: Pair<String, GeolocationPermissions.Callback>? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var webReady = false
    private val pendingGpx = ArrayList<Pair<String, String>>() // text, name

    private val pickFiles = registerForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        fileCallback?.onReceiveValue(uris.toTypedArray())
        fileCallback = null
    }

    /** Small bridge so the page can say when it is ready for shared GPX files. */
    private inner class PhoneBridge {
        /** Keep the display on only while navigating (saves battery otherwise). */
        @JavascriptInterface
        fun setKeepScreenOn(on: Boolean) {
            runOnUiThread {
                if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }

        @JavascriptInterface
        fun getCarLog(): String = app.topomaps.car.CarLog.read(this@MainActivity)

        @JavascriptInterface
        fun clearCarLog() = app.topomaps.car.CarLog.clear(this@MainActivity)

        @JavascriptInterface
        fun onWebReady() {
            runOnUiThread {
                webReady = true
                flushGpx()
            }
        }
    }

    private val askLocation = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { result ->
        val ok = result.values.any { it }
        pendingGeo?.let { (origin, cb) -> cb.invoke(origin, ok, false) }
        pendingGeo = null
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .addPathHandler("/proxy/autobahn/", app.topomaps.nav.AutobahnProxy())
            .addPathHandler("/proxy/overpass/", app.topomaps.nav.OverpassProxy(this))
            .build()

        web = WebView(this).apply {
            setBackgroundColor(0xFF0B0F12.toInt())
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.setGeolocationEnabled(true)
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView, request: WebResourceRequest,
                ): WebResourceResponse? = loader.shouldInterceptRequest(request.url)

                // Links to other sites (e.g. a rivermap section) open in the browser
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (request.url.host == "appassets.androidplatform.net") return false
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, request.url))
                    } catch (_: Exception) {
                    }
                    return true
                }
            }
            addJavascriptInterface(PhoneBridge(), "TopoBridge")
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams,
                ): Boolean {
                    fileCallback?.onReceiveValue(null)
                    fileCallback = callback
                    pickFiles.launch("*/*")
                    return true
                }

                override fun onGeolocationPermissionsShowPrompt(
                    origin: String, callback: GeolocationPermissions.Callback,
                ) {
                    if (LocationHub.hasPermission(this@MainActivity)) {
                        callback.invoke(origin, true, false)
                    } else {
                        pendingGeo = origin to callback
                        askLocation.launch(
                            arrayOf(
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION,
                            )
                        )
                    }
                }
            }
        }
        // Keep the web UI clear of status/navigation bars and let it shrink above the keyboard,
        // so the bottom search bar rides up with it (Android 15 is always edge-to-edge).
        val container = FrameLayout(this).apply {
            setBackgroundColor(0xFF0B0F12.toInt())
            addView(web, FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT,
            ))
        }
        ViewCompat.setOnApplyWindowInsetsListener(container) { v, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            WindowInsetsCompat.CONSUMED
        }
        setContentView(container)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else finish()
            }
        })

        if (savedInstanceState == null) {
            web.loadUrl("https://appassets.androidplatform.net/assets/map/index.html")
        } else {
            web.restoreState(savedInstanceState)
        }
        handleShare(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleShare(intent)
    }

    /** GPX opened or shared from another app (e.g. Komoot → Share → GPX). */
    private fun handleShare(intent: Intent?) {
        if (intent == null) return
        val uris = ArrayList<Uri>()
        when (intent.action) {
            Intent.ACTION_VIEW -> intent.data?.let { uris += it }
            Intent.ACTION_SEND -> {
                val u: Uri? = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                    else @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_STREAM)
                if (u != null) uris += u
                else if (intent.getStringExtra(Intent.EXTRA_TEXT)?.contains("komoot", true) == true) {
                    Toast.makeText(this, "Bitte in Komoot „GPX exportieren“ wählen und die Datei teilen", Toast.LENGTH_LONG).show()
                }
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                val list: List<Uri>? = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                    else @Suppress("DEPRECATION") intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
                list?.let { uris += it }
            }
        }
        for (u in uris) {
            try {
                val name = contentResolver.query(u, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                    if (c.moveToFirst()) c.getString(0) else null
                } ?: u.lastPathSegment ?: "Track.gpx"
                val bytes = contentResolver.openInputStream(u)?.use { it.readBytes() } ?: continue
                if (bytes.size > 15_000_000) continue
                pendingGpx += String(bytes, Charsets.UTF_8) to name
            } catch (e: Exception) {
                Toast.makeText(this, "Datei konnte nicht gelesen werden", Toast.LENGTH_SHORT).show()
            }
        }
        flushGpx()
    }

    private fun flushGpx() {
        if (!webReady || pendingGpx.isEmpty()) return
        for ((text, name) in pendingGpx) {
            web.evaluateJavascript(
                "window.topoApp && topoApp.importGpx(${org.json.JSONObject.quote(text)}, ${org.json.JSONObject.quote(name)})", null,
            )
        }
        pendingGpx.clear()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onResume() { super.onResume(); web.onResume() }
    override fun onPause() { web.onPause(); super.onPause() }

    // Stop the phone map's GPS while the app is in the background (Android Auto has its own)
    override fun onStart() {
        super.onStart()
        if (::web.isInitialized) web.evaluateJavascript("window.topoApp && topoApp.setActive(true)", null)
    }

    override fun onStop() {
        if (::web.isInitialized) web.evaluateJavascript("window.topoApp && topoApp.setActive(false)", null)
        super.onStop()
    }
    override fun onDestroy() { web.destroy(); super.onDestroy() }
}
