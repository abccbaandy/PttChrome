# 離線文章（原「存到本機」，P64，`saved_article_codec.js`／`saved_articles_store.js`）

動 `saved_article*.js`、`saved_articles*.js`、`term_view.showStaticArticle` 前先讀。

## 是什麼

文章存起來，之後不用連線也能讀：好讀模式已經讀到的整篇（內文、推文、顏色、網址）存進這台裝置的 IndexedDB，首頁「離線文章」點開就用現有好讀渲染唯讀顯示，不連線、不送任何鍵給 PTT；上方「前往線上版本」用後面的連線開 PTT 上的那篇。

**只存在這台、不同步**。要跨裝置的是「稍後閱讀」（`docs/recent-articles.md`「稍後閱讀同步」）：舊版「本機收藏」的清單同步（P70，`saved` 欄位、首頁「其他裝置存的」）語意跟它重疊又難懂，已拿掉。

## 規則

| 項目 | 規則 | 理由 |
|---|---|---|
| 資料來源 | 只取好讀累積頁 `buf.pageLines`（文章工具側欄同一份），**一個 byte 都不送** | 不碰登入額度、不碰畫面判定；原生 pmore 手上只有一屏，不能存 |
| 身分 | 看板＋AID，取自文末網址列（`aid_navigation.findLocalPostAid`）；讀不到就不能存 | 跟「最近讀過」同一條（`docs/recent-articles.md`）；沒網址列的（站內信、轉錄）不知道是哪一篇 |
| 格式 | `encodeRows`：屬性組合表＋每列「字串＋(屬性索引, 連續格數) run」。屬性欄位＝`term_char_intern.INTERN_FIELDS` 去掉 `ch`、`needUpdate` | 一份欄位清單（TermChar 加欄位時 intern 那邊已有守護）；連網址旗標一起存 ⇒ 還原後不用重跑網址偵測，畫出來一模一樣 |
| 讀回來不可信 | `decodeRows` 任何一處對不上回 `null`（呼叫端當「這篇壞了」） | IndexedDB 可能是舊版、半寫入；不畫半份 |
| 儲存 | IndexedDB `pttchrome-saved-articles`：`meta`（清單摘要）＋`body`（整篇），一個 transaction 一起寫／刪 | 清單只讀小的 meta；打開才讀內文 |
| 上限 | 200 篇、單篇 30000 列；**滿了拒絕，不自動刪舊的** | 存檔是使用者明確留下的，偷偷刪比存不進去更糟 |
| 不同步 | 內文與清單都只在這台 | 內文大，Firestore 額度扛不住；跨裝置「之後要讀」由稍後閱讀負責 |
| 失敗 | 每個操作 resolve `{ ok:false, reason }`（`invalid`／`tooLarge`／`full`／`quota`／`error`），不 reject | 私密視窗、封鎖網站資料時 IndexedDB 會 throw；呼叫端只要照結果提示 |

## 唯讀頁（`?saved=<key>`，`saved_articles.js#bootSavedReader`）

| 項目 | 規則 | 理由 |
|---|---|---|
| 打開方式 | **同一頁疊全螢幕 iframe**（`components/SavedReaderOverlay`，`SavedArticles.open`／`reader`／`closeReader`）載 `?saved=<key>`，`main.jsx` 在 `claimDeepLink` 之前分流；開著算 modal（來源 `savedReader`），✕、系統返回、Esc（唯讀頁 postMessage `SAVED_READER_CLOSE_MESSAGE`）關掉 | 不另開分頁：APK 的 `window.open` 被 `MainActivity#onCreateWindow` 轉交外部瀏覽器，本站網址又被 App Link 解析回 App（`DeepLink.classify` 認不出 ⇒ 什麼都不做）⇒ 點了沒反應。iframe 同源（同一個 IndexedDB），唯讀頁不連線 ⇒ 活連線不動、不佔連線名額。CSP `frame-src` 要有 `'self'` |
| 前往線上版本 | `SavedArticles.openOnline`＝`deepLinkController.request({ board, aid }, { quietLanding })`，收下才關掉唯讀頁；不收（沒連線、忙）⇒ 按鈕改成「現在開不了」、唯讀頁留著 | 同稍後閱讀開回去那條 deep link（登入前暫存、AID 跳文、閱讀紀錄都由它負責） |
| 不連線 | 唯讀頁不 `connect()`、不接 deep link／返回鍵／雲端同步 ⇒ `view.conn` 恆 `undefined`，`_send` 天生送不出任何鍵 | 「一個 byte 都不送」由結構保證，不靠逐一攔截 |
| 畫法 | `term_view.showStaticArticle(rows)`：之後每次 `redraw` 都畫存檔（`_redrawStatic`），走同一個 `_renderScreenLines`／`#mainContainer`，override `STATIC_ARTICLE_OVERRIDES`（`stableRows`、`pageState: 3`、`easyReading: true`） | 核心畫面只有一條寫入路徑（`CLAUDE.md`）；CSS、縮放、手機 reflow、推文合併／樓層／推文卡片原樣可用 |
| 鍵盤 | `term_view.onKeyDown` 在唯讀頁只拿來捲動（`saved_articles.staticReaderKey`，鍵位照 pmore：空白／PgDn／f、PgUp／b、↓／j／Enter、↑／k、Home／g／0、End／G／$）；其他鍵吞掉，Ctrl／Alt／Meta 組合鍵不管 | 沒有連線，鍵送不出去；組合鍵留給瀏覽器（Ctrl+F、複製） |
| 手機 | `mobile_toolbar.staticReaderContext`（`bootSavedReader` 畫完自己通知一次）：App Bar 是文章標題與看板；底部導覽推／回文／重整反灰，到底、按鍵（捲動）照常；「更多」只剩閱讀工具與設定（`readOnly` ⇒ 不列上傳圖片、登出） | 送鍵的按鈕按了沒反應比不出現更糟；格位不動（`toolbarSlots`） |
| 找不到／壞掉 | 一則錯誤提示（`saved_missing`），一樣不連線 | 存檔可能在別的瀏覽器、被刪、或格式不對（`decodeRows` 回 null） |

