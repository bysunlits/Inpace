package top.inpace.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.content.ContextCompat
import org.json.JSONObject

class MainActivity : TauriActivity() {

    private var attachedWebView: WebView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        // Start foreground keepalive automatically on launch whenever enabled (even before POST_NOTIFICATIONS,
        // Android still elevates process priority to foreground service level).
        if (InpaceKeepAliveService.isKeepAliveEnabled(this)) {
            startOrUpdateKeepAlive("Inpace · 24/7 时间流运行中", "保持后台高优先级与实时同步", false, 0L)
        }
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        attachedWebView = webView
        webView.addJavascriptInterface(InpaceAndroidBridge(this), "InpaceAndroid")
    }

    override fun onResume() {
        super.onResume()
        notifyWebView("inpace:android-resume")
    }

    internal fun notifyWebView(eventName: String) {
        runOnUiThread {
            attachedWebView?.evaluateJavascript(
                "window.dispatchEvent(new Event('$eventName'));",
                null
            )
        }
    }

    internal fun isIgnoringBatteryOptimizations(): Boolean {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
        return pm.isIgnoringBatteryOptimizations(packageName)
    }

    internal fun isNotificationsGranted(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return true
        }
        return ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
    }

    internal fun isExactAlarmGranted(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return true
        }
        val am = getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return false
        return am.canScheduleExactAlarms()
    }

    internal fun startOrUpdateKeepAlive(
        title: String,
        subtitle: String,
        isCountdown: Boolean,
        refEpochMs: Long
    ): Boolean {
        if (!InpaceKeepAliveService.isKeepAliveEnabled(this)) {
            return false
        }
        return try {
            val intent = InpaceKeepAliveService.buildSyncIntent(
                context = this,
                title = title,
                subtitle = subtitle,
                isCountdown = isCountdown,
                refEpochMs = refEpochMs,
                holdWakeLock = InpaceKeepAliveService.isWakeLockEnabled(this)
            )
            ContextCompat.startForegroundService(this, intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    internal fun stopKeepAlive() {
        try {
            val intent = Intent(this, InpaceKeepAliveService::class.java).apply {
                action = InpaceKeepAliveService.ACTION_STOP
            }
            startService(intent)
        } catch (_: Exception) {
            stopService(Intent(this, InpaceKeepAliveService::class.java))
        }
    }

    @SuppressLint("BatteryLife")
    internal fun requestIgnoreBatteryOptimizations(): Boolean {
        return try {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
            true
        } catch (_: Exception) {
            try {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                true
            } catch (_: Exception) {
                openAppDetailsSettings()
            }
        }
    }

    internal fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            notifyWebView("inpace:android-resume")
            return
        }
        runOnUiThread {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS)) { granted ->
                if (granted == true && InpaceKeepAliveService.isKeepAliveEnabled(this)) {
                    startOrUpdateKeepAlive("Inpace · 24/7 时间流运行中", "保持后台高优先级与实时同步", false, 0L)
                }
                notifyWebView("inpace:android-resume")
            }
        }
    }

    internal fun requestExactAlarmPermission(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return true
        }
        return try {
            val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
            true
        } catch (_: Exception) {
            openAppDetailsSettings()
        }
    }

    internal fun openAppDetailsSettings(): Boolean {
        return try {
            val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }
}

class InpaceAndroidBridge(private val activity: MainActivity) {

    @JavascriptInterface
    fun getBackgroundStatus(): String {
        val obj = JSONObject().apply {
            put("isAndroid", true)
            put("sdkInt", Build.VERSION.SDK_INT)
            put("ignoringBatteryOptimizations", activity.isIgnoringBatteryOptimizations())
            put("notificationsGranted", activity.isNotificationsGranted())
            put("exactAlarmGranted", activity.isExactAlarmGranted())
            put("keepAliveEnabled", InpaceKeepAliveService.isKeepAliveEnabled(activity))
            put("keepAliveRunning", InpaceKeepAliveService.isRunning)
            put("wakeLockEnabled", InpaceKeepAliveService.isWakeLockEnabled(activity))
        }
        return obj.toString()
    }

    @JavascriptInterface
    fun requestIgnoreBatteryOptimizations(): Boolean {
        return activity.requestIgnoreBatteryOptimizations()
    }

    @JavascriptInterface
    fun requestNotificationPermission() {
        activity.requestNotificationPermission()
    }

    @JavascriptInterface
    fun requestExactAlarmPermission(): Boolean {
        return activity.requestExactAlarmPermission()
    }

    @JavascriptInterface
    fun openAppDetailsSettings(): Boolean {
        return activity.openAppDetailsSettings()
    }

    @JavascriptInterface
    fun setKeepAliveEnabled(enabled: Boolean): Boolean {
        InpaceKeepAliveService.setKeepAliveEnabled(activity, enabled)
        val ok = if (enabled) {
            activity.startOrUpdateKeepAlive("Inpace · 24/7 时间流运行中", "保持后台高优先级与实时同步", false, 0L)
        } else {
            activity.stopKeepAlive()
            true
        }
        activity.notifyWebView("inpace:android-resume")
        return ok
    }

    @JavascriptInterface
    fun setWakeLockEnabled(enabled: Boolean): Boolean {
        InpaceKeepAliveService.setWakeLockEnabled(activity, enabled)
        if (InpaceKeepAliveService.isKeepAliveEnabled(activity) && InpaceKeepAliveService.isRunning) {
            val prefs = activity.getSharedPreferences(InpaceKeepAliveService.PREFS_NAME, Context.MODE_PRIVATE)
            val title = prefs.getString(InpaceKeepAliveService.KEY_LAST_TITLE, null)
                ?: "Inpace · 24/7 时间流运行中"
            val subtitle = prefs.getString(InpaceKeepAliveService.KEY_LAST_SUBTITLE, null)
                ?: "保持后台高优先级与实时同步"
            val isCountdown = prefs.getBoolean(InpaceKeepAliveService.KEY_LAST_IS_COUNTDOWN, false)
            val refEpochMs = prefs.getLong(InpaceKeepAliveService.KEY_LAST_REF_EPOCH_MS, 0L)
            activity.startOrUpdateKeepAlive(title, subtitle, isCountdown, refEpochMs)
        }
        activity.notifyWebView("inpace:android-resume")
        return true
    }

    @JavascriptInterface
    fun syncKeepAlive(
        title: String,
        subtitle: String,
        isCountdown: Boolean,
        refEpochMs: Long
    ): Boolean {
        return activity.startOrUpdateKeepAlive(title, subtitle, isCountdown, refEpochMs)
    }

    @JavascriptInterface
    fun stopKeepAlive() {
        activity.stopKeepAlive()
    }
}
