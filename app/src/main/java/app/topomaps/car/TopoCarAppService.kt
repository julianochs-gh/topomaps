package app.topomaps.car

import android.Manifest
import android.content.Intent
import android.content.res.Configuration
import androidx.car.app.CarAppService
import androidx.car.app.CarToast
import androidx.car.app.Screen
import androidx.car.app.Session
import androidx.car.app.validation.HostValidator
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import app.topomaps.nav.LocationHub

class TopoCarAppService : CarAppService() {
    override fun onCreate() {
        super.onCreate()
        CarLog.init(this)
        CarLog.i("Android Auto verbunden")
        // Record crashes in the car session so they show up in the phone's diagnostic log
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            CarLog.e("Absturz", e)
            previous?.uncaughtException(t, e)
        }
    }

    // Personal sideloaded app: accept every Android Auto host.
    override fun createHostValidator(): HostValidator = HostValidator.ALLOW_ALL_HOSTS_VALIDATOR

    override fun onCreateSession(): Session = TopoSession()
}

class TopoSession : Session() {
    private var started = false
    private var renderer: CarMapRenderer? = null

    override fun onCarConfigurationChanged(newConfiguration: Configuration) {
        renderer?.setSystemDark(carContext.isDarkMode)
    }

    override fun onCreateScreen(intent: Intent): Screen {
        CarLog.i("Sitzung gestartet, Bildschirm ${carContext.resources.displayMetrics.widthPixels}px, dunkel=${carContext.isDarkMode}")
        val renderer = CarMapRenderer(carContext, lifecycle).also { this.renderer = it }
        val nav = NavController(carContext, renderer, lifecycleScope)

        lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onCreate(owner: LifecycleOwner) = ensureLocation()
            override fun onDestroy(owner: LifecycleOwner) {
                if (started) LocationHub.stop()
                started = false
                if (nav.navigating) nav.stop()
            }
        })
        ensureLocation()
        return MapScreen(carContext, nav)
    }

    private fun ensureLocation() {
        if (started) return
        if (LocationHub.hasPermission(carContext)) {
            LocationHub.start(carContext)
            started = true
            return
        }
        carContext.requestPermissions(listOf(Manifest.permission.ACCESS_FINE_LOCATION)) { granted, _ ->
            if (granted.contains(Manifest.permission.ACCESS_FINE_LOCATION)) {
                LocationHub.start(carContext)
                started = true
            } else {
                CarToast.makeText(carContext, "Standort-Berechtigung fehlt", CarToast.LENGTH_LONG).show()
            }
        }
    }
}
