# Android App（`android/`）

動 `android/**`、`src/js/android_bridge.js`、`src/js/credential_store.js`、`src/js/boot_site.js` 前先讀。

## 為什麼要有 APK
- 手機 Chrome 開網頁版，切到別的 App 幾秒後 WebSocket 被系統凍結／切斷。網頁端無解（瀏覽器分頁沒有前景服務）。
- APK ＝ WebView 殼載入**線上** GitHub Pages（`AppConfig.PAGE_URL`，網頁更新不必重裝）＋前景服務持有 PTT 連線。
- 附帶解掉 Origin 白名單：上游由原生 OkHttp 連，Origin 直接寫 `https://term.ptt.cc`（`docs/pttchrome-research.md`）。
- 原型來源：第三方 demo（loopback proxy＋前景服務，模擬器驗過背景 30 秒不斷線）。正式版修掉 demo 的兩個缺陷，見下方「不變量」1、2。

## 架構
```
WebView  https://abccbaandy.github.io/PttChrome/
  ├─ window.__PTT_ANDROID__ = { version, site }     document-start script（只注入 PAGE_ORIGIN）
  ├─ window.PttAndroid                              WebMessageListener（只注入 PAGE_ORIGIN）
  └─ ws://127.0.0.1:<系統挑的 port>/bbs/<token>
        └─ ConnectionService（前景服務 specialUse）
             └─ LocalWebSocketProxy ── OkHttp wss://ws.ptt.cc/bbs（Origin: https://term.ptt.cc，ping 20s）
```
| 檔案 | 職責 |
|---|---|
| `android/app/src/main/java/.../MainActivity.kt` | WebView 設定、注入、返回鍵、檔案選擇、renderer 被回收時重建 |
| `.../ConnectionService.kt` | 前景服務＋通知（「中斷連線並關閉」；網頁「登出並關閉 App」共用 `quit()`）。收掉之後（`stopped`）不再更新通知：收尾斷線觸發的那一則會晚到，貼上去就沒人收 |
| `.../LocalWebSocketProxy.kt` | loopback 中繼（session 生命週期） |
| `.../WsProtocol.kt` | RFC 6455 握手／frame 純邏輯（JVM test 守護） |
| `.../CredentialBridge.kt` | Credential Manager：get/create password、雲端同步 Google 登入（ID token）／登出 |
| `.../UpdateCheck.kt`／`AppUpdater.kt` | App 內更新：查 GitHub Release、下載驗證、PackageInstaller 安裝（見「App 內更新」） |
| `.../SelectionWebView.kt`／`SelectionMenu.kt` | 主 WebView（子類別）：系統選字列加上網頁給的項目（見「選字列」） |
| `.../NetworkWatch.kt` | 預設網路是否行動數據／計費（見「行動網路點了才開圖」）；換網路（見「換網路」） |
| `.../FileSave.kt` | bridge `saveFile` 的檔名清理（存檔流程本身在 `MainActivity`） |
| `.../PageSource.kt` | 頁面來源（正式版／dev server）與 dev 網址白名單（JVM `PageSourceTest`） |
| `.../AppSettings.kt`／`SettingsActivity.kt` | APK 自己的設定（SharedPreferences，不經 pref_sync）＋原生設定頁（含 ptt.cc 連結預設開啟狀態） |
| `.../DeepLink.kt` | 外部連結（ptt.cc 文章／本站）→ 網頁 deep link fragment（JVM `DeepLinkTest`）；流程與 manifest 坑見 `docs/deep-link.md`「Android APK」 |
| `src/js/android_bridge.js` | 網頁端偵測＋request/reply（訊息合約在檔頭） |
| `src/js/credential_store.js` | 密碼管理員單一入口：`PasswordCredential` 或 bridge |
| `src/js/boot_site.js` | connect 優先序：`?site` > android > prefs proxy > default |

