# Android 模擬器 e2e（真 Android Chrome）

守**我們對 Android 的假設**（桌機 offline e2e 只能用替身測的那層）。涵蓋：
- `select_mode`：選取模式的長按／拖把手（`docs/mobile.md`「長按選單與選取模式」）；
- `mobile_input`：真 tap 工具列不彈鍵盤、⌨ 叫出軟鍵盤後工具列／終端機底列在鍵盤上方、鍵盤開著按返回只收鍵盤、
  系統返回鍵 → sentinel 接住並交給送鍵出口、補回 sentinel（連按三次、每次隔開超過 `DOUBLE_BACK_MS`
  以免觸發「送不出 ← 時連按兩次離站」的逃生門，不離站）。
- `list_card_blacklist`：真長按文章列表卡片的序號・日期／作者／標題三段，都要同時給作者與標題黑名單
  （整張卡片＝同一組，`docs/mobile.md`）。列表 cassette 是 24 列 ⇒ 測試內 `wm size 1080x1400` 縮螢幕高，
  讓手機版面 rows 夾到下限 24（觸控座標仍 1:1，不像 setDeviceMetricsOverride 會偏），`finally` 裡 `wm size reset`。
- `mobile_chrome`：真 tap 開「更多」sheet，OS 返回鍵（焦點在 Drawer 的 focus trap 裡）只收 sheet、不送 ←、
  不出逃生提示、sentinel 補回；好讀文章換行版面（同樣 `wm size 1080x1400` 湊 24 列）在真 viewport 下不橫向溢出、
  長列折行、終端機與第一列在 App Bar 之下、App Bar 標題＝文章標題、80 欄狀態列與檔頭分隔線收起（`docs/mobile.md` Phase 3／6／8／9）。
- `native_select`：App 長按內文與推文直接選字（按住直接拖、拖把手、系統複製與分享的文字）、選字列上的快速搜尋（多個、「⋮」、按了開外部瀏覽器）
  與「這則推文」、列表卡片的「選取文字」、「更多」有沒有選取模式、連結與開關關掉時照舊、不誤觸下拉重整、不送鍵。App 語系用 `test.use({ apkLocale: 'zh-TW' })` 設成中文（系統語系不動）。
- 試過但沒收：「下拉不觸發 Chrome 重新整理」——拿掉 overscroll-behavior 的對照組在模擬器上也拉不出重整
  （body `overflow:hidden`），否定斷言證明不了什麼。
- `apk`：debug APK（WebView 殼）——沒有 sentinel 時返回鍵問網頁 `pttHostBack`（擋下先提示、800ms 內連兩下才丟背景，不斷線）、疊了 sentinel 交給網頁 guard；文章網址交給
  外部瀏覽器、BBS 畫面留著；軟鍵盤疊在 WebView 上不縮、原生 `pttandroid:ime` 回報高度、工具列浮在鍵盤上、
  返回只收鍵盤；鍵盤沒開著時按 Home 再從桌面回來鍵盤不會自己跳出來（問 `dumpsys input_method`，不信網頁自己的狀態；連做八次，先斷開 Playwright——接著時網頁永遠「看得見」，收不到 `visibilitychange`）。APK 以 dev server 模式載 host 的 dev server（fixture 用 `run-as` 寫 `shared_prefs`），
  PTT 連線一樣離線重放（stub 也攔 APK 本機 proxy 的 `/bbs/<token>`）。執行器每輪開機前先
  `gradlew assembleDebug`（增量，沒改動幾秒；編不過＝exit 2）⇒ 不會拿 build 目錄裡的舊 APK 測新 code。
  `ANDROID_E2E_APK` 已設（CI）或 `--no-build` 時不建；沒有 APK 就略過，CI 缺 APK＝exit 2。
- 未涵蓋：密碼管理員／Google 登入 bridge（模擬器上沒有 Google 帳號與已存密碼）、檔案選擇器。

## 檔案

