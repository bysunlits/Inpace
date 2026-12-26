package top.inpace.app

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import androidx.core.content.ContextCompat

/**
 * Restores the keepalive ForegroundService after device boot / app update when the user has
 * enabled keepalive AND granted battery optimization exemption. Wrapped safely so Android 15+
 * FGS background start policies never crash on restricted devices.
 */
class BootCompletedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) {
            return
        }
        if (!InpaceKeepAliveService.isKeepAliveEnabled(context)) {
            return
        }
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        if (!pm.isIgnoringBatteryOptimizations(context.packageName)) {
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return
        }
        try {
            val prefs = context.getSharedPreferences(InpaceKeepAliveService.PREFS_NAME, Context.MODE_PRIVATE)
            val title = prefs.getString(InpaceKeepAliveService.KEY_LAST_TITLE, null)
                ?: "Inpace · 24/7 时间流运行中"
            val subtitle = prefs.getString(InpaceKeepAliveService.KEY_LAST_SUBTITLE, null)
                ?: "开机已自动恢复后台高优先级运行"
            val svcIntent = InpaceKeepAliveService.buildSyncIntent(
                context = context,
                title = title,
                subtitle = subtitle,
                isCountdown = false,
                refEpochMs = 0L,
                holdWakeLock = InpaceKeepAliveService.isWakeLockEnabled(context)
            )
            ContextCompat.startForegroundService(context, svcIntent)
        } catch (_: Exception) {
            // Safely ignore ForegroundServiceStartNotAllowedException on restricted Android 15+ devices.
        }
    }
}