## 不變量（改之前先想清楚）
1. **連線位址只在讀取端覆寫，絕不寫進 prefs**：prefs 經 `pref_sync` 同步到桌機，寫進去桌機會連 127.0.0.1。demo 就是用 seed localStorage 的做法。守護 `tests/unit/boot_site.test.js`。
2. **Android WebView 沒有 `PasswordCredential`**：密碼管理員必須走原生 Credential Manager＋bridge。demo 在 APK 內「自動登入失效」就是這個原因。守護 `tests/unit/credential_store.test.js`、`auto_login_credentials.test.js`（Android 那組）。
3. **密碼字串原樣傳遞**：2FA 密鑰打包在網頁 `credential_pack.js`；原生不解析。Chrome 與 APK 格式相同，但目前**不共用同一筆**（見「密碼共用」節的 Play 限制）。
4. **bridge 與 proxy 都鎖 origin**：`addDocumentStartJavaScript`／`addWebMessageListener` 的 allowedOriginRules 只放**當前頁面來源**（`PageSource.origin`：正式版 `PAGE_ORIGIN`，或 App 設定的 dev server）；proxy 握手當下讀同一個值，同一時間只認一個。換來源＝重建 WebView（注入規則只能建立時給）。dev 網址白名單在 `PageSource.parseDevServer`：只收 http＋`localhost`／`127.0.0.1`，debug APK 另收私有 IPv4。不用 `addJavascriptInterface`（不分 origin）。
5. **proxy 路徑帶每次啟動的隨機 token**：127.0.0.1 本機任何 App 都連得到，沒有 token 就能拿它當 Origin 改寫跳板。token 必須完整經過 `siteToWsUrl`（多段路徑）——守護在 `boot_site.test.js`。
6. **不注入 telnet 指令保活**（demo 的 `IAC DO TIMING-MARK` 已拿掉：PTT 的回應會流進網頁 telnet parser）。保活靠 OkHttp ping。實機若驗出 NAT 逾時再議。
7. **背景不暫停 WebView**：不呼叫 `onPause()`／`pauseTimers()`；`setRendererPriorityPolicy(IMPORTANT, false)`。
8. **軟鍵盤不縮 WebView**：insets 只讓系統列／瀏海，IME 高度以 `pttandroid:ime` 事件交給網頁（`mobile_layout.keyboardInset` 的 `hostInset`）。縮 WebView＝layout resize ⇒ 改列數、重送 NAWS（`docs/mobile.md`）。切出去時的焦點由殼先收起來，見該檔「切出去再回來」。
   系統列由原生 padding 讓掉且 insets `CONSUMED` ⇒ WebView 裡 `env(safe-area-inset-*)` 為 0，網頁的 safe-area 讓位（`App._readSafeInsets`，`index.html` viewport-fit=cover）不會重複。`guess`：未在 APK 實測 env 值。
9. **新視窗一律轉外部瀏覽器**：`setSupportMultipleWindows(true)`＋`onCreateWindow` 給不掛畫面的暫時 WebView，只取網址就丟（銷毀走 `root.post`：沒掛畫面的 View 自己的 `post` 不會跑；也要接 `onRenderProcessGone`，它跟主 WebView 共用 renderer，漏接整個 App 會被結束）。關掉多視窗時 `target=_blank` 會變本頁導航 ⇒ 網頁 `beforeunload` 先跳「離開這個網站？」。網頁端另在 APK 內停用 beforeunload 確認（`src/js/unload_guard.js`，守護 `tests/unit/unload_guard.test.js`）。
10. FGS 型別 `specialUse`（`dataSync` 在 Android 15 起每 24h 限 6h）。不上 Play，無 specialUse 審核問題。

## APK 內刻意關掉的網頁功能
- 設定「連線 → BBS proxy」：不生效，改顯示說明（`options_androidProxyNote`）。
- 連線失敗提示不做 Origin／proxy 診斷（`pttchrome.jsx` onClose：`isAndroidApp()` 時不給 `diagnose`）。
- Web Notification（WebView 沒有）：水球通知改走 bridge `notify` → `MessageNotifier.kt`（獨立頻道「水球」，使用者可在系統設定單獨關）。WebView 切到背景不一定有 blur ⇒ 網頁在 APK 每則都送（`App.onData` 閘門），**前景與否由原生判斷**（`Lifecycle.State.STARTED`），回到前景（`onStart`）把跳過的收掉。仍受網頁「水球通知」開關控制。守護：`android_bridge.test.js`、`background_notification.test.js`、`waterball_notify_gate.test.js`、JVM `MessageNotifierTest`。真機 `unknown`。

