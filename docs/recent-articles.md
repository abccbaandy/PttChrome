# 最近讀過＋稍後閱讀（`recent_articles.js`）

動 `recent_articles.js`、首頁儀表板的文章兩區、指令面板的文章項目、右鍵選單的「稍後閱讀」前先讀。

## 是什麼

pref `enableRecentArticles`，預設開。

- **最近讀過**：讀過的文章自動記下（每個帳號最多 `RECENT_ARTICLES_LIMIT`＝30 篇，新的在前）。
- **稍後閱讀**：文章裡右鍵 →「稍後閱讀」（游標下是別篇的文章連結時，收的是那一篇）；手機收本篇在工具列「更多」，長按只給手指下的文章連結（`readLaterTarget.current`，`docs/mobile.md`「長按 vs 更多」）；已經收了就改給「從稍後閱讀移除」。最多 `READ_LATER_LIMIT`＝50 篇。
- **文章列表上的稍後閱讀**（P53）：列表好讀裡右鍵／長按一列 →「稍後閱讀」。原生列表（列表好讀關掉、或暫時切到原生鏡像）也有同一項。見下面「列表的稍後閱讀」與「原生列表的稍後閱讀」。
- 首頁儀表板多兩區「稍後閱讀」「最近讀過」（標總篇數；收起時各列 `HOME_ARTICLE_LIMIT`＝8 篇，超過的按「看全部」原地展開，規則見 `docs/home-dashboard.md`；稍後閱讀每列有 ✕）；指令面板（F4）空白時列 5 篇（稍後閱讀在前），打字比對標題或板名。點了就開回那篇。

## 規則

- **記的時候一個 byte 都不送**：文章身分＝看板＋AID，取自 `aid_navigation.findLocalPostAid`（只讀文末「※ 文章網址:」那一列，不按 `Q`）。讀不到網址列就不記：好讀長文還沒捲到文末網址列、轉錄文（網址是原文的）、站內信／精華區（沒有看板）。標題取 `view._articleTitle`。
- 同一篇讀很久只記一次；離開文章（pageState 不是 3）再進來，排回最前面。
- **開回去走既有入口**：`deepLinkController.request({ board, aid })`，跟指令面板貼文章網址同一條（登入前暫存、AID 跳文、閱讀紀錄 `deep-link-jump`／`aid-jump`、忙碌提示都由那條負責）。`request` 不收 ⇒ 提示「現在開不了這篇」。首頁儀表板與指令面板的文章項目都走 `open`（不直接呼叫 `request`）。
- **落地不閃「已跳至 #AID」**：`open` 帶 `{ quietLanding: true }`，AID 跳文成功落地時只收掉「跳至…」進度提示（`aid_navigation._landHint` → `term_view.hideListHint`），文章出現就是回應；讀到一半的那篇頂端另有「接著上次讀到的地方」，兩張疊在內文上只是噪音。跳文失敗的提示照舊；等登入（`'pending'`）那條、貼網址、外部連結都照舊閃。
- 最近讀過在 localStorage `pttchrome.recentArticles.v1`（`{ recent: [...] }`，每筆 `{ board, aid, title, at, owner }`），不寫 prefs、不上雲。稍後閱讀在 `pttchrome.readLater.v2`（下面「稍後閱讀同步」的 map）。每次讀 `state` 都比對兩份 storage 原文（別的分頁寫的讀得到）。
- **各帳號分開**：storage 放全部帳號的，`state.recent` 只給現在登入的（`view._selfId`）；讀到哪（`line`）也各記各的。還不知道是誰 ⇒ 這個分頁剛才登入的，再沒有就是清單上最新一筆的帳號（只用一個帳號的人，登入前的指令面板照樣列得出來）。加上 `owner` 之前存的算更新後第一個登入的帳號（`_noteAccount`），不刪。稍後閱讀是使用者自己收的、又跟著雲端同步走 ⇒ 所有帳號共用。
- 從連結收的稍後閱讀沒有標題（畫面上只有 AID），先顯示 `#AID`，讀到那篇時補上。
- 只是清單與入口：記的時候不送鍵、開回去是使用者按的 ⇒ 不在安全模式名單內。

## 稍後閱讀同步（`read_later_sync.js`）

語意跟設定一樣：A 裝置加了 B 看得到，B 刪了 A 也跟著消失。pref `syncReadLater`（預設開，設定 → 備份的「雲端同步」區，只在登入同步後出現；`enableRecentArticles` 關掉時反灰）。