| 路徑 | 職責 |
|---|---|
| `tests/e2e/android/android_env.js` | 純函式：選模擬器、CSS px→device px、adb 輸出解析、SDK 工具定位 |
| `tests/e2e/android/bundle_server.js` | 開站伺服器：`PTTCHROME_E2E_BUNDLE=1` 打包版（保留 developer mode 探針，輸出 `dist-e2e/`，絕不部署）＋ vite preview，整輪 build 一次（約 2～3s）。dev server 的未打包模組在模擬器上每次開站要 9～12s，打包版省掉大半。逃生門 `ANDROID_E2E_DEV_SERVER=1` 改連 dev server |
| `tests/e2e/android/fixtures.js` | worker：選機→OS 斷網→清 Chrome→IPv4 轉送＋adb reverse、裝 debug APK；test：`launchBrowser` 覆寫 `page`、`apk`（清 App→dev server 模式→連 WebView）；失敗存整個螢幕 |
| `tests/e2e/android/screen.js` | spec 共用：強制手機版面開畫面（`openScreen`／列表卡片 `openListCards`）、OS 層真 tap（含落點自檢）／keyevent、收送出的 bytes、軟鍵盤蓋住的高度 |
| `tests/e2e/android/*.android.spec.js` | spec（project `android`，`playwright.config.js`） |
| `scripts/android-shards.mjs` | `--shard=N/M` 照時間分片（每條估幾秒的表） |
| `scripts/run-android-e2e.mjs` | `yarn test:e2e:android`：找／建 AVD、開機、跑、分類 exit 0/1/2、自己開的自己關 |
| `scripts/android-avd.mjs` | 模擬器的建立／開機／關機；`prepare`＝CI 的快照（還原不了就現建） |
| `scripts/android-e2e-needed.mjs` | `--if-changed[=base]` 的檔案名單（預設 base `origin/dev`） |
| `.github/workflows/test.yml` job `test-e2e-android-shard`（五片）＋收斂 job `test-e2e-android` | CI：每次都跑，還原快照＋`--headless --shard=N/5` |
| 守護 | `tests/unit/android_e2e.test.js`、`tests/unit/e2e_offline_no_network.test.js`「android e2e：OS 層斷網」 |

## 跑法

- `yarn test:e2e:android`：手動或有改動才跑。`--if-changed` 沒命中名單⇒印「略過」exit 0。
  `--keep-emulator` 留著模擬器（下一輪省開機）；`--headless` 沒有視窗、有快照就從快照開（CI）；`--no-boot` 只用已在跑的；`--no-build` 跳過建 APK。其餘參數透傳 playwright。
- exit：0 綠／1 真失敗／2 環境（沒 adb、沒 AVD、開機逾時、失敗全帶 `[android-env]`）。**2 不可當綠**；
  環境錯混到任何一條真斷言紅 ⇒ 1。
- 已有在跑的模擬器就用它；沒有就用 AVD `pttchrome_e2e`（`pixel_6`＋`system-images;android-34;google_apis;x86_64`），沒 AVD 就建。

## 本機環境（一次性）

- Android SDK：`platform-tools`、`emulator`、`cmdline-tools;latest`、上面那個系統映像（約 3–5 GB）。
  `sdkmanager --package_file=<檔>` 避開 Windows `.bat` 把 `;` 當分隔。
- Windows：需要 WHPX（`Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform`，系統管理員）＋
  `bcdedit /set hypervisorlaunchtype auto`＋重開機。驗證：`emulator -accel-check` 印 `WHPX ... is installed and usable`。
  只開 feature 不設 launchtype ⇒ `HypervisorPresent=False`、accel-check 報 AEHD 未安裝。
- driver：`playwright install android`（執行器每次都跑，已裝則 no-op）。

## CONFIRMED 事實（Android 14 模擬器、Chrome 113，2026-10）

- 拖完選取把手放手，Chrome 補發 contextmenu：`pointerType:'mouse'`、`pointerId:1`、`firesTouchEvents:false`、
  與 `docs/mobile.md` 一致；我們放行後 `android:id/floating_toolbar_menu_item_text`「Copy」出現。
  長按本身：`pointerType:'touch'`、`pointerId:2`、`firesTouchEvents:true`。