## 行動網路點了才開圖
- 原生 `NetworkWatch.kt`：`registerDefaultNetworkCallback`（需 `ACCESS_NETWORK_STATE`），判準 `isMeteredNetwork`＝`TRANSPORT_CELLULAR || !NET_CAPABILITY_NOT_METERED`（手機熱點／計費 Wi-Fi／VPN 疊行動數據都算；JVM `NetworkWatchTest`）。onLost 不改值。
- 網頁 `android_bridge.watchAndroidMeteredNetwork`：先綁 `pttandroid:network` 事件再問 `networkState`；事件比回覆新就以事件為準。舊 APK 沒宣告 `config.networkState` ⇒ 恆當非行動網路。
- 閘門 `src/js/image_load_gate.js`（pref `tapToLoadImagesOnMobileData`，預設開）。同一個閘門也吃所有平台都有的 pref `autoLoadArticleImages`（預設開）：關掉＝任何網路都成立，這時行動網路那一格反灰。成立時 `render/inline_preview_slot.js` 對 `ImagePreviewer.isPreviewableUrl` 為真的連結不掛載預覽（連 `requestPreview` 都不呼叫），放 `.previewTapLoad` 按鈕。點＝`unlockImage(href)`；長按＝contextmenu（不自己計時）＝`unlockAllImages`，其餘照一般延遲載入；ContextMenu 看到 `[data-own-contextmenu]` 回 `'own'` 讓開。解鎖以 href 存 module 級、掛載過的自動記下（重建／切網路不收回），換文章 `screen.js` 呼叫 `resetImageUnlocks`。閘門期間不套佔位高度與替身盒。圖片牆（`ArticleTools`、`ArticleInfoSheet`）自己載縮圖，也先問 `needsTapToLoad`；新增會自己載文章圖片的地方照做。
- 守護：unit `image_tap_load.test.js`、`android_network_state.test.js`、`context_menu_disposition.test.js`；offline e2e `image_tap_load.offline.spec.js`（假 APK 殼＋真右鍵；關掉自動載入的那條斷言零外部請求）。真機 `unknown`（真長按在 Android 發 contextmenu 為 Chromium 既有行為，見 `docs/mobile.md`）。

## 選字列
- 長按選字後系統跳出的那一條（複製、分享…）。`SelectionWebView` 覆寫 `startActionMode(callback, type)`，把 WebView 的 callback 包一層，
  加上快速搜尋的項目（網頁 `native_select.js`，設定頁啟用的內建＋自訂，照設定順序）。其他項目與行為照系統。
- 清單由網頁**事先**經 bridge `selectMenu` 推過來（開站、選取變動、設定變動，內容有變才推），選字列打開時直接用。打開之後才問會晚一步跳出來。
  按下去才問網頁 `pttSelectAction(id)` 要開哪個網址，只收 http(s)，用外部瀏覽器開；回 null＝網頁自己處理掉了（「這則推文」）。能力旗標 `config.selectMenu`。
- 寫法上的限制：
  - `onPrepareActionMode` 先 `menu.clear()` 再呼叫原本的：WebView 每次整份重加、不清舊的，重整一次就多一份。
  - 我們的項目 order 跟「複製」一樣、`SHOW_AS_ACTION_ALWAYS` 才會排在它後面；放不下的系統自己收進「⋮」。
  - 只加在有「複製」、沒有「剪下」的那種（一般文字）；輸入框裡不加，免得把「貼上」擠進「⋮」。
  - 有任何一個我們的項目時，關掉系統自己的「網頁搜尋」（`setDisabledActionModeMenuItems`）：有裝 Google App 的手機才有，跟我們的重複。
- 「分享」由 WebView 直接開分享面板、不經過網頁：`MainActivity.startActivity` 在送出前把文字每行後面的空白去掉（`SelectionMenu.cleanText`，
  規則同網頁「複製」的 `cleanSelectionText`）。
- 子類別 ⇒ UIAutomator 用 `android.webkit.WebView` 找不到它，e2e 改讀 View 樹（`fixtures.js#webviewOrigin`）。選字列在另一個視窗也讀不到，
  debug 版把項目與位置寫進 logcat（tag `PttSelect`）。
- 守護：JVM `SelectionMenuTest`、unit `native_select.test.js`、模擬器 e2e `native_select.android.spec.js`。真機 `unknown`：三星等品牌會自己重排選字列。

