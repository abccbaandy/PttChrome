package io.github.abccbaandy.pttchrome

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Binder
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import java.security.SecureRandom

/**
 * 前景服務：持有 [LocalWebSocketProxy]（也就是持有到 PTT 的連線本體）。
 * 有前景服務的 process 不會在切到背景幾秒後被系統凍結／砍連線，這是整個 APK 存在的理由。
 *
 * 生命週期：MainActivity 開啟時 start＋bind；使用者從通知按「中斷連線並關閉」、網頁的
 * 「登出並關閉 App」（[quit]）或 Activity 真的結束（isFinishing）時停掉。
 */
class ConnectionService : Service() {
    inner class LocalBinder : Binder() {
        val service: ConnectionService get() = this@ConnectionService
    }

    private val binder = LocalBinder()
    private val main = Handler(Looper.getMainLooper())
    private lateinit var proxy: LocalWebSocketProxy
    private lateinit var settings: AppSettings

    /**
     * 已經收掉（[quit]／onDestroy）。收尾時斷線會觸發「連線數變了」，那則更新排在通知移除之後才跑，
     * 不擋就會再貼一張沒人收的通知。服務還沒銷毀又被 start（馬上再開 App）就恢復。只在主執行緒讀寫。
     */
    private var stopped = false

    /** MainActivity 綁上時設定：通知的「中斷連線並關閉」要連畫面一起收掉。 */
    var onQuitRequested: (() -> Unit)? = null

    /** 依 App 設定的協議注入給網頁的站台（docs/ssh.md「APK」）：WebSocket ＝ /bbs/<token>，SSH ＝ /ssh/<token>。 */
    val site: String get() = if (settings.protocol == AppConfig.PROTOCOL_SSH) proxy.sshSite else proxy.site

    override fun onCreate() {
        super.onCreate()
        createChannel()
        settings = AppSettings(this)
        proxy = LocalWebSocketProxy(
            token = randomToken(),
            allowedPageOrigin = { settings.pageSource().origin },
            onStateChanged = { n -> main.post { updateNotification(n > 0) } },
            onEvent = BootTrace::mark,
        )
        proxy.start()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_QUIT) {
            quit()
            return START_NOT_STICKY
        }
        stopped = false
        val n = notification(proxy.activeSessions > 0)
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIFICATION_ID, n)
        }
        // 被系統砍掉後不要自己復活：WebView（網頁端狀態）已經不在，空有 proxy 沒有意義。
        return START_NOT_STICKY
    }

    /**
     * 中斷連線並關掉整個 App。兩個入口共用：通知的「中斷連線並關閉」（[ACTION_QUIT]）與網頁的
     * 「登出並關閉 App」（bridge 'quitApp'，網頁已先走完 PTT 正常登出、server 關了線）。
     */
    fun quit() {
        stopped = true
        proxy.disconnectAll()
        onQuitRequested?.invoke()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onDestroy() {
        stopped = true
        proxy.close()
        super.onDestroy()
    }

    /** App 設定切換頁面來源後由 MainActivity 呼叫：通知上的「開發模式」標示要跟著變。 */
    fun refreshNotification() = updateNotification(proxy.activeSessions > 0)

    private fun updateNotification(connected: Boolean) {
        if (stopped) return
        getSystemService(NotificationManager::class.java)?.notify(NOTIFICATION_ID, notification(connected))
    }

    private fun notification(connected: Boolean): Notification {
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val quit = PendingIntent.getService(
            this, 1,
            Intent(this, ConnectionService::class.java).setAction(ACTION_QUIT),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        // dev server 模式要一直看得到：正式版也能開，開著忘了關＝一直在跑電腦上的網頁。
        val page = settings.pageSource()
        val title = if (page.isDev) getString(R.string.notif_title_dev, page.origin) else getString(R.string.notif_title)
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_terminal)
            .setContentTitle(title)
            .setContentText(getString(if (connected) R.string.notif_connected else R.string.notif_idle))
            .setContentIntent(open)
            .setOngoing(true)
            .setShowWhen(false)
            .addAction(Notification.Action.Builder(null, getString(R.string.notif_disconnect), quit).build())
            .build()
    }

    private fun createChannel() {
        val ch = NotificationChannel(CHANNEL, getString(R.string.notif_channel), NotificationManager.IMPORTANCE_LOW)
        ch.setShowBadge(false)
        getSystemService(NotificationManager::class.java)?.createNotificationChannel(ch)
    }

    private fun randomToken(): String {
        val bytes = ByteArray(16)
        SecureRandom().nextBytes(bytes)
        return bytes.joinToString("") { "%02x".format(it) }
    }

    companion object {
        const val ACTION_QUIT = "io.github.abccbaandy.pttchrome.QUIT"
        private const val CHANNEL = "ptt_connection"
        private const val NOTIFICATION_ID = 1
    }
}