另外比較過、沒採用的兩條（11/11）：A 在活連線的畫面上換資料來源（推文列、下一篇卡片、讀到哪底列等浮層都看 pageState 3＋好讀狀態，活畫面是列表時會互相打架）；B 自己的容器＋自己的 ScreenController（`main.css` 50 多條選擇器掛在 `#mainContainer` 底下、`.main` 的縮放由 `fixedResize` 算，要複製一份）。

## 還沒做（依序）

1. 存圖片本體（現在只存連結；沒網路時預覽打不開）。要先評估 IndexedDB 容量與 200 篇上限怎麼算。
   量測（離線素材裡真文章的圖，真 Chromium 在別的 origin 用 `fetch(mode: 'cors')` 抓）：
   - **抓得到 blob 的**：i.imgur.com、pbs.twimg.com（ACAO 回填 origin）、i.ibb.co、i.snipboard.io、專案的圖片代理 Worker（`ACAO: *`）。
     **抓不到的**：i.meee.com.tw、i.urusai.cc（沒有 ACAO；`no-cors` 拿到的 opaque 回應讀不出 bytes，存了也畫不出來）、
     `imgur.com/<id>.jpg`（轉址那一跳沒有 ACAO，要先改寫成 i.imgur.com，`image_url_detect` 本來就會改）。
     ⇒ 沒有 CORS 的站只能經代理 Worker（要擴白名單、吃 Worker 額度）或維持只存連結。
   - **大小**：一般文章 5～9 張圖原檔 0.9～2.3 MB；縮成寬 1080 的 webp（quality 0.8）後 0.2～0.4 MB（靜態圖省 70～80%）。
     **GIF 是大頭**：179 張圖的長文原檔 35 MB，其中 3 張 GIF 就 20 MB（最大一張 16 MB），GIF 不能這樣縮。
   - **配額**：`navigator.storage.estimate()` 在雲端 headless Chromium 是 10 GB（依磁碟比例給，真機會不同）；不是 persistent 時瀏覽器空間吃緊會整個 origin 清掉，存圖前要 `navigator.storage.persist()`。
   - 可行的做法：只存抓得到的靜態圖、縮成 webp；GIF／影片／超過某大小的維持連結；圖跟文分開記帳（總量上限到了先丟最舊文章的圖、文字照留）。
   - **L 定案：只做 APK**（原生抓圖不受 CORS 限制），電腦版照舊只存連結。進度：
     - 已做：挑圖純函式 `saved_image_pick.js`（https、靜態圖、去重、一篇最多 50 張）；
       原生 bridge `fetchImage`（`ImageFetch.kt`：只收 https、不收 GIF、原圖 ≤8 MB、縮成寬 ≤1080 的 WebP、回給網頁 ≤2 MB；
       網頁端 `android_bridge.js#androidFetchImage`，舊 APK 沒有 `config.fetchImage` ⇒ 不問）。
     - 還沒做：IndexedDB 加 image store 並在 `saveCurrent()` 後背景逐張抓存、唯讀頁預覽先讀本機圖、設定頁開關（只在 APK 顯示）。
     - 還沒量：WebMessage 一則 base64 字串在真機上的耗時（上限先訂 2 MB）。

## 入口