## 換網路
- 手機從 Wi-Fi 換到行動網路（或反過來）時，綁在舊網路上的連線會死掉，但網頁不一定馬上知道（一般連線靠 OkHttp ping 約 20～40 秒，SSH 沒有 ping）。
- 原生 `NetworkSwitch`（`NetworkWatch.kt`，JVM `NetworkWatchTest`）：預設網路換成另一個 `Network` 就發 `pttandroid:networkchange`。註冊當下的第一次回報不算；onLost 不清記錄 ⇒「斷網又連上」也算。舊 APK 不發 ⇒ 網頁沒有這個行為。
- 網頁 `App.onNetworkChange`：還連著 ⇒ 立刻送檢查封包、6 秒沒回應就收掉；35 秒後再查一次（系統會讓舊網路多活約 30 秒，第一次可能還通）。見 `docs/pttbbs-screen-protocol.md` 1.3。
- 自動重連 `src/js/network_reconnect.js`（pref `reconnectOnNetworkChange` 預設開，關掉＝一般斷線提示）：斷線與換網路相隔 60 秒內（哪個先都算）⇒ 不跳斷線提示、直接重連一次，之後由自動登入與 `reconnect_resume.js` 帶回原處。不自動的情況：自己登出、那條連線還沒登入過、被 PTT 擋登入或因搜尋太頻繁被踢、斷線提示有話要說（例：打到一半的推文存成草稿）、60 秒內已經自動過一次。App 在背景 ⇒ 等回到前景才連（不在口袋裡一直重新登入）。
- 守護：unit `network_reconnect.test.js`、`network_reconnect_wiring.test.js`、`android_network_state.test.js`。真機 `unknown`。

## 登出並關閉 App
- 網頁登出確認（手機「更多」→ 登出，`components/LogoutConfirm`）的「登出並關閉 App」：先走完 PTT 正常登出
  （`logout_session.js`，**不可以直接斷線**，見 `docs/mobile.md`「一鍵登出」），server 關線 → `App.onClose` 看到
  `onConnectionClosed().quitApp` → bridge `quitApp` → `ConnectionService.quit()`（與通知的「中斷連線並關閉」同一條：
  disconnectAll → `finishAndRemoveTask` → stopForeground → stopSelf）。登出失敗不關。按下時本來就沒連線 ⇒ 直接關。
- 網頁與 APK 分開發佈：原生在 `__PTT_ANDROID__` 宣告 `quitApp: true`，網頁 `androidCanQuit()` 看到才給這顆
  （舊版 APK 不認得 op，給了按下去沒反應）。
- 守護：`tests/unit/android_quit_app.test.js`（原生靜態掃描）、`logout_quit_app.test.js`、`android_bridge.test.js`。

## App 內更新
- 全在原生（網頁沒載出來也能更新）：`UpdateCheck.kt`（純邏輯，JVM `UpdateCheckTest`）＋`AppUpdater.kt`（網路、對話框、PackageInstaller、`UpdateReceiver`、`UpdateNotifier`）。
- 來源＝GitHub Releases API（免登入，每 IP 每小時 60 次）：取 tag `android-v<x.y.z>`、非草稿／prerelease、附件 `pttchrome.apk` 且下載網址在本 repo Release 路徑下的最大版號，跟 `BuildConfig.VERSION_NAME` 比。
- **自動檢查**：`MainActivity.onStart`（冷啟動與回前景都經過；App 靠前景服務可以活好幾天，所以不掛在 `onCreate`）→ 本機日期跟 `AppSettings.lastUpdateCheckDay` 不同才查。**查成功才記日期**，沒網路那次不算，下次回前景再查。有新版才跳對話框，「稍後」＝隔天再問。
- **手動檢查**：App 設定 →「關於」的「檢查更新」，同頁顯示 App 版本。
- 版本不是 `x.y.z`（debug 的 `-debug`、CI 非發版 build 的 `-dev`）⇒ 不檢查：簽章跟 Release 不同，裝不上去。
- 下載到 `cacheDir/update/`，**先比對 Release 的大小與 SHA-256**（API 的 `assets[].digest`）才送進 PackageInstaller session；系統另外驗簽章。不用 FileProvider／`ACTION_VIEW`。
- 安裝：`setRequireUserAction(USER_ACTION_NOT_REQUIRED)`（API 31+，搭配 `UPDATE_PACKAGES_WITHOUT_USER_ACTION`）；系統仍要求確認時（含第一次要允許「安裝不明應用程式」）`UpdateReceiver` 把系統確認畫面開起來。
- 更新會結束 process（PTT 斷線，對話框先講）。背景不能自己開畫面 ⇒ `MY_PACKAGE_REPLACED` 跳通知「已更新，點一下重新開啟」，回到 App 時收掉。
- 跨檔契約（tag 前綴、附件檔名、release note 的「## 安裝／更新」標題）守護 `tests/unit/android_app_update.test.js`。
- 真機 `unknown`：本機只驗到編譯、lint、JVM test；免確認安裝在各廠牌 ROM 是否生效未測。

