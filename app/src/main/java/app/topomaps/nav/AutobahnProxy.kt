package app.topomaps.nav

import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * Serves https://appassets.androidplatform.net/proxy/autobahn/<road>/services/<warning|closure>
 * from the Autobahn GmbH API, so the web map can read it without CORS headers.
 * Only these two read-only endpoints are allowed.
 */
class AutobahnProxy : WebViewAssetLoader.PathHandler {
    private val allowed = Regex("""^A\d{1,3}/services/(warning|closure)$""")

    override fun handle(path: String): WebResourceResponse? {
        if (!allowed.matches(path)) return error(404, "Not Found")
        return try {
            val c = URL("https://verkehr.autobahn.de/o/autobahn/$path").openConnection() as HttpURLConnection
            c.connectTimeout = 8_000
            c.readTimeout = 12_000
            c.setRequestProperty("Accept", "application/json")
            c.setRequestProperty("User-Agent", "TopoMaps-Android/0.1")
            try {
                if (c.responseCode !in 200..299) return error(502, "Bad Gateway")
                val body = c.inputStream.use { it.readBytes() }
                WebResourceResponse("application/json", "utf-8", ByteArrayInputStream(body))
            } finally {
                c.disconnect()
            }
        } catch (e: Exception) {
            error(502, "Bad Gateway")
        }
    }

    private fun error(code: Int, reason: String) = WebResourceResponse(
        "application/json", "utf-8", code, reason, emptyMap(),
        ByteArrayInputStream("{}".toByteArray()),
    )
}