- 把修法改回「觸控＋選取模式才放行」⇒ 主 spec 紅在補發那次 `defaultPrevented`（反向驗證過）。
- `launchBrowser` 會自己略過 Chrome FRE；`addInitScript`、`context.route`、`baseURL`、`args` 都可用。
- 映像內建 Chrome **113**（固定版本，無 Play Store 不會升級）。app 照常 boot。
- 慣性甩動中 JS 寫入捲動容器的 scrollTop 會被 compositor 蓋回去（寫法全試過，見
  `docs/easy-reading-list.md`「純位移不寫 scrollTop」）。量法：`adb shell input swipe … 60` 連甩，
  頁面掛 scroll listener＋包 `setListScrollTop` 記寫入前後值。
- `Emulation.setDeviceMetricsOverride` 在 Android Chrome 可用來湊手機版面列數（列數＝視窗高 / 16，
  要對上 cassette 的 rows）；寬度給 `screen.width` 觸控 x 才 1:1，**y 仍會偏**（壓到 24 列時實測偏 ~5%），
  而且壓過之後系統返回鍵**不再產生 popstate**（實測）⇒ 返回鍵測試不壓高度，在原生 49 列（pageState 0）
  上斷言 guard 有接住並交給 `sendNavKeyAsUser`；送不送得出 ← 由 offline `swipe_back` 守。
- 系統返回鍵（`input keyevent KEYCODE_BACK`）在 Chrome 113 會變成 popstate、sentinel 接得住；第一層 sentinel
  在觸控 `pointerdown` 疊（規範上觸控要到 pointerup 才算 activation）**沒有**被 History Manipulation
  Intervention 跳過（實測：返回照樣收到 popstate、仍在站內）。
- 鍵盤開著時按返回：IME 吃掉、只收鍵盤，頁面收不到 popstate。

### 為什麼是 API 34（Chrome 113）而不是更新的映像

API 35 google_apis（Chrome 124，GPU 不當）試過、**棄用**：
- 模擬器內 adbd 反覆 `timeout expired while flushing socket` 後整條 transport 斷（`host-N: offline`），
  Playwright driver 跟著斷 ⇒ `browserContext.close: Target ... closed`、下一輪找不到模擬器。API 34 連跑十幾輪沒發生。
- 全新 AVD 第一次開機完成後約 1 分鐘會自己 `reboot,factory_reset` 一次（`persist.sys.boot.reason.history`）。
換映像前先在本機用 `--no-boot` 連跑 ≥5 輪確認以上兩點。

## 踩坑（症狀→原因→處置，已在 code 裡處理）