## SSH 協議
- 本機 proxy 多一條 `/ssh/<token>`（WebSocket ⇄ TCP ptt.cc:22，目的地寫死），協議在原生「App 設定 → 連線」，
  原生依設定注入對應站台；失敗提示的「改用另一個協議」走 bridge `setProtocol`（能力旗標 `config.setProtocol`）。
  細節見 `docs/ssh.md`「APK」。

## 檔案下載（錄製檔／設定備份匯出）
- WebView 不處理 `a[download]`／`blob:` 下載：點了靜默無反應（原生端也讀不到 `blob:` 網址，裝 `DownloadListener` 沒用）。
- `util.js#downloadAsFile` 在 APK 走 bridge `saveFile`（`{ filename, mime, text }`）→ `MainActivity.saveFile` 開 SAF `ACTION_CREATE_DOCUMENT` 讓使用者選位置 → IO thread 寫 UTF-8 → Toast。免儲存權限。檔名經 `FileSave.kt#safeFileName`（JVM `FileSaveTest`）。
- 同時只一個（第二個回 `busy`）。舊版 APK 回 `unknown op`＝仍下載不了，需更新 APK。
- 守護：`tests/unit/download_as_file.test.js`。真機 `unknown`。

## 雲端同步 Google 登入
- Google 禁止 WebView 內 OAuth（`disallowed_useragent`）⇒ `signInWithPopup` 在 APK 必失敗。改走：網頁 `google_sign_in.js#authenticateGoogle`（`pref_sync.signIn` 預設）→ bridge `googleSignIn` → 原生 `GetSignInWithGoogleOption` 取 ID token → 網頁 `signInWithCredential`。Firestore／App Check 照舊在網頁端跑。登出另送 `googleSignOut`（`clearCredentialState`）。
- `serverClientId` ＝ Firebase Google provider 的 **Web** client（`firebase_config.js#GOOGLE_WEB_CLIENT_ID`，由網頁傳入，原生只驗形狀 `isGoogleWebClientId`）。查法：identitytoolkit admin `GET projects/<p>/defaultSupportedIdpConfigs/google.com` 的 `clientId`。
- **前置（Google Cloud 端）**：同專案要有 Android OAuth client（package `io.github.abccbaandy.pttchrome`＋簽章 SHA-1），否則 Credential Manager 回 developer error（bridge `error:'failed'`，logcat `PttCredentialBridge`）。做法：Firebase 新增 Android app 並加 SHA-1（會自動建 Android OAuth client）。release 與 debug keystore 的 SHA-1 都要加（debug APK 才能本機測）；SHA-1 用 `keytool -list -v -keystore <jks>` 取。
  已完成（2026-10，REST：firebase `v1beta1 .../androidApps` 建 app → `.../sha` 加 SHA-1）：android app `1:220067863446:android:1080054d9949d387581bb7`，release＋本機 debug 兩把 SHA-1，`.../config` 的 google-services.json 驗到兩個 `client_type:1`。換開發機（debug keystore 不同）要再加一把；換 release key 也要重加。
- googleid 以 Kotlin 2.4 編譯，AGP 9 內建 KGP 2.2 讀不了 ⇒ 根 `build.gradle.kts` 以 `kotlin-android` plugin `apply false` 把 KGP 抬到 `libs.versions.toml#kotlin`。
- 守護：`tests/unit/google_sign_in.test.js`（選路）、`tests/integration/pref_sync.test.js`「Android APK sign-in」（emulator 真 `signInWithCredential`）、JVM `CredentialBridgeTest`。