| 項目 | 規則 | 理由 |
|---|---|---|
| 形狀 | 一個 map，key＝`看板小寫:AID`，value＝`{ board, aid, title, at, mt, del? }`；本機（`pttchrome.readLater.v2`）與雲端（`users/{uid}.readLater`）同一個形狀 | 每台只 `set`／`deleteField` 自己動到的那幾篇（`setDoc` merge:true 逐 key 合併），兩台同時改不會互蓋整份 |
| 合併 | 每篇各自 last-writer-wins：`mt`（最後一次增刪）新的贏；一樣新時活的贏墓碑、有標題的贏沒標題的（`newerEntry`） | 跟設定的「最後寫的為準」同一種直覺，不必整份比 |
| 刪除 | 不拿掉那筆，改成墓碑 `del: true`（`mt`＝刪的時間） | 沒有墓碑分不出「別台刪了」跟「這台還沒傳上去」，下次同步又被加回來 |
| 首頁 ✕ 的「復原」 | `restoreLater`：`at` 照舊（回到原來的位置）、`mt` 比墓碑新 | `mt` 不比墓碑新，別台不會一起恢復，下次同步還會被墓碑蓋掉 |
| 補標題 | 從連結收的沒標題，讀到那篇時補上，**不動 `mt`** | 補標題不是增刪，不可以蓋掉別台在這之後的刪除 |
| 換標題 | 文章的標題後來改過，讀到那篇時換成新的，`mt` 只加 1 | 不加的話兩台一樣新，會一直把自己那份標題傳回去；只加 1 照樣輸給之後的增刪 |
| 上限 | 活的 50 篇（`READ_LATER_LIMIT`）：超過的最舊那篇變墓碑，跟使用者刪一樣同步出去 | 每台照同一規則做 ⇒ 收斂到同一份 |
| 墓碑回收 | 超過 60 天（`READ_LATER_TOMBSTONE_MS`）或超過 300 筆（新的優先）就整筆拿掉，雲端跟著 `deleteField`；`firestore.rules` 擋 400 筆 | 離線超過 60 天才回來的裝置，手上別台已刪的會被加回來（可接受） |
| 什麼時候同步 | `pref_sync` 的 snapshot 分類成 `merge`／`push-local`（伺服器確定過的狀態）才交給 `registerOnCloudReadLater`；本機增刪後 `_syncCloud`：先把雲端贏的拉進本機、再傳本機贏的（`planReadLaterUpload`）。還沒收到雲端狀態不傳 | 同 prefs 的守門：不知道雲端有什麼就上傳，連墓碑都還沒拿到 |
| 遷移 | 第一次讀時沒有 v2 ⇒ 從 v1 的 `later` 陣列搬過來（`mt`＝`at`），v1 拿掉 `later`；登入同步後跟著上雲 | 只搬一次；最近讀過不動 |

測試：純規則 `tests/unit/read_later_sync.test.js`（含兩台輪流同步收斂）、接線 `recent_articles.test.jsx`「稍後閱讀同步」（兩台＋假雲端）、emulator `tests/integration/pref_sync.test.js`「read later sync」（別台的刪除即時推過來、逐篇寫不碰 prefs、rules 擋 401 筆與非 map）。

## 列表的稍後閱讀（`list_session.readLaterAt`）

列表的列沒有 AID（AID 來自檔名，列表不顯示）⇒ **這是會送鍵的入口**（原生列表那一份見下一節）：替使用者在那一列按 `Q`
（bbs.c#view_postinfo 資訊框）讀 AID，再送空白關框。依 upstream：框是 pressanykey、之後 `return FULLUPDATE`，
**在列表裡只是重畫列表、游標不動**（文章裡按 Q 才會離開文章，那是 `deep_link_controller` 的「複製本篇連結」）。

- 出現條件：`enableRecentArticles` 開、列表好讀接手（active＋buffer）、那一列有編號（置底文、header、空白列不給）、
  `enableListNativeAutoResume` 開（關掉時那條路游標同步失敗會照送，Q 落在別列就收錯篇）。
- 凍結交易（跟「前已讀後未讀」同一條 `_beginLandingTransaction`）：必要時先跳號同步真游標 → `Q`（**不尾附 \f**，
  會被 pressanykey 當成關框）→ 認出資訊框（`aid_navigation.postInfoAnswer`）才送空白 → 關框落地＝乾淨的列表就回好讀。
  框沒出現 ⇒ 逾時切原生、**不送空白**（列表上的空白是翻頁）。框裡沒有 AID ⇒ 照樣關框、提示沒收。
- 只收不移（開選單時還不知道是哪一篇）：已經在清單裡 ⇒ 提示「已經在稍後閱讀裡」。標題取列表那一列（`data-list-title`）。
- 閱讀紀錄 `read-later-list`：一律回原處。
- 會送鍵 ⇒ 安全模式下列表好讀本身不接手，這一項自然不出現（改由下面的原生那一份接）。

## 原生列表的稍後閱讀（`native_read_later.js`）

列表好讀沒在畫列表（`App.activeListSession()` 是 null：列表好讀關掉、安全模式、暫時切原生鏡像）時，
同一個選單項改走這裡。原生格線沒有列表好讀那套游標同步 ⇒ 自己走同一組 PTT 協定：

- 出現條件：`enableRecentArticles` 開、文章列表（`refreshTargetOf` 的 `article-list`；搜尋結果、文摘不給）、
  那一列是文章列且不是刪除文／站方隱藏的文章／被黑名單擋掉的列（`list_row_filter.isHiddenListText`：使用者看到的是提示列）。
  **置底文**沒有編號、跳不過去 ⇒ 只在它剛好是游標列時給。