| 症狀 | 原因 | 處置 |
|---|---|---|
| `ERR_EMPTY_RESPONSE` | adb reverse 連 host 的 127.0.0.1；Windows vite 只綁 `[::1]` | fixture 內 TCP 轉送 127.0.0.1:<隨機>→localhost:8080 |
| app 沒進手機版面 | 模擬器觸控螢幕 source 帶 STYLUS ⇒ `pointer: fine`；CDP `setEmulatedMedia` 蓋不掉 | 產品的逃生門 pref `mobileLayout:'on'`（觸控本身仍真） |
| 觸控落點偏 55px | 斷網後 SystemUI 在狀態列下插「No internet connection」，幾秒後才出現 | 每次注入前重讀 WebView bounds（連兩次相同才用）；pointerdown 落點自檢，偏差>4px ⇒ `[android-env]` |
| UIAutomator 什麼都找不到（NPE） | `pm clear` 後 Chrome 跳 Android 13+ 通知權限推廣對話框，蓋住全畫面 | `pm grant ... POST_NOTIFICATIONS` |
| 分頁一路累積 | `launchBrowser` 每次開新分頁、`context.close()` 不關 | worker 開頭 `pm clear` |
| `device.info` 拋 `NullPointerException` | driver 對「找不到節點」的回應方式 | 視同找不到 |
| `device.wait` 逾時但截圖裡目標就在畫面上 | wait 等的是 UI 變化；目標在 wait 前就出現、之後不再變 ⇒ 永遠等不到 | 一律 `expect.poll(device.info)`（守護禁用 `device.wait`） |
| 偶發「Chrome keeps stopping」蓋住畫面 | 映像的 Chrome 113 GPU 程序在模擬器軟體 GPU 上初始化即 SIGSEGV（`pc 0`），每次啟動 ~6 次後退回軟體繪圖；`--disable-features=EnableDrDc`／`--use-angle=swiftshader`／`-gpu swangle_indirect`、`guest` 皆無效 | `settings put global hide_error_dialogs 1`；當機只限 `privileged_process*`（GPU），頁面與觸控照常，失敗時附 `logcat-crash` |
| CI 測試途中「Pixel Launcher isn't responding」，返回鍵後前景一直是 App（`not.toBe(apk.pkg)` 逾時） | 冷開機後背景忙碌期，桌面卡住接不回前景；對話框只是症狀。該次 fixture 已設 `hide_error_dialogs` 卻仍顯示，原因 `unknown` | `fixtures.js#waitSystemSettled`：開跑前叫桌面到前景＋等 CPU 閒置 ≥50% 連兩次（上限 60s，逾時照跑，log 印 `[android] 開跑前等系統穩定`；本機冷開機實測等 17s）。失敗附 `cpuinfo`、`anr`（ActivityManager 的 ANR 段落）。再發生先看這兩個附件與 job 的 `Runner resources report` |
| 「Pixel Launcher isn't responding」蓋住畫面（CI 冷開機） | launcher 在 fixture 設 `hide_error_dialogs` **之前**就 ANR；該設定即時生效（ATMS `SettingObserver`）但只擋之後的對話框，已顯示的不收 | 設定後再 `am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS`（`BaseErrorDialog` 收到即關；shell 有 `BROADCAST_CLOSE_SYSTEM_DIALOGS`）。AOSP android14-release 原始碼 CONFIRMED |
| 測試卡在 setting up "context" 直到 timeout | Chrome 起不來時 `launchBrowser` 不會自己逾時 ⇒ 被算成真失敗 | 自帶 60s 逾時，丟 `[android-env]` |
| APK 外部連結後 `am start` 叫不回 App（`delivered to currently running top-most instance`，前景仍是 Chrome） | Chrome 的跳板 `IntentDispatcher` 先疊在 **App 的 task** 裡（前景套件已是 Chrome），~0.2s 後才在自己的 task 開分頁；太早叫回 App 會被蓋掉。pm clear 過的 Chrome 還會再非同步開 `FirstRunActivity` | 等「Chrome 且 task ≠ App 的 task」（`parseResumedActivity`）；apk fixture 寫 `/data/local/tmp/chrome-command-line`（`--disable-fre`，同 launchBrowser）、收尾刪掉。失敗訊息附 task 堆疊與 `wm_*` 事件 |
| 跑到一半 `androidDevice.launchBrowser: Device is closed`，之後整批「找不到唯一的模擬器（adb 看到：無）」、收尾 `emu kill` 連不上 5554 | 模擬器程序本身整台消失（flaky-hunt ×5 跑到第 17 條；emulator log 一行都沒留），原因 `unknown` | `classifyReport` 把 `Device is closed` 也算環境 ⇒ exit 2，不叫人往被測 code 查；flaky-hunt 的 android job 補上資源取樣。dev CI 也發生過（issue #287，停在 `mobile_input` 第 7 條）：那次 memAvail 最低仍有 9 GB（10 秒取樣）、消失前後 iowait 跳到 40% 以上。再發生先看 `Emulator post-mortem` step 的「結論」（`scripts/ci-emulator-postmortem.mjs`：dmesg 有沒有 OOM killer／segfault、模擬器的 `emu-crash-*` 有沒有 crash 檔，兩者都放進 artifact 的 `ci-diagnostics/`）。post-mortem 第一次抓到時（flaky-hunt 手動 ×5，第 4 輪第 51 條）：dmesg **沒有**砍程序的紀錄、`emu-crash-*.db` 裡只有 `settings.dat`（沒有 crash dump）⇒ 不是 kernel OOM／segfault，模擬器自己安靜退出。消失點都在 `mobile_chrome` 最後一條（`wm size` 縮螢幕、finally `wm size reset`）之後、下一條 `launchBrowser` 之前；但只跑那兩條 ×12（24 條、12 次 `wm size`）全綠，單靠 `wm size` 重現不出來。這種死法 Playwright 拋的是 `launchBrowser: FAIL`（不是 Device is closed）：fixture 失敗當下問一次 `adb devices`，裝置不在了就改拋環境錯誤（`android_env.vanishedDeviceError`）。對照實驗（flaky-hunt android ×5，用 `grep` 排除）：只排除 `mobile_chrome` 換行版面那條 ⇒ 第 1 輪就在 `mobile_input:45` 開 Chrome 時消失，前一條是同樣做 `wm size` 的 `list_card_blacklist`；兩條 `wm size` 測試都排除 ⇒ 35 條全綠。消失現場三次都在「上一條 `wm size`／`wm size reset`」之後的 `launchBrowser`。縮螢幕的收尾一律走 `fixtures.restoreScreenSize`（reset 後等 `wm size` 沒有 Override、`dumpsys window` 沒在凍結，再等 CPU 閒；android-34 映像有的 run 整個沒有 `mDisplayFrozen` 欄位、只有 `mLastDisplayFreezeDuration`，只認 `mDisplayFrozen=false` 會每次空等滿 15s，所以只有 `mDisplayFrozen=true` 才算還在換），靜態守護在 `tests/unit/android_e2e.test.js`。post-mortem 的 `settings.dat` 是 crashpad 一啟動就寫的設定檔，不算 crash 報告 |
| 實機也在 adb 上 | 開發機常連著無線 adb 的手機 | `pickEmulatorSerial` 只收 `emulator-N`；多台要 `ANDROID_SERIAL` |