## 密碼共用（Digital Asset Links）
- **現況：不共用（缺陷，程式修不了）**。APK 存的密碼在 GPM 顯示為 `pttchrome.abccbaandy.github.io`（套件名反轉＝被當獨立 App），網頁版（Chrome）看不到，APK 也讀不到網頁存的。
  - 設定面 CONFIRMED 正確：release APK 簽章 SHA-256（`apksigner verify --print-certs`）＝ assetlinks 指紋，manifest include 正確，DAL API 驗證通過。
  - 根因：Google 文件寫明 GPM 的 app↔網站關聯只採用**發佈到 Google Play 公開管道**的 App（developers.google.com `identity/smartlock-passwords/android/associate-apps-and-sites`、`identity/credential-sharing/set-up`）。本 APK 走 GitHub Release 側載 ⇒ 永遠不會被關聯。
  - 要修只能上 Play（未做）：注意 Play App Signing 會換簽章 ⇒ assetlinks 要加 Play 的 SHA-256；specialUse FGS 需審核說明。
  - App 設定頁「關於」有對使用者說明（`settings_password_note`）。
- APK manifest `asset_statements` → include `https://abccbaandy.github.io/.well-known/assetlinks.json`。
- assetlinks 必須在**網域根**：repo `abccbaandy.github.io`（user site），不能放在 `/PttChrome/` 底下。需 `.nojekyll`，否則 Jekyll 不輸出 `.well-known`。
- 內容（`<SHA256>` ＝ release 簽章憑證指紋，`keytool -list -v -keystore release.jks` 取得）：
```json
[
  {
    "relation": ["delegate_permission/common.get_login_creds", "delegate_permission/common.handle_all_urls"],
    "target": { "namespace": "web", "site": "https://abccbaandy.github.io" }
  },
  {
    "relation": ["delegate_permission/common.get_login_creds", "delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "io.github.abccbaandy.pttchrome",
      "sha256_cert_fingerprints": ["<SHA256>"]
    }
  }
]
```
- 線上檔另有第三筆：`io.github.abccbaandy.pttchrome.debug`＋本機 debug keystore 的 SHA-256（為上 Play 預備；現在同樣不生效）。
- 已上線（repo `abccbaandy/abccbaandy.github.io`），Google Digital Asset Links API 驗證通過：
  `https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://abccbaandy.github.io&relation=delegate_permission/common.get_login_creds`。
- applicationId `io.github.abccbaandy.pttchrome` 與簽章一旦發佈就不可改（assetlinks 綁它、使用者覆蓋安裝也要同簽章）。

## 建置
- 本機：需 JDK 17+（**完整 JDK**，只有 JRE 會 `No Java compiler found` 或 `Toolchain installation '<jre>' does not provide the required capabilities: [JAVA_COMPILER]`）＋ Android SDK（platform 37、build-tools 37）。
  - 判準：`"$JAVA_HOME/bin/javac" -version` 要成功。系統層 `JAVA_HOME` 指向 JRE 時，在**使用者層**設 `JAVA_HOME` 指向完整 JDK 覆蓋它；改完要重開 Claude 才生效，當下 session 先在指令前加 `JAVA_HOME=<jdk> ./gradlew ...`。
  - `local.properties` 的 `sdk.dir` 要跟 env `ANDROID_HOME` 一致（指到不存在的目錄＝`sdk.dir property ... Directory does not exist`）。
- 推到實機（無線 adb）：`adb mdns services` 找 `_adb-tls-connect` 的 `IP:port` → `adb connect <IP:port>`（已配對過就不需配對碼；沒配對過要手機「無線偵錯 → 以配對碼配對」後 `adb pair`）→ `adb -s <IP:port> install -r app/build/outputs/apk/debug/app-debug.apk`。
  - 網頁端改動要在 App 內測：`yarn start --host`＋`adb -s <IP:port> reverse tcp:8080 tcp:8080`，debug App 開 dev server 模式。免手動點設定：`am force-stop` 後用 `run-as io.github.abccbaandy.pttchrome.debug` 寫 `shared_prefs/app_settings.xml`（`dev_server_enabled`=true、`dev_server_url`=`http://localhost:8080/`，鍵名見 `AppSettings.kt`）。只有 debug APK 能 `run-as`。
  `android/local.properties` 寫 `sdk.dir=`（gitignored）。新版 cmdline-tools 的 `sdkmanager` 已改為 `android sdk install platforms/android-37.0 build-tools/37.0.0`。
