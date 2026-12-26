package top.inpace.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat

/**
 * High-priority Android Foreground Service (`specialUse`) keeping Inpace's process elevated
 * (`oom_adj` foreground service priority) and rendering a live, zero-CPU native chronometer
 * notification in the Android status bar.
 */
class InpaceKeepAliveService : Service() {

    companion object {
        const val PREFS_NAME = "inpace_android_bg"
        const val KEY_KEEPALIVE_ENABLED = "keepalive_enabled"
        const val KEY_WAKELOCK_ENABLED = "wakelock_enabled"
        const val KEY_LAST_TITLE = "last_title"
        const val KEY_LAST_SUBTITLE = "last_subtitle"
        const val KEY_LAST_IS_COUNTDOWN = "last_is_countdown"
        const val KEY_LAST_REF_EPOCH_MS = "last_ref_epoch_ms"

        const val CHANNEL_ID = "inpace_keepalive_v1"
        const val NOTIFICATION_ID = 1001

        const val ACTION_SYNC = "top.inpace.app.action.KEEPALIVE_SYNC"
        const val ACTION_STOP = "top.inpace.app.action.KEEPALIVE_STOP"

        const val EXTRA_TITLE = "title"
        const val EXTRA_SUBTITLE = "subtitle"
        const val EXTRA_IS_COUNTDOWN = "is_countdown"
        const val EXTRA_REF_EPOCH_MS = "ref_epoch_ms"
        const val EXTRA_HOLD_WAKELOCK = "hold_wakelock"

        @Volatile
        var isRunning: Boolean = false
            private set

        fun isKeepAliveEnabled(context: Context): Boolean {
            return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(KEY_KEEPALIVE_ENABLED, true)
        }

        fun setKeepAliveEnabled(context: Context, enabled: Boolean) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_KEEPALIVE_ENABLED, enabled)
                .apply()
        }

        fun isWakeLockEnabled(context: Context): Boolean {
            return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(KEY_WAKELOCK_ENABLED, false)
        }

        fun setWakeLockEnabled(context: Context, enabled: Boolean) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_WAKELOCK_ENABLED, enabled)
                .apply()
        }

        fun buildSyncIntent(
            context: Context,
            title: String,
            subtitle: String,
            isCountdown: Boolean,
            refEpochMs: Long,
            holdWakeLock: Boolean
        ): Intent {
            return Intent(context, InpaceKeepAliveService::class.java).apply {
                action = ACTION_SYNC
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_SUBTITLE, subtitle)
                putExtra(EXTRA_IS_COUNTDOWN, isCountdown)
                putExtra(EXTRA_REF_EPOCH_MS, refEpochMs)
                putExtra(EXTRA_HOLD_WAKELOCK, holdWakeLock)
            }
        }
    }

    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            releaseWakeLock()
            isRunning = false
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val title = intent?.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() }
            ?: prefs.getString(KEY_LAST_TITLE, null)
            ?: "Inpace · 24/7 时间流运行中"
        val subtitle = intent?.getStringExtra(EXTRA_SUBTITLE)
            ?: prefs.getString(KEY_LAST_SUBTITLE, null)
            ?: "保持后台高优先级与实时同步"
        val isCountdown = if (intent?.hasExtra(EXTRA_IS_COUNTDOWN) == true) {
            intent.getBooleanExtra(EXTRA_IS_COUNTDOWN, false)
        } else {
            prefs.getBoolean(KEY_LAST_IS_COUNTDOWN, false)
        }
        val refEpochMs = if (intent?.hasExtra(EXTRA_REF_EPOCH_MS) == true) {
            intent.getLongExtra(EXTRA_REF_EPOCH_MS, 0L)
        } else {
            prefs.getLong(KEY_LAST_REF_EPOCH_MS, 0L)
        }
        val holdWakeLock = if (intent?.hasExtra(EXTRA_HOLD_WAKELOCK) == true) {
            intent.getBooleanExtra(EXTRA_HOLD_WAKELOCK, false)
        } else {
            isWakeLockEnabled(this)
        }

        prefs.edit()
            .putString(KEY_LAST_TITLE, title)
            .putString(KEY_LAST_SUBTITLE, subtitle)
            .putBoolean(KEY_LAST_IS_COUNTDOWN, isCountdown)
            .putLong(KEY_LAST_REF_EPOCH_MS, refEpochMs)
            .apply()

        syncWakeLock(holdWakeLock)

        val notification = buildNotification(title, subtitle, isCountdown, refEpochMs)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        isRunning = true

        return START_STICKY
    }

    override fun onDestroy() {
        releaseWakeLock()
        isRunning = false
        super.onDestroy()
    }

    private fun ensureChannel() {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channel = NotificationChannel(
            CHANNEL_ID,
            "后台时间流保活",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "保持 Inpace 在后台高优先级运行并实时显示当前专注计时"
            setShowBadge(false)
            setSound(null, null)
            enableVibration(false)
        }
        mgr.createNotificationChannel(channel)
    }

    private fun buildNotification(
        title: String,
        subtitle: String,
        isCountdown: Boolean,
        refEpochMs: Long
    ): Notification {
        val launchIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPending = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_inpace)
            .setColor(0xFF6AD6A8.toInt())
            .setContentTitle(title)
            .setContentText(subtitle)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(contentPending)

        if (refEpochMs > 0L) {
            builder.setShowWhen(true)
            builder.setWhen(refEpochMs)
            builder.setUsesChronometer(true)
            builder.setChronometerCountDown(isCountdown)
        } else {
            builder.setShowWhen(false)
        }

        return builder.build()
    }

    private fun syncWakeLock(shouldHold: Boolean) {
        if (shouldHold) {
            if (wakeLock?.isHeld == true) return
            try {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                val lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "top.inpace.app:keepalive")
                lock.setReferenceCounted(false)
                lock.acquire()
                wakeLock = lock
            } catch (_: Exception) {
                // Ignore WakeLock acquisition errors on restricted ROMs.
            }
        } else {
            releaseWakeLock()
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {
            // Ignore release errors.
        } finally {
            wakeLock = null
        }
    }
}