- 螢幕用原生 Pixel 6（1080x2400，412 CSS px、DPR 2.625）。spec 用一般終端機畫面（不開好讀），所以
  不需要「一屏 24 列」；曾用 `-skin 1080x1366` 湊 24 列，比例失真，已棄用。
- 預設 `screenshot` 只拍網頁；系統／Chrome UI 看 `device-screen.png`（失敗時自動存）。

## CI（`test.yml` job `test-e2e-android-shard`）

拆五片、各開一台模擬器（12-26 從四片加的：測試本體每片 125s → 約 105s）。這個 job 是整輪 CI 的牆鐘，每片平均約 3 分 20 秒：前置 ~10s、還原快照與系統映像 40～70s（看那台 runner 的
網路與磁碟）、開機 5～8s、裝 driver 與等系統穩定 ~10s，其餘是測試本身。
- **從「開完機、已經閒下來」的快照開跑**（`scripts/android-avd.mjs`）：冷開機（~33s）與等系統閒（~23s）每片都要付、跟測什麼無關
  ⇒ 開一次、等閒、`emu avd snapshot save`，連同模擬器本體、AVD、adb 金鑰打包進 cache（約 2 GB）。每片平均 241s（改前 48 片）→ 204s（命中時 12 片）。
  - 模擬器本體要一起放：sdkmanager 每次抓最新版，版本一變快照就載不起來。adb 金鑰也是：快照裡的手機只認當時那把。
  - 還原前放寬 `vm.dirty_ratio`：兩份快取解開好幾 GB，預設寫滿記憶體兩成就停下來等磁碟。2026-12-27 同一輪各兩片比過：系統映像解開
    15、22s → 7、13s，測試本體沒變慢。放進 tmpfs 更快（4、7s）但要佔 4 GB 記憶體，模擬器會不夠用，沒採用。
  - key 是 `scripts/android-avd.mjs` 的雜湊 ⇒ 改了開機參數或建快照的步驟會自動重建，不必手動加版本號。
  - 沒中的那一輪每片多花約 1 分（各自現建，第 1 片存）。cache 以分支為範圍：dev 上有了，PR 才讀得到；**改到這支腳本**時
    PR 與合併後的第一輪都會各沒中一次。每份約 2 GB，整個 repo 上限 10 GB，超過會先踢掉最久沒用的。
  - 載不起來一律退回從頭開機（`-force-snapshot-load` 讓模擬器直接結束，再用 `-wipe-data` 開）；建不起來、映像換版也一樣（故意截斷 `ram.bin` 驗過：模擬器 SIGABRT、10 秒內改從頭開、測試全綠）。
    log 找「模擬器起點：快照／從頭開機」，退回時另有 `::warning::`。
  - CONFIRMED：Intel 上建的快照在 AMD（EPYC 7763／9V74）與別代 Intel 上都載得起來；還原後手機時鐘會自己對回來（差 1～2 秒）；
    關機不回存（`-no-snapshot-save`），每輪起點相同。
  - 自己打包、不把目錄直接交給 `actions/cache`：磁碟檔是稀疏檔，它不帶 `--sparse`，還原會真的寫滿。
  - 試過、不採用：安裝與開機前後的準備工作重疊＋系統映像放記憶體（PR #703，每片只省 11 秒、少一半可用記憶體）。