- `cd android && ./gradlew test assembleDebug` → `app/build/outputs/apk/debug/app-debug.apk`。
- JVM test：`WsProtocolTest`（握手／frame）、`LocalWebSocketProxyTest`（MockWebServer 當假 PTT：Origin 改寫、雙向轉送、token／Origin 拒絕、跟隨當前頁面 origin）、`PageSourceTest`（dev 網址白名單）。
- CI：`.github/workflows/android.yml`（`android/**` 變動才跑；不可設為 required check）。沒有簽章 secrets 時上傳 debug APK。CodeQL 的 java-kotlin 分析在 `codeql.yml`（會編譯 `:app:compileDebugKotlin`）。
- Windows 上新增 `gradlew` 要 `git update-index --chmod=+x android/gradlew`，否則 CI `Permission denied`。

## debug 版並存與 dev server 模式
- debug buildType `applicationIdSuffix=".debug"`（名稱「PttChrome Debug」、綠底＋黃色 DEBUG 標籤的 icon，`src/debug/res` 覆寫；icon 由正式 icon 換色加標籤產生，改正式 icon 時要一起重做）⇒ 本機 debug APK 與正式版並存，不會覆蓋。`namespace` 不變（`R`／`BuildConfig` 套件同）。
- `.debug` 套件已另外註冊：Firebase Android app `1:220067863446:android:aa45bbf803efe7ce581bb7`＋本機 debug SHA-1（雲端同步 Google 登入可用）、assetlinks 第三筆。換開發機（debug keystore 不同）兩處都要再加：`firebase apps:android:sha:create <appId> <SHA-1> --project pttchrome-prefs-7k3m`。
- App 設定（原生 `SettingsActivity`）→「載入電腦上的 dev server」：WebView 改載入 `yarn start`，改網頁不必推版。入口：網頁設定「連線」分頁的「App 設定」鈕（bridge `openAppSettings`）、長按 App 圖示的動態捷徑（不用靜態 `shortcuts.xml`：要寫死 targetPackage，跟 `.debug` 衝突）、載入失敗頁連結（`pttchrome-app://settings`／`use-production`）。
- 用法：電腦 `yarn start --host`（Windows vite 預設只綁 `[::1]`，adb reverse 連的是 127.0.0.1，同 `docs/android-e2e.md` 踩坑表）＋ `adb reverse tcp:8080 tcp:8080`，網址填 `http://localhost:8080/`。debug APK 也可直接填 `http://<電腦區網 IP>:8080/`。
- 正式版也有此模式，但只收 localhost：區網 IP 需要整個 App 放行明文（network_security_config 無法只放行 IP 範圍），只在 debug（`src/debug/res/xml/network_security_config.xml` base-config 放行）。main 的 config 放行 `127.0.0.1`＋`localhost`。
- 開著 dev 模式：通知標題顯示「開發模式：<origin>」、每次建 WebView 跳 Toast（正式版使用者不會忘了關）。dev 頁連 PTT 照樣走原生 proxy（`boot_site` 的 android 優先），密碼 bridge 同樣開放給 dev origin。

