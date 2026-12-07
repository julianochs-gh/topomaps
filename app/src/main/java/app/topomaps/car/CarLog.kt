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

    @Synchronized
    fun i(msg: String) = add("I", msg)

    @Synchronized
    fun e(msg: String, t: Throwable? = null) =
        add("E", msg + (t?.let { ": ${it.javaClass.simpleName}: ${it.message}\n" + it.stackTrace.take(6).joinToString("\n") { "  at $it" } } ?: ""))

    private fun add(level: String, msg: String) {
        Log.println(if (level == "E") Log.ERROR else Log.INFO, "TopoCar", msg)
        val c = ctx ?: return
        val p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val lines = (p.getString(KEY, "") ?: "").split('\n').filter { it.isNotEmpty() }.toMutableList()
        lines += "${fmt.format(Date())} $level ${msg.replace("\n", "\n    ")}"
        val keep = lines.takeLast(MAX)
        p.edit().putString(KEY, keep.joinToString("\n")).apply()
    }

    fun read(context: Context): String =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "") ?: ""

    fun clear(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(KEY).apply()
}
