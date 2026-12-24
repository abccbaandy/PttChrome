package io.github.abccbaandy.pttchrome

import android.Manifest
import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.SystemClock
import android.util.Log
import android.view.PixelCopy
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.IntentCompat
import androidx.core.graphics.createBitmap
import androidx.core.net.toUri
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * WebView 殼：載入線上網頁版（或 App 設定的 dev server，[PageSource]），並注入兩樣東西（只給當前來源的 origin）：
 *  - `window.__PTT_ANDROID__`（document-start script）：本機 proxy 的連線位址
 *  - `window.PttAndroid`（WebMessageListener）：密碼管理員 bridge（[CredentialBridge]）
 * 網頁端對應 src/js/android_bridge.js。架構與限制見 docs/android-app.md。
 */
class MainActivity : ComponentActivity() {
    private lateinit var root: FrameLayout
    private var webView: WebView? = null
    private var service: ConnectionService? = null
    private var bound = false
    private val credentials by lazy { CredentialBridge(this) }
    private val settings by lazy { AppSettings(this) }
    private val updater by lazy { AppUpdater(this) }
    /** bridge 'fetchImage' 同時最多幾張（ImageFetch.kt）。 */
    private val imageFetchSlots = Semaphore(2)
    /** bridge 'fetchOg' 同時最多幾個（OgFetch.kt）。 */
    private val ogFetchSlots = Semaphore(2)
    /** 行動數據／計費網路判定（bridge 'networkState'；變了就發 'pttandroid:network' 給網頁）。 */
    private val networkWatch by lazy {
        NetworkWatch(this, onSwitch = { reportNetworkChange() }) { reportNetwork(it) }
    }
    /** 目前 WebView 載入的來源；注入規則跟著 WebView 建立時決定，換來源＝重建 WebView。 */
    private var pageSource = PageSource.PRODUCTION
    /** 注入給目前這個 WebView 的站台（協議在 App 設定改了，就要重建 WebView 重新注入）。 */
    private var siteInUse = ""
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    private val fileChooser = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
        fileCallback = null
    }

    /** bridge 'saveFile' 等使用者在系統「儲存檔案」對話框選位置；同一時間只有一個。 */
    private var pendingSave: PendingSave? = null

    private class PendingSave(val id: Int, val text: String, val reply: (JSONObject) -> Unit)

    private val saveDocument = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val p = pendingSave ?: return@registerForActivityResult
        pendingSave = null
        val uri = result.data?.data
        val out = JSONObject().put("id", p.id)
        if (result.resultCode != RESULT_OK || uri == null) {
            p.reply(out.put("ok", false).put("error", "cancelled"))
            return@registerForActivityResult
        }
        lifecycleScope.launch {
            val ok = withContext(Dispatchers.IO) {
                try {
                    contentResolver.openOutputStream(uri, "wt")?.use { it.write(p.text.toByteArray(Charsets.UTF_8)) } != null
                } catch (e: Exception) {
                    Log.w(TAG, "saveFile: $e")
                    false
                }
            }
            Toast.makeText(this@MainActivity, if (ok) R.string.file_saved else R.string.file_save_failed, Toast.LENGTH_SHORT).show()
            p.reply(if (ok) out.put("ok", true) else out.put("ok", false).put("error", "failed"))
        }
    }

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            val s = (binder as ConnectionService.LocalBinder).service
            service = s
            s.onQuitRequested = { finishAndRemoveTask() }
            if (webView == null) {
                BootTrace.mark("serviceConnected")
                createWebView(s.site)
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            service = null
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        BootTrace.mark("onCreate")
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        // savedInstanceState 非 null＝整個 App process 曾在背景被系統砍掉、這次是系統還原
        //（使用者自己從桌面冷啟動時是 null）。連線與頁面都是新的。見下方「背景回前景診斷」。
        if (savedInstanceState != null) {
            Log.w(TAG, "activity restored after process death")
            Toast.makeText(this, R.string.process_restored, Toast.LENGTH_LONG).show()
            // 同 renderer 被回收：網頁接回背景前存的閱讀位置（localStorage 跟著 App 資料活著）。
            restoringRenderer = true
        }
        root = FrameLayout(this)
        root.defaultFocusHighlightEnabled = false // 會暫時接手焦點（releaseWebViewFocus），不要畫焦點框
        setContentView(root)
        networkWatch.start()
        // 系統列、瀏海讓出來；**軟鍵盤刻意不讓**：鍵盤把 WebView 縮小＝layout resize ⇒ 網頁重算
        // 列數、重送 NAWS（docs/mobile.md「軟鍵盤蓋住底列」）。改成鍵盤疊在上面，高度用事件告訴網頁，
        // 網頁走跟手機 Chrome 同一條 keyboardInset 路徑（android_bridge.js 'pttandroid:ime'）。
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            reportImeInset(((ime - bars.bottom).coerceAtLeast(0) / resources.displayMetrics.density).toInt())
            WindowInsetsCompat.CONSUMED
        }

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
        ) {
            showMessage(getString(R.string.webview_unsupported))
            return
        }

        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }

        SettingsActivity.publishShortcut(this)

        // 系統還原（process 被砍、從最近使用畫面重開）會把當初的啟動 intent 再交一次：那條連結早就跳過了，
        // 不重跳（同網頁版「pending 只在記憶體」的理由，docs/deep-link.md）。
        if (savedInstanceState == null && (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) {
            handleViewIntent(intent)
        }

        val intent = Intent(this, ConnectionService::class.java)
        startForegroundService(intent)
        bound = bindService(intent, connection, Context.BIND_AUTO_CREATE)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val wv = webView
                // 網頁自己疊了 history sentinel 把「上一頁」轉成 PTT 的左鍵（history_back_guard.js），
                // 所以能 goBack 就交給網頁。sentinel 要等使用者第一次觸碰才疊：從外部連結開 App、
                // 自動登入＋跳文全程沒碰畫面時 canGoBack 為 false ⇒ 問網頁 pttHostBack() 要不要吃下
                //（送 ←／收 sheet／提示）。網頁放行（或舊版網頁沒有它）才把 App 丟到背景，
                // 不結束——結束就斷線了。
                when {
                    wv == null -> moveTaskToBack(true)
                    wv.canGoBack() -> wv.goBack()
                    else -> wv.evaluateJavascript(HOST_BACK_JS) { if (it != "true") moveTaskToBack(true) }
                }
            }
        })
    }

    // RequiresFeature：DOCUMENT_START_SCRIPT／WEB_MESSAGE_LISTENER 已在 onCreate 檢查，不支援就不會走到這裡。
    // MissingOnRenderProcessGone：下方匿名 WebViewClient 有實作，lint 認不出 Kotlin 匿名物件（誤報）。
    @SuppressLint("SetJavaScriptEnabled", "RequiresFeature", "MissingOnRenderProcessGone")
    private fun createWebView(site: String) {
        siteInUse = site
        val wv = SelectionWebView(this) { openInExternalBrowser(it) }
        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            // 預設是 true：頁面（或文章裡的惡意連結）可以讀 content:// 與 file://。本 App 用不到
            //（上傳圖片走 onShowFileChooser，不受影響），關掉。CodeQL websettings-allow-content-access。
            allowContentAccess = false
            allowFileAccess = false
            // 預設 true：接著實體鍵盤時，每次 requestFocus（restoreWebViewFocus）都會跳到網頁第一個可聚焦的元素。
            setNeedInitialFocus(false)
            // 不在畫面上時也保留已畫好的 tiles：切背景再回來不必整頁重新 raster（回前景黑畫面）。
            offscreenPreRaster = true
            // 雙指縮放：WebView 預設 builtInZoomControls=false ⇒ 手勢被吞掉，viewport 沒鎖也放不大
            //（Chrome 可以、APK 不行）。開內建縮放、隱藏 +/- 按鈕，行為才與 Chrome 一致（docs/mobile.md）。
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            // target=_blank／window.open 要走 onCreateWindow 才接得住（見下方 openInExternalBrowser）。
            // 關掉多視窗時它們會改成「在本頁導航」：網頁的 beforeunload 先跑、跳出「離開這個網站？」，
            // 選離開就把 BBS 畫面換掉。
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = true
            // https 頁面連 ws://127.0.0.1 的本機 proxy。network_security_config 只放行 127.0.0.1 明文。
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            userAgentString = "$userAgentString PttChromeAndroid/${BuildConfig.VERSION_NAME}"
        }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        // 背景時 renderer 仍維持高優先度，降低被系統回收（回收＝網頁狀態全失、連線跟著斷）的機率。
        wv.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)

        val page = settings.pageSource()
        pageSource = page
        if (page.isDev) Toast.makeText(this, getString(R.string.dev_mode_toast, page.origin), Toast.LENGTH_LONG).show()
        val origins = setOf(page.origin)
        // restored：這個 WebView 是 renderer 被回收後換上的（網頁據此接回背景前存的閱讀位置，
        // reconnect_resume.js#loadRendererSnapshot）。只給這一次，之後重載（換頁面來源）不算。
        val config = JSONObject()
            .put("version", BuildConfig.VERSION_NAME)
            .put("site", site)
            .put("restored", restoringRenderer)
            // 認得 bridge 'quitApp'：網頁據此才給「登出並關閉 App」（舊版 APK 沒有這個欄位）。
            .put("quitApp", true)
            // 認得 bridge 'setProtocol'：網頁據此才在連線失敗提示給「改用另一個協議」（docs/ssh.md「APK」）。
            .put("setProtocol", true)
            // 認得 bridge 'networkState' 並會發 'pttandroid:network'：網頁據此才在行動網路時改成點了才開圖。
            .put("networkState", true)
            // 認得 bridge 'fetchImage'：網頁據此才在存離線文章時把圖片一起抓回來（ImageFetch.kt）。
            .put("fetchImage", true)
            // 認得 bridge 'fetchOg'：網頁據此才讓 https 連結的預覽卡由原生直接抓、不經 Worker（OgFetch.kt）。
            .put("fetchOg", true)
            // 認得 bridge 'selectMenu'：網頁據此才把快速搜尋推進原生選字列、長按內文改成直接選字（SelectionWebView.kt）。
            .put("selectMenu", true)
        restoringRenderer = false
        WebViewCompat.addDocumentStartJavaScript(
            wv, "window.__PTT_ANDROID__ = Object.freeze($config);", origins
        )
        WebViewCompat.addWebMessageListener(wv, "PttAndroid", origins) { _, message, sourceOrigin, isMainFrame, reply ->
            if (!isMainFrame || sourceOrigin.toString() != page.origin) return@addWebMessageListener
            val request = try { JSONObject(message.data ?: return@addWebMessageListener) } catch (_: Exception) { return@addWebMessageListener }
            when (request.optString("op")) {
                "openAppSettings" -> {
                    openSettings()
                    reply.postMessage(JSONObject().put("id", request.optInt("id")).put("ok", true).toString())
                    return@addWebMessageListener
                }
                "selectMenu" -> {
                    wv.setMenuItems(SelectionMenu.parse(request.optJSONArray("items")))
                    reply.postMessage(JSONObject().put("id", request.optInt("id")).put("ok", true).toString())
                    return@addWebMessageListener
                }
                "saveFile" -> {
                    saveFile(request) { reply.postMessage(it.toString()) }
                    return@addWebMessageListener
                }
                "setProtocol" -> {
                    // 連線失敗提示的「改用 SSH／改用 WebSocket」：寫進 App 設定，回新協議的本機站台，
                    // 網頁拿它立即重連（不重建 WebView：連線狀態以外的網頁狀態都留著）。
                    val protocol = request.optString("protocol")
                    val s = service
                    val res = JSONObject().put("id", request.optInt("id"))
                    if (s == null || !AppConfig.isProtocol(protocol)) {
                        res.put("ok", false).put("error", "failed")
                    } else {
                        settings.protocol = protocol
                        siteInUse = s.site
                        res.put("ok", true).put("site", s.site)
                    }
                    reply.postMessage(res.toString())
                    return@addWebMessageListener
                }
                "quitApp" -> {
                    // 「登出並關閉 App」：網頁已走完 PTT 正常登出。跟通知的「中斷連線並關閉」同一條；
                    // 服務還沒綁上（不該發生）就只收掉畫面。不回覆：Activity 馬上結束。
                    service?.quit() ?: finishAndRemoveTask()
                    return@addWebMessageListener
                }
                "networkState" -> {
                    reply.postMessage(
                        JSONObject().put("id", request.optInt("id")).put("ok", true)
                            .put("metered", networkWatch.metered).toString()
                    )
                    return@addWebMessageListener
                }
                "fetchImage" -> {
                    // 離線文章存圖（P107）：網路與縮圖在 IO 執行緒，回覆回到主執行緒送。
                    val id = request.optInt("id")
                    val url = request.optString("url")
                    lifecycleScope.launch {
                        // 同時最多兩張：網頁一次全丟過來時，解碼的記憶體不會疊加。
                        val res = imageFetchSlots.withPermit {
                            withContext(Dispatchers.IO) {
                                try {
                                    ImageFetch.fetch(id, url)
                                } catch (e: Exception) {
                                    Log.w(TAG, "fetchImage: $e")
                                    ImageFetch.failed(id, "failed")
                                } catch (_: OutOfMemoryError) {
                                    ImageFetch.failed(id, "tooLarge")
                                }
                            }
                        }
                        reply.postMessage(res.toString())
                    }
                    return@addWebMessageListener
                }
                "fetchOg" -> {
                    // 網頁連結預覽卡（P110）：網路在 IO 執行緒。網頁端已限同時 2 個，這裡再守一次。
                    val id = request.optInt("id")
                    val url = request.optString("url")
                    lifecycleScope.launch {
                        val res = ogFetchSlots.withPermit {
                            withContext(Dispatchers.IO) {
                                try {
                                    OgFetch.reply(id, OgFetch.fetch(url))
                                } catch (e: Exception) {
                                    Log.w(TAG, "fetchOg: $e")
                                    OgFetch.failed(id, "failed")
                                }
                            }
                        }
                        reply.postMessage(res.toString())
                    }
                    return@addWebMessageListener
                }
                "notify" -> {
                    // 水球系統通知（MessageNotifier.kt）：App 在前景就不跳，使用者正看著畫面。
                    val notice = parseNotice(request)
                    val background = !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
                    if (notice != null && background) MessageNotifier.post(this, notice)
                    reply.postMessage(
                        JSONObject().put("id", request.optInt("id")).put("ok", notice != null && background).toString()
                    )
                    return@addWebMessageListener
                }
            }
            lifecycleScope.launch { reply.postMessage(credentials.handle(request)) }
        }

        wv.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) = BootTrace.mark("pageStarted")
            override fun onPageCommitVisible(view: WebView, url: String?) = BootTrace.mark("pageCommitVisible")
            // 網頁的 history sentinel（history_back_guard.js）每次 pushState／back 都會再觸發
            // onPageFinished ⇒ Resource Timing 每個 WebView 只排一次；10 秒內 WebView 可能已被換掉
            //（切換頁面來源、renderer 回收），回呼前確認它還是現役的那個。
            private var timingScheduled = false

            override fun onPageFinished(view: WebView, url: String?) {
                BootTrace.mark("pageFinished")
                if (timingScheduled) return
                timingScheduled = true
                view.postDelayed({
                    if (webView !== view) return@postDelayed
                    view.evaluateJavascript(BootTrace.RESOURCE_TIMING_JS) { BootTrace.mark("timing $it") }
                }, 10_000)
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (url.scheme == APP_LINK_SCHEME) {
                    handleAppLink(url)
                    return true
                }
                if (isAppPage(url)) return false
                // 文章裡的網址、圖片原圖等：交給系統瀏覽器，不要把 BBS 畫面換掉。
                openInExternalBrowser(url)
                return true
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) {
                    view.loadDataWithBaseURL(null, errorPageHtml(error.description), "text/html", "utf-8", null)
                }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                // renderer 被回收：這個 WebView 物件已不能用，換一個新的重新載入（連線會重建）。
                Log.w(TAG, "renderer gone: didCrash=${detail.didCrash()} priority=${detail.rendererPriorityAtExit()}")
                if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
                    Toast.makeText(this@MainActivity, R.string.renderer_recreated, Toast.LENGTH_LONG).show()
                } else {
                    rendererRecreated = true
                }
                restoringRenderer = true
                recreateWebView()
                return true
            }
        }
        wv.webChromeClient = object : WebChromeClient() {
            // 網頁開新視窗（文章連結 target=_blank、右鍵選單搜尋的 window.open）：給一個不掛到畫面上的
            // 暫時 WebView 當新視窗，只為了拿到它要載入的網址，轉給外部瀏覽器後就丟掉。
            override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
                if (!isUserGesture) return false
                val popup = WebView(this@MainActivity)
                // 只用來拿網址，什麼都不需要；跟主 WebView 一樣關掉 content:// 與 file://（CodeQL）。
                popup.settings.apply {
                    javaScriptEnabled = false
                    allowContentAccess = false
                    allowFileAccess = false
                }
                popup.webViewClient = object : WebViewClient() {
                    private var handled = false
                    private fun forward(url: Uri?) {
                        if (handled || url == null || url.scheme == "about") return
                        handled = true
                        openInExternalBrowser(url)
                        discard()
                    }
                    // 不能用 popup.post：它沒掛到畫面上，View.post 會一直排著、永遠不跑 ⇒ 每開一個連結就漏一個 WebView。
                    private fun discard() = root.post { popup.destroy() }
                    // 跟主 WebView 共用同一個 renderer：被回收時只要有一個 WebView 沒接，系統就結束整個 App。
                    override fun onRenderProcessGone(v: WebView, detail: RenderProcessGoneDetail): Boolean {
                        handled = true
                        discard()
                        return true
                    }
                    override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
                        forward(request.url)
                        return true
                    }
                    // 部分 WebView 版本新視窗的第一次導航不經 shouldOverrideUrlLoading。
                    override fun onPageStarted(v: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                        v.stopLoading()
                        forward(url?.toUri())
                    }
                }
                (resultMsg.obj as WebView.WebViewTransport).webView = popup
                resultMsg.sendToTarget()
                return true
            }

            override fun onShowFileChooser(
                view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams,
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    fileChooser.launch(params.createIntent())
                    true
                } catch (_: Exception) {
                    fileCallback = null
                    false
                }
            }
        }

        root.addView(wv, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        webView = wv
        val fragment = pendingDeepLink
        pendingDeepLink = null
        wv.loadUrl(if (fragment != null) "${page.url}#$fragment" else page.url)
    }

    // ---- Deep link（docs/deep-link.md「Android APK」）----
    // 外部 App 點 ptt.cc 文章或本站連結 → 換成網頁的 deep link fragment。網頁端零改動：
    // 冷啟動＝帶 fragment 載入（開站讀網址那條），已開著＝設 location.hash（hashchange 那條，不重載、不重新登入）。

    /** WebView 還沒建好（等 ConnectionService 綁定）時先收著，createWebView 時帶進網址。 */
    private var pendingDeepLink: String? = null

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleViewIntent(intent)
    }

    private fun handleViewIntent(intent: Intent?) {
        if (intent?.action == Intent.ACTION_SEND) {
            handleShareIntent(intent)
            return
        }
        if (intent?.action != Intent.ACTION_VIEW) return
        val url = intent.dataString ?: return
        when (val r = DeepLink.classify(url)) {
            is DeepLink.Result.Article -> deliverDeepLink(r.fragment)
            DeepLink.Result.OpenApp -> {}
            DeepLink.Result.NotOurs -> openInBrowserOnly(url.toUri())
        }
    }

    /**
     * 分享選單選了 PttChrome（P69）：分享文字原樣包成 fragment 交給網頁（同一條 deep link 入口），
     * 找連結、開關、找不到的提示都由網頁決定。不轉手交給瀏覽器（使用者是主動分享給本 App）。
     */
    private fun handleShareIntent(intent: Intent) {
        DeepLink.shareFragment(intent.getStringExtra(Intent.EXTRA_TEXT))?.let { deliverDeepLink(it) }
    }

    private fun deliverDeepLink(fragment: String) {
        val wv = webView
        if (wv == null) {
            pendingDeepLink = fragment
            return
        }
        val current = wv.url?.toUri()
        if (current != null && isAppPage(current)) {
            wv.evaluateJavascript(DeepLink.hashNavigationJs(fragment), null)
        } else {
            // 載入失敗頁（data:）之類：整頁重載。
            wv.loadUrl("${pageSource.url}#$fragment")
        }
    }

    /**
     * 接不住的連結交還瀏覽器。不能用一般 ACTION_VIEW：使用者把 ptt.cc 設成本 App 預設開啟時會解析回自己，
     * 無限循環。selector 只用來挑「預設瀏覽器」這個目標，送過去的仍是原本的 VIEW intent。
     */
    private fun openInBrowserOnly(url: Uri) {
        val view = Intent(Intent.ACTION_VIEW, url).apply {
            selector = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER)
        }
        try { startActivity(view) } catch (_: Exception) {}
    }

    // ---- 載入失敗頁＋App 設定入口 ----
    // 失敗頁是 data: 頁，上面的連結用自訂 scheme 回到原生（shouldOverrideUrlLoading 攔下）。
    // dev server 模式最常見的失敗是電腦沒開 dev server，所以多給「改回正式版」。

    private fun errorPageHtml(description: CharSequence): String {
        val esc = { s: String -> android.text.Html.escapeHtml(s) }
        val link = { href: String, label: String -> "<p><a style='color:#4a90d9' href='$href'>${esc(label)}</a></p>" }
        val sb = StringBuilder("<body style='background:#000;color:#ccc;font:16px sans-serif;padding:24px'>")
        sb.append(esc(getString(R.string.page_error, description)).replace("\n", "<br>"))
        if (pageSource.isDev) sb.append("<p>").append(esc(getString(R.string.page_error_dev, pageSource.origin))).append("</p>")
        sb.append(link(pageSource.url, getString(R.string.page_error_reload)))
        if (pageSource.isDev) sb.append(link("$APP_LINK_SCHEME://use-production", getString(R.string.page_error_use_production)))
        sb.append(link("$APP_LINK_SCHEME://settings", getString(R.string.settings_title)))
        return sb.append("</body>").toString()
    }

    private fun handleAppLink(url: Uri) {
        when (url.host) {
            "settings" -> openSettings()
            "use-production" -> {
                settings.devServerEnabled = false
                applyPageSourceChange()
            }
        }
    }

    private fun openSettings() {
        startActivity(Intent(this, SettingsActivity::class.java))
    }

    // WebView 不處理 a[download]／blob: 下載（設定未裝 DownloadListener，且 blob: 網址原生端也讀不到），
    // 網頁的 downloadAsFile 改把內容經 bridge 交過來，由系統「儲存檔案」對話框（SAF）讓使用者選位置。
    // SAF 不需要儲存權限，minSdk 26 起都可用。
    private fun saveFile(request: JSONObject, reply: (JSONObject) -> Unit) {
        val id = request.optInt("id")
        if (pendingSave != null) {
            reply(JSONObject().put("id", id).put("ok", false).put("error", "busy"))
            return
        }
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = request.optString("mime").ifEmpty { "application/octet-stream" }
            putExtra(Intent.EXTRA_TITLE, safeFileName(request.optString("filename")))
        }
        pendingSave = PendingSave(id, request.optString("text"), reply)
        try {
            saveDocument.launch(intent)
        } catch (e: Exception) {
            Log.w(TAG, "saveFile launch: $e")
            pendingSave = null
            reply(JSONObject().put("id", id).put("ok", false).put("error", "failed"))
        }
    }

    /**
     * App 設定改了頁面來源或連線協議：重建 WebView（注入的 origin 規則與站台只能在建立時給）。
     * 回傳是否有重建。
     */
    private fun applyPageSourceChange(): Boolean {
        if (webView == null) return false
        if (settings.pageSource() == pageSource && (service?.site ?: siteInUse) == siteInUse) return false
        service?.refreshNotification()
        recreateWebView()
        return true
    }

    private var lastImeInset = -1

    private fun reportImeInset(cssPx: Int) {
        if (cssPx == lastImeInset) return
        lastImeInset = cssPx
        webView?.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('pttandroid:ime',{detail:{inset:$cssPx}}))", null,
        )
    }

    private fun reportNetwork(metered: Boolean) {
        webView?.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('pttandroid:network',{detail:{metered:$metered}}))", null,
        )
    }

    private fun reportNetworkChange() {
        webView?.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('pttandroid:networkchange'))", null,
        )
    }

    /** 選字列的「分享」由 WebView 直接開分享面板、不經過網頁（「複製」有 copy 事件）⇒ 在送出前把文字收乾淨。 */
    override fun startActivity(intent: Intent, options: Bundle?) {
        val send = if (intent.action == Intent.ACTION_CHOOSER) {
            IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
        } else null
        val text = send?.takeIf { it.action == Intent.ACTION_SEND }?.getStringExtra(Intent.EXTRA_TEXT)
        if (text != null) {
            val clean = SelectionMenu.cleanText(text)
            if (BuildConfig.DEBUG) Log.i("PttSelect", "share ${JSONObject.quote(clean)}")
            intent.putExtra(Intent.EXTRA_INTENT, send.putExtra(Intent.EXTRA_TEXT, clean))
        }
        super.startActivity(intent, options)
    }

    private fun openInExternalBrowser(url: Uri) {
        try { startActivity(Intent(Intent.ACTION_VIEW, url)) } catch (_: Exception) {}
    }

    // ---- 回前景黑畫面（docs/android-app.md「回前景黑畫面」）----
    // 背景一段時間後 renderer 還活著（畫面、連線都是離開時那個），但系統已回收視窗的繪圖資源、
    // WebView 也丟了已畫好的 tiles ⇒ 回前景要等 renderer 重新出幀，期間只看得到黑色的視窗底色。
    // 對策：離開前用 PixelCopy 拍下 WebView，回來先蓋上這張快照，等 WebView 真的出幀再拿掉。
    // 快照不吃觸控（點擊照樣落到底下的 WebView）。
    // renderer／process 若真的被回收（重新載入＋自動登入）則跳 Toast；時間寫進 logcat
    //（adb logcat -s PttChromeApp：away＝離開多久、firstFrame＝回來到出幀）。
    private var rendererRecreated = false
    private var restoringRenderer = false
    private var stoppedAt = 0L
    private var snapshot: Bitmap? = null
    private var snapshotView: ImageView? = null

    override fun onPause() {
        super.onPause()
        captureSnapshot()
        releaseWebViewFocus()
    }

    // ---- 切回 App 時鍵盤不可以自己跳出來（docs/mobile.md「切出去再回來」）----
    // 視窗重新拿到焦點時，有焦點的 View 說自己是文字輸入，系統就自己叫出鍵盤。網頁離開時也會讓輸入框失焦，
    // 但看不見之後 WebView 不出幀、不回報 ⇒ 說的仍是離開前那個答案。所以離開時先把焦點交給不能打字的 root，
    // 系統決定完再還給 WebView。鍵盤開著（使用者打字到一半，含接實體鍵盤時的選字列）就不動，由系統還原。
    private var focusReleased = false

    private fun releaseWebViewFocus() {
        val wv = webView ?: return
        // 不是文字輸入就不會引出鍵盤；不去動它，頁面上選著的字才不會被清掉。
        if (focusReleased || !wv.hasFocus() || !wv.onCheckIsTextEditor()) return
        val imeOpen = ViewCompat.getRootWindowInsets(root)?.isVisible(WindowInsetsCompat.Type.ime()) == true
        Log.i(TAG, "onPause: imeOpen=$imeOpen")
        if (imeOpen) return
        // 不用 clearFocus()：Android 8 與非觸控模式（接著實體鍵盤）下，系統會馬上把焦點再給回 WebView。
        root.isFocusableInTouchMode = true
        focusReleased = root.requestFocus()
    }

    /** 視窗焦點與 onResume 誰先誰後都可能，兩邊都叫它，齊了才還；已經又離開了就留給下一次。 */
    private fun restoreWebViewFocus() {
        if (!focusReleased || !hasWindowFocus() || !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        focusReleased = false
        webView?.requestFocus()
        root.isFocusable = false
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        // ViewRootImpl 在這個回呼**之後**才把「有焦點的 View 是不是文字輸入」告訴系統 ⇒ 排到它後面再還。
        if (hasFocus) root.post { restoreWebViewFocus() }
    }

    override fun onResume() {
        super.onResume()
        // onPause 了但視窗焦點從沒離開（不會有上面那個回呼）。等一下再看：馬上切回來時，視窗焦點可能還沒來得及變。
        if (focusReleased) root.postDelayed({ restoreWebViewFocus() }, RESTORE_FOCUS_FALLBACK_MS)
    }

    override fun onStop() {
        super.onStop()
        stoppedAt = SystemClock.elapsedRealtime()
        Log.i(TAG, "onStop")
        // 背景裡 renderer 隨時可能被回收、網頁來不及收尾：先讓網頁把閱讀位置存起來
        //（reconnect_resume.js 聽 'pttandroid:stop'）。
        webView?.evaluateJavascript("window.dispatchEvent(new CustomEvent('pttandroid:stop'))", null)
    }

    @SuppressLint("RequiresFeature") // VISUAL_STATE_CALLBACK 是 androidx.webkit 內建 fallback，WebView 23+ 都有
    override fun onStart() {
        super.onStart()
        // 回到前景：背景時跳的水球通知收掉（內容在畫面／收件匣裡都看得到）。
        MessageNotifier.cancelAll(this)
        // App 內更新：每天第一次回到前景查一次新版（冷啟動也會走到這裡）；「已更新」通知跟著收掉。
        UpdateNotifier.cancel(this)
        updater.autoCheck()
        if (rendererRecreated) {
            rendererRecreated = false
            Toast.makeText(this, R.string.renderer_recreated, Toast.LENGTH_LONG).show()
        }
        // 從 App 設定回來：來源變了就換新的 WebView，不必蓋舊快照。
        if (applyPageSourceChange()) {
            snapshot = null
            return
        }
        val wv = webView ?: return
        if (stoppedAt == 0L) return
        val start = SystemClock.elapsedRealtime()
        val away = start - stoppedAt
        val cover = showSnapshot(wv)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.VISUAL_STATE_CALLBACK)) {
            WebViewCompat.postVisualStateCallback(wv, start) {
                Log.i(TAG, "onStart: away=${away}ms firstFrame=${SystemClock.elapsedRealtime() - start}ms")
                // callback＝下一次 onDraw 就會畫出新內容；再等兩幀確定畫上去了才掀開。
                if (cover != null) root.postOnAnimation { root.postOnAnimation { hideSnapshot(cover) } }
            }
        } else {
            Log.i(TAG, "onStart: away=${away}ms")
        }
        if (cover != null) root.postDelayed({ hideSnapshot(cover) }, SNAPSHOT_MAX_MS)
    }

    private fun captureSnapshot() {
        val wv = webView ?: return
        if (wv.width == 0 || wv.height == 0 || snapshotView != null) return
        val loc = IntArray(2)
        wv.getLocationInWindow(loc)
        val rect = Rect(loc[0], loc[1], loc[0] + wv.width, loc[1] + wv.height)
        val bmp = createBitmap(wv.width, wv.height)
        try {
            PixelCopy.request(window, rect, bmp, { result ->
                snapshot = if (result == PixelCopy.SUCCESS) bmp else null
            }, Handler(Looper.getMainLooper()))
        } catch (_: IllegalArgumentException) {
            snapshot = null // 視窗 surface 已不在
        }
    }

    private fun showSnapshot(wv: WebView): ImageView? {
        val shot = snapshot ?: return null
        snapshot = null
        // 背景期間轉了方向／改了大小：舊快照對不上，寧可不蓋。
        if (shot.width != wv.width || shot.height != wv.height) return null
        snapshotView?.let { root.removeView(it) }
        val iv = ImageView(this).apply {
            setImageBitmap(shot)
            scaleType = ImageView.ScaleType.MATRIX
            isClickable = false
            isFocusable = false
            importantForAccessibility = android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        root.addView(iv, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        snapshotView = iv
        return iv
    }

    private fun hideSnapshot(iv: ImageView) {
        if (snapshotView !== iv) return
        snapshotView = null
        root.removeView(iv)
    }

    private fun recreateWebView() {
        val old = webView ?: return
        webView = null
        root.removeView(old)
        old.destroy()
        service?.let { createWebView(it.site) }
    }

    private fun isAppPage(url: Uri): Boolean {
        val origin = if (url.port == -1) "${url.scheme}://${url.host}" else "${url.scheme}://${url.host}:${url.port}"
        return origin == pageSource.origin && (url.path ?: "").startsWith(pageSource.url.toUri().path ?: "/")
    }

    private fun showMessage(text: String) {
        root.addView(TextView(this).apply {
            this.text = text
            textSize = 16f
            setPadding(48, 48, 48, 48)
        })
    }

    // 刻意不呼叫 webView.onPause()／pauseTimers()：切到背景時網頁仍要處理連線資料（自動登入、
    // 保活、畫面更新），暫停 JS 等於讓連線在網頁那端卡住。

    override fun onDestroy() {
        networkWatch.stop()
        service?.onQuitRequested = null
        if (bound) unbindService(connection)
        if (isFinishing) stopService(Intent(this, ConnectionService::class.java))
        // 先從視窗拆下再 destroy（還掛著就 destroy 會印 cr_AwContents 警告）。
        webView?.let { root.removeView(it); it.destroy() }
        webView = null
        super.onDestroy()
    }

    private companion object {
        const val TAG = "PttChromeApp"
        /** 快照最多蓋這麼久：出幀回呼沒來也要掀開，不能讓使用者對著舊畫面操作。 */
        const val SNAPSHOT_MAX_MS = 5000L
        const val RESTORE_FOCUS_FALLBACK_MS = 500L
        /** 載入失敗頁上的原生動作連結（[handleAppLink]）。 */
        const val APP_LINK_SCHEME = "pttchrome-app"
        /** 網頁 history_back_guard.js 的原生返回入口；回傳值經 evaluateJavascript 序列化成字串 "true"／"false"。 */
        const val HOST_BACK_JS = "typeof window.pttHostBack === 'function' ? window.pttHostBack() === true : false"
    }
}