## 發佈
- 已完成：keystore（`~/.android-keys/pttchrome/`，不入 repo，**遺失＝之後無法更新 App**，須另行備份）、4 個 secrets、assetlinks。本機 release 簽章：把同目錄的 `keystore.properties` 複製到 `android/`（gitignored）。
1. 使用者本機產 keystore（**不入 repo**）：`keytool -genkeypair -v -keystore release.jks -alias pttchrome -keyalg RSA -keysize 4096 -validity 36500`
2. GitHub secrets：`ANDROID_KEYSTORE_B64`（`base64 -w0 release.jks`）、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`。
3. **自動發版**（`android.yml`＋`scripts/android-release.mjs`，守護 `tests/unit/android_release.test.js`）：push dev 且上個 `android-v*` tag 之後有碰 `android/`（不含 `android/app/src/test`）的非 merge commit ⇒ 建 tag＋Release 附 `pttchrome.apk`；沒有就只產 artifact。手動 `workflow_dispatch`（dev）一律發。PR 不發。不要再手推 tag。
   - 版號：有列出 feat ⇒ minor+1，否則 patch+1。versionCode ＝ `github.run_number`。
   - release note＝給一般使用者看：feat→「新功能」、fix／perf→「修正與改進」，其餘 type 不列，條目＝標題去掉 `type(scope):`；尾段固定安裝／更新步驟（腳本 `INSTALL_SECTION`）。
   - **改 `android/` 的 commit 標題要寫成使用者看得懂的一句**；標題太技術就在內文加 `Release-Note: <一句話>` 取代，純開發用（debug APK、dev server 模式）加 `Release-Note: -` 不列。發出去的 note 要改就直接到 GitHub Release 頁編輯。
4. 首次發佈後用該 keystore 的 SHA-256 產 assetlinks.json（上一節）。

## 狀態
| 項目 | 狀態 |
|---|---|
| JVM test（WsProtocol／proxy） | CONFIRMED |
| 真機：背景長時間不斷線 | `unknown`（demo 只在模擬器驗 30 秒） |
| 真機：https 頁連 `ws://127.0.0.1`（`MIXED_CONTENT_ALWAYS_ALLOW`） | `guess`（demo 同設定可連） |
| 真機：GPM 存密碼 | CONFIRMED（使用者實機：存成 `pttchrome.abccbaandy.github.io`） |
| GPM 與 Chrome 共用密碼 | 不共用（CONFIRMED 設定正確；需上 Play 公開管道，未做，見「密碼共用」） |
| 真機：dev server 模式／debug 並存 | `unknown`（JVM／build 綠，待實機） |
| 冷啟動黑畫面數秒 | 成因 CONFIRMED（實機 2026-10）：HTTP 快取未命中（清快取／Pages 新部署換 hash）時重抓主 JS 等 ~450KB，手機到 GitHub Pages 線路不穩（同檔 `curl` 0.6–5.2s；WebView 實測主 JS 9s）。有快取時快。連 PTT 非瓶頸（上游 open＋首筆資料 ~130ms）。網頁在主 JS＋轉碼表載完才 connect。診斷：`adb logcat -s PttChromeApp` 看 `boot:`（`BootTrace.kt`：pageStarted／CommitVisible／Finished、proxyAccept、upstreamOpen／FirstData，pageFinished 後 10s 印 Resource Timing）。對策：開站載入提示（`index.html#bootLoading`＋`src/js/boot_loading.js`，分段進度，零額外請求）。開站快取（`docs/open-cache.md`）的 SW 只快取帶 hash 的檔，網頁本身一律先問網路 ⇒ 更新一定拿得到（使用者的要求：HTTP 快取晚一點可以，保證先跑舊版不行；所以**不做** stale-while-revalidate 的 app shell）。斷線時才退回存的那份網頁。`BootTrace` 只在冷啟動／每次 ws session 各印數行，耗電可忽略（`docs/handoff/android-battery-drain.md`：主成本是前景出幀） |
| 回前景黑畫面數秒 | 成因 CONFIRMED 非回收（使用者實測：恢復後停在原畫面）＝renderer 活著但出幀慢。對策 `offscreenPreRaster`＋PixelCopy 快照遮罩（`MainActivity` onPause 拍／onStart 蓋／visual state callback 後掀，上限 5s），效果 `unknown` 待實機；`adb logcat -s PttChromeApp` 看 `away=`／`firstFrame=`。真回收會跳 Toast |
| 真機：雲端同步 Google 登入 | CONFIRMED（2026-10 實機：原生帳戶選單登入、雲端設定還原） |
| 真機：App Check（reCAPTCHA Enterprise）在 WebView 拿得到 token | CONFIRMED（同上：Firestore 讀寫成功） |
| renderer 被系統回收 | 重建 WebView 重新連線，登入後回到原處：`onStop` 發 `pttandroid:stop` ⇒ `reconnect_resume.saveSnapshot` 把「斷線的話要回哪」存進 localStorage（`SNAPSHOT_KEY`）；重建時 config 帶 `restored: true`（`onRenderProcessGone`，以及 process 被砍、系統還原時的 `savedInstanceState`）⇒ 開機接回、登入回主功能表後照斷線重連那條出發。不是重建的開機一律丟掉存檔；12 小時以上不接；pref `reconnectResume` 關掉不存不接。守護 `reconnect_resume_renderer.test.js`。真機 `unknown`。未來可做「上游保留＋重接後 Ctrl+L」 |
