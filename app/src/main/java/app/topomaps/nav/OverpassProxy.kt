package app.topomaps.nav

import android.content.Context
import android.util.Base64
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest

/**
 * Serves https://appassets.androidplatform.net/proxy/overpass/<base64url query> for the trail overlays.
 * Public Overpass servers throttle anonymous clients, so this sends a proper User-Agent,
 * tries several mirrors and keeps answers on the device for a week.
 */
class OverpassProxy(context: Context) : WebViewAssetLoader.PathHandler {
    private val cacheDir = File(context.cacheDir, "overpass").apply { mkdirs() }
    // overpass-api.de answers reliably but is often busy (502/504): try it again after a pause
    private val mirrors = listOf(
        "https://overpass-api.de/api/interpreter",
        "https://overpass-api.de/api/interpreter",
        "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
        "https://overpass-api.de/api/interpreter",
        "https://overpass.private.coffee/api/interpreter",
    )

    override fun handle(path: String): WebResourceResponse? {
        val query = try {
            String(Base64.decode(path, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP), Charsets.UTF_8)
        } catch (e: IllegalArgumentException) {
            return error(400, "Bad Request")
        }
        // read-only JSON queries of a sane size only
        if (!query.startsWith("[out:json]") || query.length > 3000) return error(400, "Bad Request")

        val file = File(cacheDir, sha1(query) + ".json")
        if (file.exists() && System.currentTimeMillis() - file.lastModified() < WEEK) {
            return ok(file.readBytes())
        }
        for ((i, mirror) in mirrors.withIndex()) {
            if (i > 0) Thread.sleep(2_500L * i)
            try {
                val c = URL(mirror).openConnection() as HttpURLConnection
                c.requestMethod = "POST"
                c.doOutput = true
                c.connectTimeout = 10_000
                c.readTimeout = 90_000
                c.setRequestProperty("User-Agent", "TopoMaps-Android/0.2 (+https://github.com/julianochs-gh/topomaps)")
                c.setRequestProperty("Accept", "application/json")
                c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
                try {
                    c.outputStream.use { it.write(("data=" + URLEncoder.encode(query, "UTF-8")).toByteArray()) }
                    if (c.responseCode !in 200..299) continue
                    val body = c.inputStream.use { it.readBytes() }
                    // Overpass reports overload as XML/HTML with status 200 sometimes
                    if (body.isEmpty() || body[0] != '{'.code.toByte()) continue
                    file.writeBytes(body)
                    return ok(body)
                } finally {
                    c.disconnect()
                }
            } catch (_: Exception) {
                // next mirror
            }
        }
        return if (file.exists()) ok(file.readBytes()) else error(503, "Service Unavailable")
    }

    private fun sha1(s: String): String =
        MessageDigest.getInstance("SHA-1").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }

    private fun ok(body: ByteArray) =
        WebResourceResponse("application/json", "utf-8", ByteArrayInputStream(body))

    private fun error(code: Int, reason: String) = WebResourceResponse(
        "application/json", "utf-8", code, reason, emptyMap(), ByteArrayInputStream("{}".toByteArray()),
    )

    companion object {
        private const val WEEK = 7L * 24 * 3600 * 1000
    }
}
