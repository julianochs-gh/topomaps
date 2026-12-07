package app.topomaps.nav

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Looper
import androidx.core.content.ContextCompat
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** Shared GPS source for the car session (phone UI uses the WebView's geolocation). */
object LocationHub {
    private val _location = MutableStateFlow<Location?>(null)
    val location: StateFlow<Location?> = _location

    private var manager: LocationManager? = null
    private var users = 0

    private val listener = object : LocationListener {
        override fun onLocationChanged(l: Location) {
            val last = _location.value
            // Prefer GPS: ignore coarse fixes while a recent GPS fix exists
            if (last != null && l.provider != LocationManager.GPS_PROVIDER &&
                last.provider == LocationManager.GPS_PROVIDER &&
                l.time - last.time < 5_000
            ) return
            _location.value = l
        }
        override fun onProviderEnabled(provider: String) {}
        override fun onProviderDisabled(provider: String) {}
        @Deprecated("Deprecated in Java")
        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    }

    fun hasPermission(ctx: Context) =
        ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED

    @SuppressLint("MissingPermission")
    fun start(ctx: Context) {
        if (!hasPermission(ctx)) return
        users++
        if (manager != null) return
        val m = ctx.applicationContext.getSystemService(LocationManager::class.java) ?: return
        manager = m
        for (p in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) {
            if (!m.allProviders.contains(p)) continue
            m.requestLocationUpdates(p, 1000L, 0f, listener, Looper.getMainLooper())
            if (_location.value == null) m.getLastKnownLocation(p)?.let { _location.value = it }
        }
    }

    fun stop() {
        users = (users - 1).coerceAtLeast(0)
        if (users == 0) {
            manager?.removeUpdates(listener)
            manager = null
        }
    }
}