- **分片照時間、不照檔案**（`scripts/android-shards.mjs`）：一條從 9 秒到一分多都有，照檔案或條數切會有一片特別久，而 CI 等的是最慢那片。
  要跑哪些由 `playwright --list` 決定，表只給秒數 ⇒ 新測試沒填也不會漏跑，只是不平均；最慢與最快的片差超過一分鐘就更新表。
- **debug APK 快取**：key＝`android/**` 的雜湊，沒動就不裝 JDK、不跑 gradle；不准加 `restore-keys`（會裝到舊 APK、測舊 code 還是綠的）。
- **加測試前先想能不能併**：開一次 App／Chrome 固定 7～9 秒。同一份 cassette、同一組設定的幾件事放同一條、用 `test.step` 分段
  （CI log 印每段幾秒）；下一段不可以讀到上一段留下的選取或選字列。純判斷（哪一則推文、哪些項目進清單）放 unit。
- **要縮螢幕的 describe 用 `beforeAll`／`afterAll` 各換一次**，不要每條換：換尺寸後的等待（踩坑表 issue #287）不能省，能省的是次數；
  換得越少，模擬器整台消失的機會也越低。這種檔要列進 `KEEP_TOGETHER`，不然每片各換一次（整份超過 `GROUP_SECONDS` 秒才切成幾段）。
- **收尾等 CPU 閒之前，前景不可以還是外部連結開起來的 Chrome**：CI 上量到 Chrome 在前景時閒置率停在 43～60%
  ⇒ `restoreScreenSize` 常常等滿 60 秒才「逾時照跑」。`afterAll` 在 `apk` fixture 收掉 Chrome 之後才跑，沒有這個問題；`afterEach` 會。
required check 綁的是收斂 job `test-e2e-android`（always()，同 `test-e2e-offline`）。flaky-hunt 的 android-repeat 仍是單片。

ubuntu-latest＋KVM，API 34 google_apis x86_64、`pixel_6`、`-gpu swiftshader_indirect`（開機參數 `android-avd.mjs#emulatorArgs`）。
開機前先 `./gradlew assembleDebug`（setup-java 21＋setup-gradle 快取），路徑經 env `ANDROID_E2E_APK` 交給 fixture。
不重試；exit 1／2 都是紅，判讀見 `docs/ci-troubleshooting.md`。

spike 實測（20 次平行 ×2 輪，2026-10）：
- 第 1 輪：pass 17／env 3／test-fail 0／boot-fail 0。env 3 次同一原因：Launcher ANR 對話框（見踩坑表）。
- 修法後第 2 輪：pass 20/20。
- 開機秒數（runner 起算到 script 開始）：81–128s，中位數約 95s；整個 job 140–196s。
- 版本：執行器開跑前印一行 `裝置：<serial>｜<fingerprint>｜映像 … r<rev>｜Chrome <ver>`（本機與 CI 皆有），
  與「CONFIRMED 事實」節的 Chrome 113／r14 不同時，GPU 當機與選取把手的結論要重驗。
  CONFIRMED：CI 為 r14、Chrome 113.0.5672.136、fingerprint `…emu64xa:14/UE1A.230829.050/12077443…`，與本機同版。