| 入口 | 規則 |
|---|---|
| 手機：好讀文章「更多」→「存成離線文章」 | `savedArticles.canSave()` 決定出現（pref 開＋`savableArticle`），按了 `saveCurrent()` |
| 桌機：右鍵選單「存成離線文章」 | 同上，跟其他一般項目一樣只在 `normalEnabled` 時出現 |
| 指令面板（F4） | 開面板時 `refresh()` 重讀清單，讀到了補進面板；列最近存的 5 篇（打字比對標題／看板／作者），Enter＝`open(key)`。好讀文章裡（`canSave`）多一個「存成離線文章」動作＝`saveCurrent()`（`command_palette.savedArticleItems`） |
| 首頁儀表板「離線文章」 | 標總篇數，超過 8 篇按「看全部」展開（`docs/home-dashboard.md`）；`onChange`／`refresh()` 讀清單；點了 `open(key)` 在同一頁疊唯讀頁，✕ `remove(key)`，6 秒內可以「復原」（`js/removed_rows.js`：先 `load` 整篇留在記憶體，`restore` 原樣寫回；寫不回去照存檔失敗提示、那一列留著再試） |
| 設定 → 設定備份「離線文章」 | 匯出＝`exportSavedArticles`：整篇紀錄原樣放進 `{ app, kind: 'savedArticles', schemaVersion, articles }`（`saved_article_codec.buildSavedExport`），0 篇不下載；匯入＝`importSavedArticles`：不是 JSON／不是這種匯出檔整份拒絕，個別對不上（身分、內文形狀、列數）跳過，同一篇覆蓋，放不下（200 篇）算 full、不刪舊的。設定頁拿不到 App ⇒ 直接開同一個 IndexedDB，首頁清單下次出現時重讀。匯入檔不可信：打開時 `decodeRows` 把連結欄位不是線上可能產生的網址種類（`fullurl` 限 ftp／http／https／telnet、`hyperlink` 限 http／https）清掉，不畫成 `<a href>` |
| 斷線提示框「看離線文章」 | 這台有存過才出現（`offline_articles.js#count`）⇒ 全螢幕清單頁（`components/OfflineArticles`），見「連不上時的入口」 |
| pref `enableSavedArticles`（預設開） | 關掉＝上面的入口都不出現；已存的不刪，唯讀頁照常打開 |

## 連不上時的入口（`offline_articles.js`、`components/OfflineArticles`）

首頁要登入後才走得到，沒網路時只看得到斷線提示 ⇒ 從提示框打開清單頁：「存過的」與「看過的」（`docs/read-article-search.md`
「離線打開」）兩組，新的在前，存過的不在看過的再列一次。上面一格找標題、看板、作者；看過的連內文、推文一起找，寫出符合的那一行。

- 兩組各看自己的開關（`enableSavedArticles`、`enableReadArticleSearch`），都關才沒有這個入口。

- 提示框另有一顆「接著看：<標題>」：最後看的那一篇（看過的第一筆），不經清單直接打開；自己按登出的不放。
- 唯讀頁停在上次讀到的地方、捲動停下來也照樣記（`recent_articles.followReader`，pref `resumeRecentArticles`；記在「最近讀過」
  那一筆，超過 30 篇前的沒有位置）⇒ 線上、離線接著同一個位置看。
- 點一篇疊唯讀頁（z-index 比清單高），關掉回到清單；Esc、系統返回一次關一層。「前往線上版本」開成功時兩層都收掉。
- 清單頁在主 bundle、唯讀頁的 `?saved=` 由 Service Worker 給存著的網頁（`docs/open-cache.md`）⇒ 飛航模式下從頭打開也走得完。
  不要把這兩頁改成 lazy chunk：那種檔用到才下載，斷線時可能還沒抓過。
- 打開時焦點放在頁面本身，不放搜尋框（手機會跳出鍵盤蓋住清單）。
- 有對話框開著時，斷線提示不把 Enter 當成「重新連線」。

## 測試

`tests/e2e/offline/saved_reader.offline.spec.js`：stock-huang 好讀讀完 → `saveCurrent()` 存進真 IndexedDB（再存＝覆蓋）→ 開 `?saved=` 唯讀頁（直接開網址與從指令面板疊在頁內兩條）：沒有任何 BBS WebSocket（對照組：一般開站數得到）、`view.conn` undefined、逐列文字＝存之前的累積頁；找不到的 key ⇒ 錯誤提示。

頁內唯讀頁：同一支 e2e 守不開新分頁、Esc／✕／系統返回關掉、「前往線上版本」走 deep link；unit `saved_articles.test.js` 守 `open`／`closeReader`／`openOnline`。

`tests/unit/saved_articles.test.js`（browser）：真 TermBuf＋AnsiParser 寫一頁（顏色、全形字、網址、閃爍、底線），存回來 `buildRow` 逐列相同、prototype 相同；壞資料矩陣全回 null；真 IndexedDB 的存／列／讀／刪、覆蓋不佔名額、滿了拒絕、太長拒絕、IndexedDB 不可用不 throw。
