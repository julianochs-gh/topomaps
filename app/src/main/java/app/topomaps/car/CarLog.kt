package app.topomaps.car

import android.content.Context
import android.util.Log
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Small persistent diagnostic log for the Android Auto side. The phone app shows it
 * under Settings → Android Auto, so problems in the car can be read afterwards.
 */
object CarLog {
    private const val PREFS = "carlog"
    private const val KEY = "lines"
    private const val MAX = 120
    private var ctx: Context? = null
    private val fmt = SimpleDateFormat("dd.MM. HH:mm:ss", Locale.GERMANY)

    fun init(context: Context) {
        ctx = context.applicationContext
    }

    private val buffer = ArrayDeque<String>()
    private var loaded = false
    private var lastMsg = ""
    private var repeats = 0
    private val io = java.util.concurrent.Executors.newSingleThreadExecutor()
    private val saveScheduled = java.util.concurrent.atomic.AtomicBoolean(false)

    fun i(msg: String) = add("I", msg)

    fun e(msg: String, t: Throwable? = null) =
        add("E", msg + (t?.let { ": ${it.javaClass.simpleName}: ${it.message}\n" + it.stackTrace.take(6).joinToString("\n") { "  at $it" } } ?: ""))

    /** Never blocks the caller (often the main thread): duplicates are folded, disk writes are batched. */
    @Synchronized
    private fun add(level: String, msg: String) {
        Log.println(if (level == "E") Log.ERROR else Log.INFO, "TopoCar", msg)
        val c = ctx ?: return
        if (msg == lastMsg) { repeats++; return }
        if (repeats > 0) { buffer.addLast("    (letzte Meldung ${repeats}× wiederholt)"); repeats = 0 }
        lastMsg = msg
        if (!loaded) {
            loaded = true
            val old = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "") ?: ""
            old.split('\n').filter { it.isNotEmpty() }.forEach { buffer.addLast(it) }
        }
        buffer.addLast("${fmt.format(Date())} $level ${msg.replace("\n", "\n    ")}")
        while (buffer.size > MAX) buffer.removeFirst()
        if (saveScheduled.compareAndSet(false, true)) {
            io.execute {
                Thread.sleep(2000)
                saveScheduled.set(false)
                val text = synchronized(this) { buffer.joinToString("\n") }
                c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, text).apply()
            }
        }
    }

    fun read(context: Context): String =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "") ?: ""

    @Synchronized
    fun clear(context: Context) {
        buffer.clear(); lastMsg = ""; repeats = 0
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(KEY).apply()
    }
}