- 序列（`submitSerializedSteps`，在途旗標 `nativeReadLaterInFlight` 進序列閘門）：
  1. 不是游標列 ⇒ `<編號>⏎`（「跳至第幾項」，同一頁、不捲）；落地要游標列＝那個編號**而且**標題跟右鍵時一樣
     （編號當身分不夠：選單開著時畫面換了，同一個編號可能是另一篇）。
  2. `Q`（不尾附 \f）→ 認出資訊框才算數；框沒出現 ⇒ 不送空白、提示沒收。
  3. 空白關框 → 回到乾淨的列表（框不在了）才把答案交出去、收進稍後閱讀。
- 送之前再驗一次那一列的字（含游標標記）跟右鍵時一模一樣、游標列目標的游標沒移走；不一樣 ⇒ 一個 byte 都不送。
- 結束後 PTT 游標停在右鍵的那一列（同一頁、畫面不捲），跟點了那一列一樣。閱讀紀錄 `read-later-list`。
- 使用者自己按的 ⇒ 不在安全模式名單內（同「設為全部已讀」）。

## 接著上次讀到的地方
- **連點同一篇**：`request` 回 `'already'`（已經在跳那一篇）⇒ `open` 不動第一下設好的 `_resume`。

pref `resumeRecentArticles`（設定 → 一般，在「最近讀過／稍後閱讀」下面），預設開；只捲視口 ⇒ 不在安全模式名單內。

- **記**：好讀文章的捲動停下來 `RESUME_SAMPLE_MS` 後量一次（`samplePosition`），量法＝閱讀紀錄的文章量測（`term_view.currentLineIndex`，量節點、帶列內比例），寫進「最近讀過」那一筆的 `line`。只改那一筆、不換順序、不通知清單的聽眾。讀到文末（`atBottom`）或還在第一列 ⇒ 拿掉 `line`（下次從頭；新推文由 `new_comments` 標）。`noteRead` 重讀一次不洗掉 `line`。
- **不量的時候**：畫面還沒靜止（`buf._settleTimer`，離開文章那一幀的重畫也會觸發捲動、scrollTop 歸零）、不在文章、好讀沒接手或在原生鏡像、好讀的一次性還原還沒落地（視口在頂端不代表讀到那裡）、`view._articleInstanceId` 不是記下網址列的那一篇。
- **離線的唯讀頁**：`followReader` 直接捲到 `line`、之後照樣記（`docs/saved-articles.md`「連不上時的入口」）。
- **開回去**：`open` 收到 `'navigating'` 且那一筆有 `line` 才等落地（`'pending'` 等登入的不接）。`nextResumeStep`：跳文還在跑／還沒換成新的一篇／好讀還沒接手 ⇒ 等；落地那篇（`aid_navigation.currentPostAid`：網址列或跳文落地記下的那篇）＝要開的這篇 ⇒ `easy_reading.requestScrollRestore(line)`（累積到位才捲，使用者按鍵就作廢）；別篇、認不出、超過 `RESUME_ARM_MS` ⇒ 不動。
- **頂端提示**：`#recentResume`「接著上次讀到的地方｜回到開頭」，`RESUME_TOAST_MS` 後收、離開文章就收。「回到開頭」＝`easy_reading.cancelScrollRestore`＋捲回頂端。滑鼠事件不外傳（`App._onUploadLayer` 認 `isRecentResumeTarget`）。debug 錄製檔記 `recentArticles.resume`（apply／drop）。

## 還沒做

- 不在游標列上的置底文的「稍後閱讀」（沒有編號，要 End＋方向鍵才到得了）。
- 「之後新推文 +N」：要重開那篇才數得到，儀表板不顯示；開回去時由 `new_comments` 標出新推文。
- 被刪的文章：AID 跳文會提示找不到，清單不會自動移除（稍後閱讀可以按 ✕）。

## 測試

unit：`recent_articles.test.jsx`（清單規則、只在讀得到網址列時記、同一篇只記一次、pref 關、稍後閱讀切換與補標題、開回去走 deep link、指令面板排序與比對、右鍵目標與選單項目、列表的列問到 AID 才收／只收不移、儀表板兩區、接著上次讀到的地方的記與不記／落地決策／回到開頭）。offline e2e：`recent_articles.offline.spec.js`（stock-huang 讀完記下、真右鍵稍後閱讀零送鍵、列表 F4 點文章走 AID 跳文、scn-deep-link 真往返開回讀到一半的那篇並捲到上次那一列、真滾輪記回位置）；`list_read_later.offline.spec.js`（upstream 產的 post_info 畫面，真右鍵：只送 Q 與空白、收進那一篇、全程不切原生）。unit `list_read_later.test.js`（序列、框沒出現不送空白、背景補頁在線上一律先同步）；`native_read_later.test.js`（哪些列給、跳號落地要編號＋標題、空白只在認出框之後、畫面換了不送）。offline e2e `list_read_later.offline.spec.js` 第二條：原生列表真右鍵游標列 ⇒ 只送 Q 與空白。
