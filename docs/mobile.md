# 手機版面（`mobileLayout`）

目標裝置：**手機只支援 Android APK 版**（使用者定案）——APK 殼（背景不斷線）見 `docs/android-app.md`，其 WebView 就是 Chrome 現代版，鍵盤高度由原生回報（`keyboardInset` 的 `hostInset`）。手機瀏覽器（含安裝成 App 的網頁版）照常可用，但不另外驗、不為它加功能或開待實測項目；iOS 不支援。動 `mobile_layout.js`、
`App.applyMobileLayout`、`MobileToolbar`、`#t` 的 `inputmode` 前先讀。

## 狀態

| Phase | 內容 | 狀態 |
|---|---|---|
| 1 | tap 不叫鍵盤＋虛擬按鍵（2026-10 起為底部工具列）＋鍵盤鈕＋viewport 解鎖縮放 | CONFIRMED（Android 真機實測） |
| 2 | 版面不被切（所有畫面縮到塞滿）＋軟鍵盤不蓋底列 | 已實作（軟鍵盤不蓋底列：Android 模擬器 e2e 已驗 `mobile_input`；真機待實測） |
| 3 | 文章好讀：正常字級＋超寬換行（`mobileReflow`），reflow 下關掉以 col 判斷的滑鼠區域 | 已實作（換行與不橫向溢出：Android 模擬器 e2e 已驗 `mobile_chrome`；真機待實測） |
| 4 | 文章列表／看板列表：手機卡片版（固定高 `K*chh` 保住 `list_scroll` 等高假設） | 已實作（真機 `guess`：待實測） |
| 5 | 選單（主功能表＋所有 domenu 子選單）：選單項大按鈕（ANSI 圖仍縮小格線）；按鈕左邊大字中文名稱、右邊小字英文，快捷鍵照原生畫成青色「(A)nnounce」（`menu_items.menuLabelParts`，拆不出中文照原樣） | 已實作（真機 `guess`：待實測） |
| 6 | 頂部 App Bar（標題＝看板／文章／選單名）＋上緣幾何 | 已實作（好讀文章的標題與上緣：Android 模擬器 e2e 已驗 `mobile_chrome`；真機待實測） |
| 7 | 底部導覽依畫面換動作（icon＋label）＋系統分享 | 已實作（真機 `guess`） |
| 8 | 收起終端機標頭／狀態列（列表卡片、好讀文章、選單大按鈕） | 已實作（好讀文章：Android 模擬器 e2e 已驗 `mobile_chrome`；真機待實測） |
| 9 | Bottom sheet（更多／長按選單／搜尋）＋系統返回收 sheet | 已實作（「更多」sheet＋系統返回收合：Android 模擬器 e2e 已驗 `mobile_chrome`；真機待實測） |
| 10 | safe-area／theme-color／等待進度條／點擊波紋（波紋桌機共用） | 已實作（真機 `guess`） |

使用者定案：文章只支援好讀模式、要換行不要縮小；列表做卡片；選單項做大按鈕（主功能表與子選單一致；ANSI 圖保留縮小在上方、點一下直接進入）；其他 80 欄格線畫面只求不被切。
2026-10 原生 App 化定案：App Bar **不放返回鍵**（返回＝系統邊緣滑動／返回鍵，`history_back_guard`）；標頭／狀態列只在卡片／文章／選單畫面收起；文章左右滑換篇**不做**（與捲動、選取、系統返回手勢互搶）。

## 規則

- **手機模式是 runtime 覆寫，絕不寫回 prefs**：prefs 經 `pref_sync` 同步到其他裝置。
  手機被切掉右半邊的成因就是桌機的 `termSizeMode=fixed-font-size`（20px×80 ≈ 800px）同步過來。
  Phase 2 起任何「手機上強制某設定」都走讀取端覆寫，不 `writeValues`。
- 判準 `mobile_layout.isMobileEnv`：pref `mobileLayout`（auto/on/off，預設 auto）；auto ＝
  `(pointer: coarse)` AND `(hover: none)` AND 短邊 < 800px。推導唯一寫入點
  `App.applyMobileLayout`（入口：建構子、matchMedia change、`onWindowResize`、pref）。
  body 掛 `mobile-layout` class；訂閱 `App.onMobileChange(fn)`。
- **tap 不叫鍵盤＝`#t` 的 `inputmode="none"`**，不是改 `setInputAreaFocus` 的呼叫點：
  焦點照舊停在 `#t`（十幾個呼叫點、實體鍵盤全不動），只是 focus 不彈軟鍵盤。
  軟鍵盤只由按鍵面板的鍵盤鈕 `App.toggleSoftKeyboard()` 叫出：切 `inputmode=text` 後
  `blur()`→`focus()`（inputmode 對已有焦點的欄位不即時生效），**必須在 click handler
  內同步呼叫**（user activation）。被別的方式收起（Android 返回鍵）由 `App._onVisualViewport`
  偵測：看過 inset>0 之後回到 0 ⇒ `softKeyboard` 歸零、通知工具列（`onMobileChange(fn(mobile, kb, sel, ctrl))`）。
  「看過出現」是必要條件：剛按鍵盤鈕那幾幀鍵盤還沒升起。
- **切出去再回來，鍵盤不可以自己跳出來**（`keyboard_on_return.js`）。`inputmode="none"` 只管得住瀏覽器，管不住系統：
  Android 在使用者「往前進到」`adjustResize` 的視窗、而有焦點的 View 是文字輸入時，會自己叫出鍵盤
  （AOSP `ImeVisibilityStateComputer.computeState` 的 `SHOW_AUTO_EDITOR_FORWARD_NAV`；WebView 的 `onCheckIsTextEditor`
  只看輸入框類型、不看 inputmode）⇒ `#t` 停著焦點離開，從桌面點圖示回來鍵盤就在了，網頁還以為沒開。所以：
  - 離開時鍵盤沒開著 ⇒ 讓輸入框失去焦點，順便把沒跟上的 `softKeyboard` 歸零。掛 window `blur` 與 `visibilitychange` 兩個：
    **App 裡切出去系統不會讓網頁收到 `blur`**（WebView 的 `ActivityWindowAndroid` 不聽 Activity 狀態，`AwContents.java` 的
    `listenToActivityState = false`，113 與 143 都是），只有 `visibilitychange`；瀏覽器版才有比較早的 `blur`。
  - 回來要等**頁面看得見而且 `document.hasFocus()`** 才放回 `#t`；期間 `setInputAreaFocus` 看 `_focusParked` 不動作
    （斷線、重連都會呼叫它）；頁面看不見時手機一律不放（App 裡切出去後 `hasFocus()` 仍是 true）。擋下的由回來那一刻補：
    只要回來時焦點不是離開時留著的那個輸入框（鍵盤開著或組字中才會留），就先拿掉再走同一套放回。Mantine 對話框在背景裡
    關掉會自己把焦點還給 `#t`（`useFocusReturn`，不經過 `setInputAreaFocus`），也靠這一步。畫面上選著字就不搶焦點。別的輸入框（推文列、搜尋）只收不放：文字都留著，要再點一下。
  - 光是離開時失焦不夠：看不見之後 WebView 不再出幀，而它在幀的結尾才回報輸入框狀態（`WidgetBase::DidBeginMainFrame`）
    ⇒ 系統記得的仍是「有輸入框」，回來照樣叫鍵盤。所以回來先過兩幀讓它報出「沒有輸入框」（收到時它也會主動收鍵盤，
    `ImeAdapterImpl.updateState` → `hideKeyboard`），再等 1 秒（`PUT_BACK_MS`）讓系統決定完才放回 `#t`；期間 `_focusSettling`
    為真、`setInputAreaFocus` 不動作，按實體鍵盤則立刻放回。立刻放回的話 WebView 看不出焦點離開過 ⇒ 鍵盤一直開著。
  - 最後一道（`onKeyboardInset`）：鍵盤高度從 0 變成有，而 `softKeyboard` 為假、焦點不在別的輸入框、沒在組字、實體鍵盤 2 秒內
    沒按過鍵 ⇒ 失焦、兩幀、放回，讓 WebView 收掉；連續最多兩次，不會反覆開關；兩次都收不掉就認了，`softKeyboard` 改成真（`adoptSoftKeyboard`），鍵盤鈕與讓位才跟畫面一致。走到這一道時鍵盤會閃一下。
  - 模擬器測試要分兩種（`apk.android.spec.js`）：Playwright 接著網頁時會開焦點模擬，瀏覽器那邊因此一直當它看得見，
    `visibilitychange` 不會發生；要驗離開／回來那段就得先斷開 Playwright，從系統與 logcat 看結果（判準：八次裡系統一次都沒叫鍵盤）。
  - 離開時鍵盤開著 ⇒ 不動，由系統還原；途中鍵盤消失不算使用者收的（`_keyboardAway`），回來 1 秒後照實際狀況結算。
    這只在收到離開通知時鍵盤還在才成立：App 裡系統常先把鍵盤收掉、網頁才變成看不見，分不出是不是使用者自己收的
    ⇒ 當成沒開，回來鍵盤是收著的，要再按一次鍵盤鈕（寧可少還原，不可以自己跳出來）。
  - **App 的殼從源頭擋**（`MainActivity.releaseWebViewFocus`／`restoreWebViewFocus`）：上面幾道在 App 裡仍偶爾閃一下（模擬器八次有一兩次
    系統已經叫了鍵盤）。`onPause` 時 WebView 是文字輸入而鍵盤沒開 ⇒ 焦點先交給不能打字的 root，視窗拿回焦點、系統決定完才還；
    鍵盤開著就不動，由系統還原。這樣離開時網頁也會收到 `blur`。網頁那幾道留著：瀏覽器版與舊版 App 靠它。
  - 殼的 `windowSoftInputMode` 刻意沒改：改成 `stateHidden` 會連「打字到一半切出去」的還原一起關掉。
  - 錄製檔的 `keyboard`（`debug_recorder.js#keyboardSample`）記每次視窗／頁面／輸入框焦點變化、鍵盤高度變化與按鍵盤鈕當下的狀態。
- 底部導覽（`src/components/MobileToolbar`，掛在 ContextMenu 內，`modalOpen` 時隱藏；Material bottom navigation，icon＝`@tabler/icons-react`）：
  - 固定貼底（`bottom: var(--kb-inset)`、`padding-bottom: var(--safe-bottom)`），bar 高 `MOBILE_TOOLBAR_PX`（48，與 CSS `.mobileToolbarBar` 一致，unit 守）。
    **常駐 ⇒ 從列數扣**：`App._applyMobileGeometry` 用 `mobile_layout.mobileRowsHeight(h, safe)`（扣 App Bar＋工具列＋safe-area）算 rows；
    位置由 `_onVisualViewport` 經 `mobileChromeInsets` 寫 `view.setTopInset`／`setKeyboardInset`（下＝軟鍵盤＋工具列＋展開中的按鍵面板＋safeBottom，鍵盤升起時 safeBottom＝0）。
    `--kb-inset` 只算軟鍵盤。`innerBounds` 本身不扣（測試以 `Object.create(App.prototype)` 直接塞它）。
    同一個底部 inset 也寫進 `--term-bottom-inset`：term_view 的底部浮動提示（`flashListHint`、「讀取中…」、T2 說明列與輸入框）
    都從它往上算（`aboveBottomInset`），圖片上傳的進度／結果卡（`ImageUpload.css`）也是。工具列 z-index 比提示高，沒讓開就整個被蓋住；軟鍵盤只縮 visual viewport，
    fixed 的輸入框會落在鍵盤後面（守護 `bottom_overlays_inset.test.js`）。新增貼底的浮動元件一律照這個辦法。
  - 動作依畫面（`mobile_toolbar.toolbarContextFromFacts`，App 在 `screenSettled` 重算、`onScreenContextChange(fn)` 有變才通知；鍵出處 `mbbsd/more.c pager_common_cmds`、`bbs.c` Ctrl('P')）：

    **固定 6 格**（`mobile_toolbar.toolbarSlots`）：按鈕位置不隨畫面變——有條件出現＋flex 等寬會讓同一顆按鈕
    換畫面就換位置（使用者回報「搜尋／到底有時在中間有時在旁邊」）。沒有動作的格＝空格佔位，
    不能用的（重整、到底）＝反灰不藏。

    | 畫面 | 1 主要 | 2 次要 | 3～6 |
    |---|---|---|---|
    | 文章 pager（非信件） | 推文 X | 回文 y | 重整／到底 End／按鍵／更多（更多內：分享、`[` `]` `=` 同主題、`b` `f` 前後篇，`THREAD_NAV_KEYS`） |
    | 信件 pager | （空） | 回信（開寫文章頁，`docs/compose-page.md`；關掉或認不出送 y） | 同上 |
    | 文章列表（非輸入欄） | 搜尋 | 發文 Ctrl+P（`{key:'p',altKey}` Alt remap，避開瀏覽器列印） | 同上 |
    | 看板列表／主功能表 | 搜尋 | （空） | 同上 |
    | 其他 | 搜尋（`availableSearchKinds` 非空）或空 | （空） | 同上（重整／到底反灰） |

    重整＝`screenRefresh.refresh('toolbar')`，顯示與否和桌機 F5 同一個判準（`screen_refresh.refreshTargetFromFacts`）；
    冷卻中反灰，label 換成倒數秒數（`ScreenRefresh.onCooldown` 通知冷卻開始、`cooldownLeftMs` 每 250ms 重讀；
    F5／下拉觸發的冷卻一樣顯示）。另有下拉重整（`pull_refresh.js`）。兩者見 `docs/screen-refresh.md`。分享 2026-10 移進「更多」（工具列留給高頻動作）。

    到底 ⇄ 到頂（pref `mobileToolbarEndToTop`，預設開；`toolbar_end_to_top.js`）：已經在底部時「到底」是死鍵，
    同一格（`data-key="__end"`，`data-mode` end／top）換成「到頂」＝ `app_bar_scroll_top.scrollContentToTop`，
    **不送任何鍵**（列表捲到頂後照平常往上捲的規則補頁）。兩層判準缺一不可：①內容已經到尾
    （context 的 `endReached`，不讀 DOM：好讀文章讀到文末＝與「下一篇」卡片共用的 `easyArticleReadToEnd`、
    列表好讀補到板尾＝`ListSession.tailLoaded`、唯讀頁）——「到底」在文章是 pager End、在列表是跳板尾，
    沒讀完／沒補到時捲到底不代表 End 沒事做；②那個捲動容器真的捲到底且離開過頂端（工具列自己量，
    document capture 的 scroll＋resize＋換 context，一幀一次）。認不出一律維持「到底」。
    「到頂」（與點 App Bar 標題同一條）捲 `mainDisplay` 前先 `easyReading.releaseBottomStick()`：按過「到底」（End）
    的好讀文章黏在文末（`bottom_stick.js`），它只認捲動容器裡的 touch／wheel 放手，點工具列聽不到 ⇒ 不放開的話
    平滑捲上去途中行內預覽一長高就被拉回文末。守護 unit `app_bar_scroll_top`、offline `mobile_toolbar_end_to_top`。

    推文：好讀文章且推文列收進底部導覽（pref `mobileCommentBarFold`，預設開）時＝展開推文列並叫出鍵盤，**不送 X**
    （`commentBar.expand()`；收回規則見 `docs/long-push.md`「底部常駐推文列」）；其他情況照送 X。
    展開後打字中列改上下兩層（輸入框吃滿寬、隨內容往上長高），見同節「長推文看得到全文」。

    搜尋**直接開搜尋彈窗**（預設第一個可用種類，無子選單；見 `docs/article-search.md`）。分享＝`deep_link_controller.shareCurrentPostLink(title)`（與複製本篇連結同一條 AID 解析；`navigator.share`，AbortError＝完成，其他拒絕／無 API 退回複製；**click 內同步呼叫**）。
    更多＝bottom sheet（見「Bottom sheet」）：快速搜尋（**選取模式開＋有選取**才列；選取模式下長按走原生選單，
    我們的長按選單出不來。選取在工具列 `pointerdown` 當下記住——tap 收尾時瀏覽器可能先清選取才發 click）／
    跳到第一篇未讀／只看關注（列表好讀的文章列表＋關注名單不空才有，`aria-pressed` 標開關；桌機的右上角浮動鈕在手機會蓋到第一張卡片，
    手機只在整段都被收起時浮出「這一段沒有」，見 `docs/list-row-filter.md`「只看關注」）／設為全部已讀（文章列表才有）／操作說明（底列有 `(h)說明` 才有、主功能表不給（同 `contentTools`），送 h；底列在卡片／好讀文章
    畫面被收起、點不到原生提示，見 `docs/help-menu.md`）／分享（子頁，見下）／稍後閱讀（本篇）／長推文／修改這篇（自己的文章）／文章導覽／選取模式／全選／
    上傳圖片＋圖片上傳紀錄（跟 `enableImageUpload`，開 sheet 時現讀；全選與這兩項主功能表不給＝`contentTools`，
    那裡沒內容可選、上傳只能退回剪貼簿，卻會把 sheet 撐到蓋住整個選單）／貼上／指令面板／輸入小幫手／Live 小幫手／
    設定／登出（全螢幕確認，見「一鍵登出」）。唯讀頁（`readOnly`）不列會送鍵的貼上／長推文／小幫手／上傳／登出。
    **長按 vs 更多（規則）**：長按選單只放**跟長按位置有關**的項目（按到的列：黑名單／關注／前已讀後未讀／看板設為已讀／
    列表那列的稍後閱讀；按到的推文：回覆／複製／篩選；手指下的連結：開新分頁／複製網址／文章代碼／連結文章的稍後閱讀；
    長按選到的字：複製／快速搜尋；選取文字頁從那一列開）。跟位置無關的（本篇稍後閱讀＝`readLaterTarget.current`、
    複製本篇連結、存到本機、長推文、兩個小幫手、貼上、指令面板、設定、全選、圖片上傳、設為全部已讀）**只在「更多」**，
    不兩邊放。實作：`context_menu_entries` 的 `p.mobile` 分支（`ContextSheet` 傳 `mobile: true`）；桌機右鍵選單照舊全放。
    兩邊都有的動作共用同一個圖示：`components/action_icons.js`（守 `action_icons.test.jsx`；新增選單項目要在那裡配圖示）。
    長按的地方一項都沒有（一段普通內文）⇒ `ContextSheet` 不開並 `onHide` 收回 open（`hasMenuItems`）。
    從長按搬來的幾項出現條件與動作仍在 `ContextMenu`（`queryToolbarTools`／`onToolbarTool`，與右鍵同一組判斷），
    開「更多」那一刻問一次（`queryMoreTools` prop），按下帶回當時的結果。
    設為全部已讀放「更多」不必指定哪一列：`v` 的 `(V)已讀` 分支（`brc_toggle_all_read`）不看游標所在那篇；
    看板列表的「<板名> 設為已讀」（`v` 只作用在游標那個看板）留在長按選單。
    **分享子頁**（`panel==='share'`，`sheetKey="share"`）：「分享」在 `articleCopyLinkRow` 開著時開子頁＝「分享到其他 App」
    （`__shareSystem`）＋複製本篇連結三列（各帶預覽，P95）＋「‹ 分享」回「更多」；關著時直接叫系統分享。
    三列攤在主頁約 200px，收進子頁主頁才放得下搬來的項目。守護：`mobile_more_vs_longpress.offline.spec.js`
    （412×839 文章「更多」不用捲）。
    版面（P40，`MobileToolbar/more_sheet_layout.js`）：常用的（跳到未讀、只看關注、設為全部已讀、分享、稍後閱讀、長推文、修改這篇、
    選取模式、選取文字、找字、資訊、全選、上傳圖片、貼上、指令面板、操作說明）收成最上面 4 格一排的圖示格（圖示＋短字，
    完整的字在 aria-label，跟長按推文的 P37 那排同一種樣子），不捲就點得到；圖示格一排 ~70px 放 4 項、清單一列 48px 放 1 項，
    新項目優先進圖示格。文章導覽、存到本機、上傳紀錄、小幫手、設定、登出留在下面清單。常用的少於 3 個就不收、照舊是清單。
    `data-key` 不變（e2e 與開關狀態的 `aria-pressed` 都照舊）。
    **文章畫面拆兩組**（`grouped`：`reply`／`share`／`readOnly` 任一）：看文章用的在上（分享、稍後閱讀、長推文、修改這篇、找字、資訊、
    選取文字、選取模式、說明，`ARTICLE_GRID_ORDER`），打字才用的（全選、上傳圖片、貼上、指令面板，`MORE_INPUT_TOOL_KEYS`）
    另成小標「輸入工具」一組（`data-more-input-tools`）；只換位置不收項目，兩組都在 `[data-more-grid]` 裡。列表不拆（已有「這個看板／列表」）。
    **開著時不重新分組**（`stableMoreSplit`）：畫面 context 在 sheet 開著時變了（例：開機還沒第一次
    screenSettled 就開了「更多」，`contentTools` 從預設 false 變 true、圖示格湊滿 3 格），已經畫出來的項目
    留在原本那一區 —— 搬家＝按鈕節點換掉，手指按下到放開之間被換掉 Chromium 就不發 click（同 #152）。收起重開才重新分組。
    **「這個看板」（P66，pref `mobileBoardTools`，預設開）**：文章列表的「更多」最上面多一列小標「這個看板」＋四格
    （進板畫面 `b`／精華區 `z`／文摘 `Tab`／看板資訊 `i`，鍵依 upstream `bbs.c` 的 read_comms 表，`BOARD_TOOL_KEYS`），
    原本的圖示格上面加小標「列表」。每顆只送那一個原生單鍵（`sendKeyAsUser`），畫面照 PTT 原生，不做多步流程。
    判準 `mobile_toolbar.boardTools`：同 `post`（乾淨的文章列表、游標不在輸入欄）且不是搜尋結果
    （`search_status.searchListMode` 為 'select' 不給；文摘列表照給，Tab 就是離開文摘；封存文章的列表沒有綁這幾個鍵，跟「發文」「全部已讀」一起不給）。sheet 開著期間畫面可能換了
    （水球、被踢回主選單）⇒ 按下時用本幀再算一次 `mobileToolbarContext`，不是就不送。序列閘門照常由鍵盤那道擋。
    觸覺回饋 `navigator.vibrate(HAPTIC_MS)`（APK 無 VIBRATE 權限＝no-op）。
  - 送鍵只走 `view.sendKeyAsUser(keyName, mods?)`，並先 `App.noteUserAction()`（等待進度條）。不可 `view._send`（列表好讀＝在序列化交易
    中途插隊）、不可 `App.onFunctionKey`（文章好讀會先進 functionMode ⇒ PgDn 不捲動）。
    推文 `X` 是單字元：`sendKeyAsUser` 在 keydown 沒人接手時補走 `_keyboard.onKeyPress`。
  - `mousedown` preventDefault（不搶 `#t` 焦點）＋ mousedown/mouseup/click stopPropagation
    （App 的滑鼠入口在 window）。守護 `tests/unit/mobile_toolbar.test.jsx`。
  - 按鍵面板（`#mobileKeypad`，6 欄 grid 貼在工具列上方）：`MOBILE_KEYPAD_ROWS` ＋ ⌨（`toggleSoftKeyboard`）＋ Ctrl ＋
    `MOBILE_KEYPAD_EXTRA_ROW`（Esc／Tab／Del：Gboard 等軟鍵盤打不出來）。每個 key 必須在 `term_keyboard.KeyMap`。
    展開時以 `App.setMobileKeysPanelInset(offsetHeight)` 回報 ⇒ 終端機排到面板上方（暫態，不改列數、不重送 NAWS）。
  - **黏滯 Ctrl**：`App.mobileCtrlArmed`（唯一寫入點 `setMobileCtrlArmed`，經 `onMobileChange` 第 4 參數亮燈）。
    term_view `onKeyDown`（單按修飾鍵不算）與 `onTextInput`（軟鍵盤字走 input 事件）吃下一個字元 →
    `mobile_layout.mobileCtrlKey`：字母走 **Alt remap**（`altKey`；byte 同 Ctrl，但繞過 Ctrl+A/C/V 的全選／複製／貼上），
    `@[\]^_?` 走 `ctrlKey`，其他字元解除不轉。用一次就解除。守護 `mobile_ctrl.test.js`。
- `index.html` viewport **不鎖** `user-scalable`（原生雙指縮放是後援）。
  APK 另需 WebView 開 `builtInZoomControls`（預設關 ⇒ pinch 被吞，只剩 `#mainContainer` 小幅捲動），
  `displayZoomControls=false` 藏 +/- 鈕；守護 `tests/unit/android_webview_zoom.test.js`。
- **尺寸（Phase 2）**：`App.applyTermSize` 是唯一套用點；手機分支無視 `termSizeMode`，用
  `mobile_layout.mobileTermGeometry`：rows ＝ 高度 / 手機字級（pref `mobileFontSize`，預設 `MOBILE_ROW_FONT_PX`=16；`calcTermSize`，欄數恆 80），
  chh ＝ min(80 欄塞滿寬, rows 列塞滿高) 再對齊裝置像素。**不用 transform scale**：縮小時 layout box
  比視窗寬，`align=center` 置中失效，`mouse_geometry` 縮放分支的前提不成立。
  `onValuesPrefChange` 把尺寸 prefs 存進 `_termSizeValues`，手機模式切換時用同一組值重套（桌機規則還原）；
  值裡沒有 `termSizeMode` 不動尺寸。
- **手機欄數同樣恆 80，不送窄欄 NAWS**：pttbbs 雖已允許 20 欄（`4488584e`），但畫面層沒跟著重排，
  理由見 `docs/terminal-size.md` §3。
- **軟鍵盤蓋住底列（PTT 的輸入列）**：**不可**加 `interactive-widget=resizes-content`（鍵盤開關變成
  layout resize ⇒ 重算字級、改列數、重送 NAWS）。維持 Android 預設 `resizes-visual`（layout 高度不變 ⇒
  列數穩定），`App._onVisualViewport` 以 `mobile_layout.keyboardInset` 算被蓋住的高度 →
  `view.setKeyboardInset` → `term_size.termLayoutOffsets({bottomInset})`：在可視區內置中，放不下就底對齊
  （頂端列被推出畫面）。**列表卡片例外**：body 是捲動視口，推上去的那段會躲在 App Bar 後面
  （`isRowVisible` 仍判可見 ⇒ 游標往上移進去不捲、看不到），改成視口變矮、上緣貼 App Bar
  （`term_size.listViewportCut` → `view.listViewportCutPx`，inset 變了由 `_notifyListViewportCut`
  叫列表 session `onViewportResized` 重畫＋把游標捲回視野）。好讀文章換行版面同理：捲動容器就是 `.main`，
  直接縮它的高（`view.reflowViewportCutPx`，`easy_reading._scrollBy` 的下界跟著扣，不然沒捲到底就當到底關文章）。同一個值寫進 CSS 變數 `--kb-inset` 推高底部工具列（fixed 錨在 layout viewport）；終端機的 inset 另加工具列與按鍵面板（見上）。
  只在 `softKeyboard` 時算；`visualViewport.scale ≠ 1`（雙指縮放）不算。
- **開站原點**：`#BBSWindow` 顯示前量到的 `firstGridOffset` 是 0；`main.jsx` 顯示後呼叫
  `onWindowResize({ immediate: true })` 跳過 resizer 的 500ms debounce（手機與桌機 fixed-font-size 都有 resizer）。
- **轉方向**：寬度跟上次套用的不同 ⇒ 只等 150ms（`ROTATE_RESIZE_MS`）。等的時候畫面還是舊的高度，
  新露出來的那一塊沒有卡片，點了沒反應。只變高度（鍵盤、網址列）仍等 500ms；好讀還在讀文章時照樣等讀完。

## 提問選項（P61，`prompt_choices.js`，pref `mobilePromptChoices`，預設開）

PTT 問「選一個」時，底部導覽上方浮出可點選項（`MobileToolbar` 的 `#mobilePromptChoices`），tap ＝替使用者在輸入欄打那個字＋⏎
（vgets 一律要 ⏎ 才收）。送鍵走 `sendKeyAsUser`，跟自己打字同一條。斷線了就不出（最後一幀常停在提問上，例：登出的「按任意鍵繼續」）；
斷線不伴隨 settle ⇒ `App.onClose` 自己重算一次。

- **只認固定字樣、認不出不出現**：發文種類（bbs.c#do_post「種類：1.… (1-N或不選)」，種類名從畫面讀）、回文對象
  （do_generalboardreply 三句整句比對）、編輯器檔案處理（edit.c#write_file：標題「檔案處理」＋選項列格式＋第 2 列提問；
  R/W/D 暫存檔不放）、看板投票（poll.c 三句整句比對＋`poll_list` 標頭，多個投票的項目從畫面讀、編號要 1..n 連號）、
  是非題（提示結尾 `[y/N]`／`[Y/n]`／`(y/N)`／`(Y/N)？[N]`）、其他一句話的選擇題（表 `FIXED_PROMPTS`：引用原文、轉錄、引言過多、
  未完成的文章、已讀未讀、檢舉、轉寄地址…）。出處逐條在檔頭；要多認一句就加進表，字樣照 upstream 整句抄。
- 共同條件：游標在 PTT 輸入欄上（`isCursorOnInputField`）而且欄位是空的（`term_buf.inputFieldText`）——使用者自己打了一半就不出現。
- **送鍵前用本幀再認一次**（`promptChoicesSig` 要跟面板上那組相同）：context 是上次 settle 算的，提問可能已經換了。
- **讓位看提問在哪**（`anchor`）：提問在下半部 ⇒ 面板高度併進 `setMobileKeysPanelInset`（同按鍵面板，終端機往上排、提問列不被蓋）；
  在上半部（檔案處理在第 2 列）⇒ 不讓位，不然整個往上排會把提問推進 App Bar 後面。按鍵／更多開著時不出現（同時只一個面板）。
  看板投票例外一律不讓位：提問在底部，但要投什麼在最上面的清單，讓位會把清單推進 App Bar 後面（面板標題就是提問）。
- 面板標題就是提問本身：主功能表卡片版面比視窗高時「離開」確認落在折疊線下，看面板就知道在問什麼。
- 守護：`tests/unit/prompt_choices.test.js`（upstream 產的四種畫面＋字樣突變）、`mobile_toolbar.test.jsx`、
  `tests/e2e/offline/mobile_prompt_choices.offline.spec.js`（提問列不被蓋、真 tap 送出的 byte）。
- 疊在文章上的提問（回文對象＝`getdata(b_lines-1)`，不清屏、狀態列不變）：文章好讀接手時看得到提問列，**只因為**叫出它的
  按鍵（y／工具列「回文」）先經 onKeyDown 進 functionMode 鏡像原生。e2e 好讀關／已接手兩種都釘死；不按鍵直接餵提問幀是到不了的狀態。

### 同一個面板的另外兩種（`promptPanelFromBuf`，各自 pref、預設開）

優先序固定「P61 認得的選擇題 > P62 打字欄 > P63 按任意鍵」：游標在不在輸入欄是確定的事實，底列字樣只是字樣
（`screen_dismiss.resolveDismiss` 也是輸入欄優先）。

- **P62 開鍵盤輸入**（pref `mobilePromptKeyboard`，`kind: 'typeInput'`）：游標在輸入欄、又不是 P61 的題目（標題、搜尋、
  選看板、跳到第幾篇、推文內容…；打了一半也還在）。主鈕**一個 byte 都不送**，只 `toggleSoftKeyboard()`（已開就不切）；
  鍵盤開著面板收起。「取消」只在 `emptyAnswerCommits` 為 false 的提問才放（空答案＝不做 ⇒ 送 ^C 安全，同點空白處關框；
  pmore 的「[搜尋]關鍵字」空答案會沿用上次關鍵字 ⇒ 不放）。^C 走 Alt remap（`Alt+c`，同 `TOOLBAR_KEYS.post`）。
- **P63 繼續**（pref `mobileAnyKeyContinue`，`kind: 'anyKey'`）：游標不在輸入欄、底列是 pressanykey／vmsg 橫幅
  （`resolveDismiss` 回 `DISMISS_ANY_KEY`）⇒ 一顆「繼續」送**空白、不補 ⏎**（⏎ 會變成下一個畫面的指令）。
  一律畫在最後一列 ⇒ `anchor: 'bottom'` 讓位。限速通知這類「我們不替使用者按」的畫面也會出現：按的是使用者自己。
  - **P92 文章資訊框**（pref `mobilePostInfoActions`，`kind: 'postInfo'`；底列是「請按任意鍵繼續」或「文章資訊」指令列都算，後者認不出 AID 時不出面板）：P63 的畫面若是列表按 Q 的資訊框
    （`bbs.c#view_postinfo`：框頂「┌」下一列「│ 文章代碼(AID): #… (板名)」，板名不明時由下一列網址補），
    「繼續」前面多「複製網址／複製 AID／分享」三顆。三顆**不送任何 byte**，只讀畫面上的 AID／板名交給
    `deep_link_controller.deliverPostLink`；按下時用本幀再認一次，AID 變了就不做。框頂或「│」不在 ⇒ 只有「繼續」
    （文章內文貼了同樣字樣＋vmsg 底列不會被誤認），突變守護在 `parse_failure_degrade.test.js`。
- 兩者都照 P61 送前用本幀再認一次（sig 含 `action` 與送不送 ⏎）。

### 評分（pref `mobileRating`，預設開；新留言系統）

新留言系統的留言不帶推噓，推／噓要在文章裡按 %，手機沒有這個鍵。
- **入口**：文章「更多」的「評分」（`mobile_toolbar.rate`）與長推文輸入框說明後面的「評分」，兩個都走 `sendRateKey`（本幀再驗一次，只送 %）。
- **只在開放評分的看板**：文章底列分不出來（沒開放的看板也寫「(%)評分」，按了是留言），只有文章列表表頭那一欄叫「推」才是
  （`new_comments.modernListNumber`）⇒ 看到列表時把板名記在 context 的 `ratedBoard`，同一塊板的文章才給。標題列的《板名》被
  看板描述擠掉時先記 `''`，進了文章換成那篇的看板。沒看過列表（認不出）就不給。
- **選單**：`bbs.c#vote_post_prompt` 是 vkey 收一個鍵，不是輸入欄 ⇒ `promptPanelFromBuf` 的 `kind: 'rating'` 送單一個字、不補 ⏎。
  整句比對；禁噓的看板沒有「噓」、從評分明細再評分沒有「評分明細」。⏎ 與空白在這裡都是「推」⇒ 不標預設。「不評了」送 ^C。
- 評完 PTT 停在「已推」這類訊息（P63「繼續」），再回文章列表，都是 PTT 自己的流程。
- 守護：unit `mobile_toolbar`、`prompt_choices`；測試站 `rate_post.spec.js`（真的 mbbsd 從手機評分）。

## 浮動工具「⋯」（`render/merge_buttons.js#createFloatingTools`，桌機＋手機共用）

圖文並排／AI 校正／開燈（文章頁）與 debug 錄製鈕（debug 模式下任何畫面）收在一顆圓鈕裡（攤開的一疊在 reflow 版面會蓋住文章字；
獨立的錄製鈕曾疊在底部工具列上）。**不要再加獨立的 fixed 浮動鈕**，一律進這個面板。
- 展開：桌機純 CSS `@media (hover: hover) .floatTools:hover`；觸控 tap 圓鈕 toggle `data-open`，點了面板裡的工具自動收合。
  桌機點圓鈕釘開的，滑鼠離開也收。電腦版工具列放不下直欄時項目也收在這裡（`docs/desktop-toolbar.md`）。
  一個工具都不用顯示 ⇒ 整個「⋯」不出現（`screen.js#_syncOverlays`）。
- debug 錄製：pref `enableRecordButton`（預設開）→ `App.setDebugMode`（唯一寫入點）→ `view.debugRecordButton` → `enhance.debugRecordButton`；
  錄製狀態真相在 `app.debugRecorder`（`js/debug_record_control.js`），每次 render 經 `enhance.isDebugRecording()` 現問（**不可改回布林快照**：游標底色慢路徑是不換 props 的重畫，快照會把錄製中蓋回灰），點擊走 `enhance.onDebugRecord`（引用穩定）。
  錄製中「⋯」掛 `data-recording`（紅）。「已下載」隱私提示是 React（`components/DebugRecordNotice`，`App.onDebugRecordDownloaded` 訂閱）。
  守護 `debug_record_render.test.js`、`app_debug_mode.test.js`、offline `debug_record`／`mobile_float_tools`。
- 面板 absolute 貼在圓鈕外側（`data-vdir`／`data-hdir` 依圓鈕在視窗哪一半），**圓鈕永遠不動**；與圓鈕的間距用 padding。
  兩者都是為了 hover 不掉。按下工具時面板 `min-width` 釘住（label 點完變短 ⇒ 按鈕縮走 ⇒ 游標落出面板），
  `pointerleave` 才解除，**不可**在 `setOpen(false)` 解除。守護 `float_tools.test.js`。
- 位置 `{right,bottom}` 存 localStorage `pttchrome.floatToolsPos`（`mobile_layout.load/saveFloatPos`，不寫 prefs），可拖曳，
  預設 `FLOAT_TOOLS_DEFAULT_POS`＝在底部工具列上方。
- 疊放：掛在 body，不在 `#mainContainer`（`screen.js#_floatToolsHost`；`#BBSWindow` 自成堆疊環境，留在裡面會被側欄、推文列蓋住）。
  z-index 148：高於文章工具側欄／推文列，低於 App Bar、對話框與手機底部工具列。`bottom` 用 `bottom_stack.keepAboveStackCss`
  讓開底部工具列（含 safe-area／按鍵面板／軟鍵盤）與推文列；手機拖不進 App Bar 底下。守護 `float_tools_stacking.test.js`、`bottom_overlay`／`mobile_bottom_overlay`。
- `data-own-control` ⇒ `pttchrome.jsx#isOwnControlTarget` 把整塊（含面板間隙）當成自己的控制項，不落到邊緣翻頁。
- **手機預設不畫「⋯」，收進「更多」（P76）**：pref `mobileFloatToolsInMore`（預設開）＋`App.mobile` → `enhance.floatToolsInSheet`。
  `_syncOverlays` 照樣算出同一份 `tools`，收進去時不掛「⋯」、存成 `_sheetTools`；MobileToolbar 開「更多」那一刻問
  `view.componentScreen.sheetTools()`，畫在面板最上面的「這篇文章」區（label＝按鈕此刻的字、`run()`＝按那顆按鈕本身，
  效果跟在「⋯」裡點一樣；開關類帶 `aria-pressed`）。清單只有一份 ⇒ 兩邊不會各說各話。關掉開關回到「⋯」。
  **任何畫面都收**（不限文章）：debug 錄製／存下最近 3 分鐘在主選單、列表也要能按，每項帶 `group`
  （`debug`／`article`），面板分「這篇文章」「除錯」兩區。debug 錄製中例外照畫紅色「⋯」，**「更多」也照樣列出**
  （停止錄製要在使用者開始錄製的地方找得到）：`sheetTools()` 只讀字、點擊轉給按鈕本身，按鈕節點住在「⋯」裡。
  暫時不能用的工具照樣列出、反灰（項目帶 `disabled`＋`note`，取自按鈕的 `disabled`／`data-note`，`data-label`＝不含附註的本名）：
  手動錄製中的「存下最近 3 分鐘」＝反灰＋「錄製中無法使用，停止錄製時會一起存下」（背景那卷已 `promote()` 進這次錄製）。
  守護 unit `float_tools_in_sheet.test.js`、offline `mobile_float_tools`（真 tap；「⋯」那幾條明確關掉開關）。
- pref `showMergeCaptionButton`／`showLightsOnButton`（預設 true，增強分頁）→ `enhance.mergeCaptionButton`／`lightsButton`。
  關掉時 `screen.js#update` 還原效果（合併狀態、軌 A）；軌 B（已切純文字）要送鍵，按鈕保留到使用者切回。

**自己做拖曳的浮層**（「⋯」、輸入小幫手 `InputHelperModal`、`MobileSheet` 把手、`ArticleNav`、`ListFastScroll`）共同規則：
只收主鍵（`e.button === 0`，觸控也是 0）；`pointercancel` 也要收尾且**之後不會有 click**；拖到一半元件消失時放開的事件收不到，
要自己清狀態。可以自由擺的那兩個，可用範圍取 `mobile_layout.floatVerticalBounds`（扣掉 App Bar 與底部導覽）。

## 設定頁窄版（`PrefModal.jsx` `PREF_NARROW_QUERY` = max-width 640px）

看視窗寬、不看 App 的 mobile 旗標（桌機拉窄同樣適用）。`fullScreen`＋content class `PrefModal--narrow`；標題移到 Modal header；「全部設回預設值…」移到右欄最底（確認視窗見 `docs/enhanced-addon.md`「設定」）。
**分類清單**（像 Android 系統設定）：不畫橫向分頁列（10 個分頁時後半段一開始看不到），先列 `PREF_CATEGORIES`
（每項＝分類名＋一行說明 `optionsDesc_<分類>`，class `PrefModal--categoryList` 時右欄 `display:none`）；點進去才是該分類的設定，
標題列（Modal title，原本的「設定」）換成「‹ 分類名」，右邊 × 照舊；它與系統返回回清單（在分類裡時經 `registerBack`＝`App.registerSheetDismiss` 登記，返回不送 ←）。
分類頁頁首只有這一條：不另疊返回列、搜尋框只在分類清單畫（左欄整欄收掉）。設定搜尋與指令面板跳轉直接進分類。每次打開都從清單開始。桌機維持左欄分頁。
守護 `pref_modal_narrow.test.jsx`（真版面，CSS 以 `?raw` 注入）、offline-mobile `mobile_float_tools.offline.spec.js`（真 tap＋真 popstate）。

**設定頁開著時的狀態提示**：設定頁蓋住底部工具列，提示再替工具列讓位就是停在畫面中間壓字。ContextMenu 依 `showsSettings`
呼叫 `term_view.setHintDialogCover`：一般提示（含讀取中）先不顯示、已在顯示的收掉；錯誤提示照常但貼到畫面最底
（`status_hint.hintBottomCss`，只讓 safe-area）；關掉設定頁後回到工具列上方。只動顯示、不送鍵。
守護 `status_hint.test.js`、offline-mobile `mobile_settings_hint.offline.spec.js`。

## 測試

- unit：`mobile_layout.test.js`、`float_tools.test.js`、`pref_modal_narrow.test.jsx`、`mobile_toolbar.test.jsx`、`mobile_toolbar.test.js`、`mobile_ctrl.test.js`、`logout_session.test.js`、`comment_card.test.js`、`app_mobile_layout.test.js`、`mobile_surface.test.js`、
  `list_card.test.js`（含兩個 session 的卡片換算；看板列表沒有錄製素材，這是它唯一的守護）；
  reflow 相關另在 `mouse_regions`／`mouse_gating`／`scroll_restore`／`context_menu_items` 各有一組；
  Phase 6–10：`mobile_app_bar.test.js(x)`、`article_meta_card.test.js`、`page_row_top_collapsed.test.js`、`context_sheet.test.jsx`、
  `mobile_busy.test.js`、`ripple.test.js`、`index_html_meta.test.js`、`history_back_guard`（sheet）、`modal_shown_sources`（sheet 登記）、`deep_link_controller`（分享）
- offline e2e：project `offline-mobile`（Pixel 7 模擬，只跑 `offline/mobile_*.spec.js`：換行版面、長按選單、推文卡片與檔頭卡片在
  `mobile_reflow`、列表卡片在 `mobile_list_cards`、底部導覽／按鍵面板／黏滯 Ctrl／進度條在 `mobile_toolbar`、「⋯」與設定頁窄版在 `mobile_float_tools`、
  App Bar 在 `mobile_app_bar`、sheet（遮罩不漏點、返回收 sheet、拖把手、搜尋 sheet）在 `mobile_sheet`；`offline` project 以 testIgnore 排除 mobile_*）。
  手機的長按／右鍵選單是 `[data-sheet="context"]`（項目 `[data-cmenu=<key>]`），**不是** `.DropdownMenu`；Drawer 內容非同步掛上、
  有 slide-up 動畫 ⇒ 先 `toBeVisible` 再 `waitRectStable` 才量座標。已併入
  `yarn test:e2e:offline`。**視窗高壓到 390px**：錄製檔全是 24 列，Pixel 7 原生高度會給 52 列、
  重放湊不成完整一屏；390 ⇒ 24 列。
- 真 Android Chrome（模擬器）：`tests/e2e/android/mobile_input.android.spec.js`（真 tap 不彈鍵盤、⌨ 後的版面、
  返回鍵收鍵盤／送 ←）與 `select_mode`，跑法見 `docs/android-e2e.md`。
- Windows 本機跑 `offline-mobile` 會用到 local 細明體，小字級下半形字寬被 hinting 取整（實測 5.0 vs
  chw 4.952）；Android／CI Linux 沒有細明體，走內建 webfont `SymMingLiu`（精確 0.5em）。量座標的斷言
  以欄數 × 誤差估容差，別因本機多幾 px 就改產品。
- 真機：`yarn start --host`，手機開 `http://<電腦區網 IP>:8080`（dev 預設站台跟著頁面 host，見 `docs/run-local.md`）。

## 已修的手機專屬 bug

- **列表 PgUp／PgDn 卡住**：非整數 DPR 下列高是小數（Pixel 7：26/2.625），`scrollTop` 被瀏覽器
  量化後讀回來略小於 `pos*rowH` ⇒ `list_scroll.topPosFromScrollTop` 的 floor 少算一列。容差改為像素單位
  `SCROLL_QUANT_EPS`。手機的列表現在是卡片（高＝2×15.619px，同樣是小數），守護在
  `mobile_list_cards.offline.spec.js` 的 PgUp／PgDn 那條（`easy-reading-list` 是 80 欄格線的斷言，只在桌機跑）。
- 已知未修：瀏覽器實際排版的列距是 LayoutUnit（Chrome 1/64px）量化後的值（實測 `chh` 9.90476 → 列距
  9.90625），列表捲動數學用的仍是 `chh` ⇒ 每列累積 ~0.0015px 誤差（300 列 < 0.5px，在容差內）。

## 畫面類型（surface，Phase 3–4 共用）

- `term_view.mobileSurface` ∈ `grid`／`article`／`list`／`menu`，推導＝**這一幀畫的是什麼**（`_frameSurface`）：
  好讀長頁（`!_gridRender`）＝ article、列表好讀視窗（`_renderScreenLines` 帶 `listScroll`）＝ list，
  選單（`buf.isMenuScreen()`，主功能表與子選單）＝ menu，其餘（functionMode 原生鏡像、空頁防黑、原生列表…）＝ grid。不看好讀旗標。
- 對帳點 `term_view._syncMobileSurface`（`_renderScreenLines` 開頭，**render 之前**：forceWidth 與列表視口
  高度取當下 chh，同一幀就畫對）→ `App._applyMobileGeometry(surface)`（唯一套幾何點；resizer 不帶參數
  ＝沿用上一幀的）→ `view.setMobileSurface`（旗標 `reflow`／`listCards` ＋ `.main` 的 class）＋ `fixedResize`。
- 幾何 `mobileTermGeometry({ surface })`：article／list 的 chh ＝ min(`MOBILE_ROW_FONT_PX`, 塞滿高) 對齊裝置
  像素、`mainWidth` ＝視窗寬（`view.reflowWidth` → `setTermFontSize`）。**rows 與 surface 無關 ⇒ 不重送
  NAWS**。`.main` 高仍是 `chh*rows+10`（`_scrollBy` 下界 LOCKED）。
- 列表視口高度：呼叫端只給 `listScroll.viewportRows`，px 由 `_renderScreenLines` 在對帳**之後**換算。

## Phase 3：好讀文章換行版面（`term_view.reflow`）

- CSS `.main.mobileReflow #mainContainer span[type="bbsrow"]`：`pre-wrap` ＋ `overflow-wrap: anywhere`
  （ID 選擇器壓過 `#mainContainer > span` 與合併塊的 `pre`）；`.easyReadingImg` 上限改 100%。不宣告 `user-select`。
- 閱讀位置：`view.currentLineIndex()`（AID 回跳／deep link 記錄）與 `view.pageRowTop(row)`
  （`nextScrollRestoreStep` 的 `targetTop`）在 reflow 下量 `srow` 節點，格線版面維持 `scrollTop/chh`。
- 滑鼠：`resolveMouseRegion({ reflow })` 對 pageState 3 早退 NONE（左側退出帶、邊緣翻頁全關），
  `resolveMouseGates({ reflow })` 關 `clickRange`／`edgePaging`（推文者高亮退回整列可點）。
  元素層（連結、圖片、`a.fnKey`、合併按鈕）不受影響。右鍵選單的推文者黑名單在 reflow 下整列都算 id 區。
- 已知接受：ANSI 圖／表格換行後會散（使用者定案）；`#easyReadingLastRow`（footer overlay）只改寬度不換行，超出視窗寬的部分被裁。

## 長按選單與選取模式（觸控 contextmenu）

Chromium 長按**先選字、後發 contextmenu** ⇒ 事件到時選取必不為空。`context_menu_items.menuTargetFlags`
的 `touchLongPress`（`isTouchContextMenu`：`pointerType === 'touch'`，退回 `sourceCapabilities.firesTouchEvents`）
讓 `normalEnabled` 不看選取（黑名單／前已讀後未讀／貼上照出）。

使用者定案：長按的兩種用途用工具列「更多 → 選取模式」開關切，**預設關**（Android App 開著「長按選字」時，好讀文章與列表卡片不列這一項，見下一節）。狀態 `App.mobileSelectMode`（runtime、不存，
唯一寫入點 `setMobileSelectMode`，body class `mobileSelectMode`，非手機恆關）。
- 關：開我們的選單，並 `removeAllRanges()`（`shouldClearTouchSelection`）⇒ 不留原生選取把手，複製類項目不出現。
  對象（黑名單／前已讀後未讀）仍是長按位置，與桌機右鍵同一條路徑。CSS 另加 `-webkit-touch-callout: none`。
  - **清之前先記下長按選到的詞**（`longPressWord`）當快速搜尋的關鍵字（`quick_search.quickSearchQueryFor`）：
    不記的話快速搜尋只看「現在有沒有選取」⇒ 手機永遠叫不出來。長按選詞是瀏覽器斷詞（中文 ICU 字典、數字整串）。
  - **複製推文**：長按推文卡片給「複製這則推文」（合併塊另給「複製整段推文」），文字由
    `render/comment_card.commentCardCopyText` 直接讀卡片（每則一個 bbsline；新格式留言按在哪一列都給整則）。理由：內容從卡片左緣起、第一個字貼著
    螢幕邊，選取把手拉不過去（還跟系統邊緣返回手勢搶）；推文右移會讓一行放不下，不採用。出現條件＝預覽算得出來，
    不看連結／選取旗標（`context_menu_items` 的 `copyComment`／`copyCommentAll`）。桌機沒有卡片 ⇒ 不出現。
  **不用 `user-select: none` 擋選字**（終端機祖先禁用，`css_user_select.test.js`）。
- 開：`contextMenuDisposition({mobile, selectMode})` 回 `'native'`（排在 swallow 之後）⇒ 不 preventDefault，
  Chrome 原生選取把手＋複製工具列。關掉時順手清選取。
  **只看模式、不看事件來源**：Android Chrome 拖完選取把手放手會再補發一次 contextmenu
  （`RenderWidgetHostViewAndroid::ShowContextMenuAtTouchHandle` → Blink `EventHandler::ShowNonLocatedContextMenu`），
  事件是 `pointerType:'mouse'`、`pointerId:1`、`firesTouchEvents:false`，沒有觸控標記。舊規則「觸控＋選取模式」
  讓那次開出我們的選單、原生複製工具列被吃掉。代價：手機版面接滑鼠、選取模式開時右鍵也走原生（使用者自己開的模式，接受）。
  選取模式關的路徑不受影響：長按後已清選取 ⇒ 沒有把手 ⇒ 不會有那次補發。
- 守護：unit `context_menu_disposition.test.js`；offline e2e `mobile_reflow`「長按選單」describe：
  - 補發那次用**真的 ContextMenu 鍵**（CDP `Input.dispatchKeyEvent`，vk 93）當替身：桌機的 ContextMenu 鍵走同一個
    `ShowNonLocatedContextMenu`，事件形狀相同（實測 `mouse|1|false`）。
  - 滑鼠右鍵＋有選取走 `page.mouse.click(..., { button: 'right' })`。
  - 觸控長按**仍是手捏** `PointerEvent('contextmenu', { pointerType: 'touch' })`：CDP 觸控長按
    （`Input.synthesizeTapGesture` duration 900／`dispatchTouchEvent` 按住 1.2s）在桌機 Chromium
    （headless shell、new headless、headed 皆然，Pixel 7 模擬）只產生 pointerdown/up、**不發 contextmenu**
    （CONFIRMED，Windows 本機）⇒ 拿它斷言「選單 0 個」是假陽性。
  - 真長按序列＋拖把手＋原生 Copy 工具列：Android 模擬器 e2e `tests/e2e/android/select_mode.android.spec.js`
    （`yarn test:e2e:android`，`docs/android-e2e.md`）。補發事件形狀在真 Android Chrome 上 CONFIRMED，替身前提成立。

### App 長按選字（`native_select.js`，pref `appLongPressSelect`，預設開）

Android App 裡長按**好讀文章的字（內文、推文）**直接是系統選字，不用先開選取模式；快速搜尋放在系統的選字列上（`docs/android-app.md`「選字列」）。
選取、把手、複製、分享都是系統的，我們只決定放不放行，不模擬。
- **有沒有作用看 App**：`androidCanSelectMenu()`（App 宣告 `selectMenu`）。舊版 App、手機瀏覽器維持上一節的樣子；開關關掉也是。
- 哪裡放行：`articleTextRegion` 看手指下是內文（`body`）、推文的字（`comment`）推文卡片的標頭（`commentHead`：帳號、樓號、時間）還是文章檔頭的作者列（`author`，長按開選單），
  連結、按鈕、圖片、列表、選單都不是文章文字；`SELECT_REGIONS` 列出長按直接選字的區塊（`body`、`comment`）。空白處沒選到字 ⇒ 照舊。
- **推文的選單**：長按標頭那一行直接開；長按字則在選字列的「複製」後面多一顆「這則推文」，按了清掉選取、開同一個選單
  （`App.openContextMenuAt`），對象是選取起點那一則（合併塊＝那一行）。只有整段選取都在推文裡才放（`selectedComment`）。
  手指一按下（`pointerdown`）就先推給原生，等選到字才推，那一顆會晚一步跳出來。
- **「更多」的選取模式**：不用它也選得到字的畫面就不列（`selectModeHidden`：好讀文章、有「選取文字」的列表卡片）。選單、信箱、
  終端機原樣的畫面長按仍開我們的選單，拿掉就完全不能選字 ⇒ 留著；模式正開著時也留著，才關得掉。
- 拖完把手補發的那次 contextmenu（不是觸控）只要還有選取就放行，不看落在哪裡（把手可以拖進推文）。我們自己開選單會先清掉選取，
  所以那時還在的選取一定是系統選字留下的。代價同選取模式：App 接滑鼠時，有選取的右鍵走系統的。
- 長按選到字之後手指不放直接拖＝一口氣選範圍。那一刻起觸控歸系統，網頁收到 `touchcancel` ⇒ 不會變成下拉重整／上拉下一篇。
- 複製：系統選字列的「複製」會發 `copy` 事件，手機版面在那裡改寫剪貼簿（`quote_fold.systemCopyText`），去掉每行後面補滿 80 欄的空白；
  選取模式一樣受惠。系統的「分享」不發事件，由原生在開分享面板前收乾淨（`docs/android-app.md`「選字列」）。
- 選到的字的顏色在 `main.css` `::selection`（Android 預設是藍底配深灰字，看不清楚）。
- 守護：unit `native_select.test.js`；Android 模擬器 e2e `native_select.android.spec.js`。

### 選取文字頁（P81，`select_text_page.js`、`components/SelectTextPage`）

終端機 80 欄塞滿螢幕寬，每行第一個字貼著左緣：選取模式下把手只剩半個在畫面上、往左拉會觸發系統返回。
選取文字頁把**畫面那一份 lines**（`view._renderedLines`：好讀累積頁 `buf.pageLines` 或唯讀頁 `_staticRows`，
其他畫面不給入口）轉成留邊 20px、自動換行的純文字，選取完全交給系統。入口：好讀文章「更多」（開在畫面上方
1/3 那一列）、長按選單（開在長按的那一列，`data-row`）、列表卡片（文章、看板）的長按選單（只放那張卡片的標題與作者、
板名與敘述，`listCardLines`；信件卡片沒有）。畫面上被藏的列（黑名單、篩選收起）照
ScreenController 上一幀的標註也不放。頁面是 body 底下的 portal ⇒ 不在 `#BBSWindow`，長按不會開我們的選單。
開關 `mobileSelectTextPage`（預設開）。一個 byte 都不送。守護 `tests/unit/select_text_page.test.js`、
offline e2e `mobile_select_text.offline.spec.js`（長按以真右鍵代替，理由同上）。

## 一鍵登出（`logout_session.js`）

**不可以 `conn.close()`**：server 端 utmp 不會當下清掉，帳號卡在線上。走 PTT 正常流程，server 自己關線。
- pttbbs：`menu.c:1354` Goodbye（level 0、主選單唯一 G）；`menu.c:566-581` 主選單上 ← 只移游標到 G；
  `xyz.c:59-85` `getdata` 確認「您確定要離開…(Y/N)？[N]」（LCECHO，要 `y\r`）→ `vmsg` 停留時間（未認證：
  「帳號尚未通過認證。」，2026-12-20 前是「尚未完成註冊程序。」；流程只認 pressanykey、不比字串）→ 任意鍵 → `u_exit`（`mbbsd.c:187-209`）close fd。
- 序列（CommandQueue，一次一鍵、內容確認）：逃回主選單（每步 `resolveDismiss`：輸入欄 ^C／pressanykey 空白，
  否則 ←；畫面沒變、超過 `MAX_ESCAPE_STEPS`，或底列是信箱超過上限的 vmsg（`mail_list.isMailboxOverLimitNotice`；
  `menu.c#menu_cmd_left` 超額時郵件選單的 ← 不離開，AID 跳文的退出同一條）就停手並說明）→ `G\r`（expect 確認列＋游標在輸入欄）→ `y\r`（expect
  pressanykey）→ 空白（`probe:false`；再遇 pressanykey 最多補 `MAX_FINAL_KEYS` 次）。認不出的畫面一律停手、不盲送。
- 前置同 `aid_navigation._begin`（autoLogin.stop、好讀 functionMode、兩個列表 session beginExternalNavigation）；
  `serialized_op_gate` 期間吞使用者鍵。完成判定：`App.onClose` → `logout.onConnectionClosed()` 為真 ⇒
  `ConnectionAlert loggedOut`（藍色「已登出」＋重新連線，不跑連線失敗診斷）。「登出中…」在關線那一刻收掉，不疊在它上面。
- 確認 UI（`components/LogoutConfirm`，類 Android 關機選單）：按「更多」的登出先收 sheet，再蓋全螢幕遮罩＋中間大按鈕。
  點空白處／系統返回（`registerSheetDismiss`）＝取消；「登出」＝只登出；「登出並關閉 App」只在 APK 宣告
  `quitApp` 時出現（`android_bridge.js#androidCanQuit`），登出成功（server 關線）後關 App，失敗不關
  （流程見 `docs/android-app.md`「登出並關閉 App」）。開著＝modal（具名來源 `logoutConfirm`）。不設自動收回：
  全螢幕＋點空白取消已經防誤觸。
- 守護：unit `logout_session.test.js`（byte 序列＋停手條件＋quitApp 旗標）、`mobile_toolbar.test.jsx`「登出確認」、
  `logout_quit_app.test.js`；offline e2e `mobile_toolbar`。live e2e 不跑（會斷掉共用登入 session）。

## 推文卡片（`render/comment_card.js`）

換行版面下推文列原樣 pre-wrap ⇒ 時間前的補位空白先折行，時間跑到下一行左邊。
- 旗標 `enhance.commentCards` ＝ `term_view.reflow && stableRows`（寫在 `_renderScreenLines` 的 base 物件，
  不可寫進凍結的 `STABLE_ROWS`），進 `annotationsKey`。桌機 golden 不經過。
- 切換點兩處：`screen.js#_renderRow`（單列）與 `_buildRowNode` 的 `mergeCommentRun`（合併塊不經 `_renderRow`）。
  區段來自 `comment_merge.commentContentCells`／`buildMergedCommentChars` 的 `tailStart`／`timeStart`；
  認不出推文形狀 ⇒ 退回 buildRow。
- 版型兩段（使用者定案：作者與推文分開，推文吃滿寬、合併推文看得出同一人；配色照 PTT 原色）：
  `.commentCardHead`（flex 一行：`推/噓/→`・id（原PO `.commentByAuthor`，太長省略號）・`.floorBadge[data-floor]`・
  `.commentCardMeta`（IP＋時間，`margin-left:auto` 靠右、全字級不淡化））→ `.commentCardText`（block 滿寬；以原欄號餵
  LinkSegmentBuilder，連結／AID／預覽照舊）。不畫冒號。
  builder 的 div 與空預覽 div 在卡片內收成行內；合併塊第二則起以 `div:empty + bbsline::before` 換行。
  合併塊每則標時間（P82，pref `mergedCommentEachTime`）：標頭的 IP／時間改用**第一則**的，第二則起每行行首插
  `span.commentCardLineTime[data-time]`（float right，字畫在 `::before` ⇒ 複製推文不夾時間），內容跳過各則段尾
  （`mergeCommentRun.lineTails`）。
  內容暗黃 `.q3` 在卡片內提亮為 `#990`（＝網頁版 `.f3`），`:not()` 讓出上班模式／游標列加亮。
- 契約：外層 `span[type=bbsrow][srow][data-pusher][data-pusher-col]`（`.commentSpacing` 直接子選擇器、長按黑名單），
  標頭與內容每行都是 `[data-type=bbsline][data-row]`。
- 守護：unit `comment_card.test.js`；offline e2e `mobile_reflow`「手機推文卡片」。
- **新格式推文**（P60，pref `mobileModernCommentCards` → `enhance.modernCommentCards`，進 `annotationsKey`）：兩代都吃
  （87c3a1f3 之後「id: 內容 …… meta [N]」＋縮到內容欄的續行；之前「[N] id … creation」＋「│」內容列）。
  一則跨多列、每列仍是自己的 bbsrow（列獨立）：標頭列 `.modernCommentCard`（id・`#N`・已編輯 …… IP 月/日 時間，年份不畫）
  ＋內容；續行 `.commentCardCont`（只有內容，從 annotation 的 `modernBodyCol` 讀——`annotateModernComment` 對每條續行都回
  `{ modernBody, modernBodyCol }`，桌機不用它）。分隔線畫在標頭卡片**上緣**（續行不知道自己是不是最後一列）。
  續行也帶 `data-pusher`（點選高亮、長按選單跟標頭列一樣）＋`data-pusher-cont`（帳號的寫法；推文間距不算它）＋
  `data-pusher-floor`（「回覆」填 `>>樓號`）；annotation 只給 `pusher`／`pusherCont`／`seq`，**不給 `userid`**（那是「一則的第一列」）。
  刪除／隱藏的內容 `.commentCardDeleted` 灰色。守護：unit `ptt_src_screens`「P60 手機推文卡片」（upstream 產的兩代畫面）。
- id 標示（原PO `.commentByAuthor` 青／我 `.commentBySelf` 綠／關注 `.commentByFollow` 橘，桌機同一組 class）：字換色＋同色淡底
  （P60：深藍底看不出來）；上班模式與游標列加亮的特異度較高，照舊由它們決定。

### 段落接回一段
- pref `mobileJoinParagraphs`（預設開）→ `enhance.joinParagraphs`（進 `annotationsKey`），只在 `commentCards`。內文與新格式長留言都接。規則、不接清單、畫法：`docs/article-paragraphs.md`。

### 折行時保留縮排（P86）
- pref `mobileHangIndent`（預設開）→ `enhance.hangIndent`（進 `annotationsKey`），只在 `commentCards`（換行版面的好讀長頁）有作用。
- `screen.js#_renderRow` 走到 buildRow 的內文列：`hang_indent.hangIndentOf(rowToText)` 數行首半形／全形空白，`applyHangIndent`
  寫 `.hangIndent`＋`--hangHalf`／`--hangFull`。CSS：列 `padding-left`＝半形×`1ch`＋全形×`1em`，內層 div（行盒所在）負 `text-indent`，
  更裡層歸零（text-indent 會繼承到 `.wpadding` inline-block）。文字不動 ⇒ 複製不變。
- 縮排只給文字：bbsline 後面的預覽 div／`.fixedUrlLine`（`> div > div`）用負 margin 拉回列左緣，圖片照舊滿寬；
  圖文並排的說明欄（`.mergedCaptionCol`）不縮。
- 不套：行首沒空白、整列空白、超過 `HANG_MAX_CELLS`（20 格，置中標題／ANSI 圖）。推文、檔頭、合併塊走各自分支不經這裡。
- 守護：unit `hang_indent.test.js`（真 main.css 量續行左緣）。

### 文章左右留白
- pref `mobileArticleSidePadding`（預設開）→ `App.onPrefChange` 切 `body.mobileArticleSidePad`，純 CSS（main.css），只在 `.main.mobileReflow`。
  `#mainContainer` 兩側 `padding-inline: 14px`（padding 不是文字，選取／複製不變；與 hangIndent 的列 padding 不衝突）。
- **承重條件：原本一行的推文不可以因為留白變成兩行。** 預設字級 16px、412px 寬的手機約 51 格，舊格式推文內容上限 58 格
  （`long_push.js#pushMaxBytes`）⇒ 48～51 格的推文剛好一行，固定縮 14px 就會折行。所以推文卡片用負 margin 退回留白，只留
  `clamp(0, (螢幕寬 − 最長一行推文) / 2, 14px)`：最長一行＝33em（58 格＋合併推文行右「時:分」），新格式推文 40em。
  結果：預設字級的手機推文卡片照舊滿寬，小字級／寬螢幕才跟著內縮。
- 守護：unit `mobile_side_padding_css.test.js`（各寬×字級開關前後每張卡片行數相同）、offline e2e `mobile_side_padding`。

### 內文行距
- pref `mobileArticleLineHeight`（預設開）→ `App.onPrefChange` 切 `body.mobileArticleLineHeight`，純 CSS（main.css），只在 `.main.mobileReflow`。
- 列分類在 `js/line_spacing.js`，`render/screen.js` 只對內文列標（推文／檔頭卡片、合併塊不經過）；分類與 pref 無關、只看該列自己 ⇒ 不進 annotationsKey、dirty-row patch 照舊。
  - `.lineSpaced`（一般與空白列）→ `line-height: round(1.6em, 1px)`（整數像素，理由同「推文區塊行距」第 4 點）。
  - `.lineTight`（任一格有背景色，或有框線／方塊／◢◣◤◥）→ 維持 1.0：行距加大會在色塊間拉出橫縫、框線斷開。
  - `.lineBlank` 夾在兩列 `.lineTight` 之間（CSS `:has(+ …)`）→ 也維持 1.0，ANSI 圖中間的黑列不被拉高。跨分塊邊界不比對（少見，退化成加大）。
- 只改行高、寬度不變 ⇒ 每列折行數不變；長頁分塊估計高度改 `auto 160lh`（100 列 × 1.6）。
- 守護：unit `mobile_line_height_css.test.js`、offline e2e `mobile_line_height`。

### 文末補白收起
- 成因：文章短於一頁／末頁時 pmore 把 EOF 之後的列清成空白，`pageLines` 照收 ⇒ 推文區下方一大塊空白。
- `computeAnnotations`（PAGE_READING、`commentCards`）把「最後一列非空白之後」的空白列標 `trailingBlank`（只寫 result、每幀新物件）；
  `screen.js#_renderRow` 收成 `buildCollapsedRow(row,'articleTrailingBlankRow')`。內文中間空白不動；長出新內容 ⇒ 標註參考變 ⇒ 放回。
- 守護：unit `article_trailing_blank.test.js`。

## Phase 4：列表卡片（`term_view.listCards`）

- 只換 body 列：`render/screen.js#_renderRow` 在 `enhance.listCards`（＝ `'article'`／`'board'`，由
  `listScroll.kind` 帶）且列在 `[bodyStart, lines.length-1)` 時改走 `render/list_card.js#buildListCard`；
  header（`[0,bodyStart)`）與 footer（末列）收起（Phase 8，`render/collapsed_row.js`）。
  `listCards` 進 `annotationsKey`（同一批列物件切換卡片模式要整批重建）。
- 版型（欄位按 **cell** 切，出處見 `list_card.js` 檔頭；`CARD_LAYOUT` 每行 lead｜main｜end 三段 flex）：
  文章列表＝推文數 [9,11)｜標題 [29,80)／標記 [7,9)｜作者 [17,29)｜序號・日期（靠右）；看板列表＝未讀 [8,10)｜板名・類別
  ｜人氣／◎敘述｜板主・序號。lead 左欄兩行同寬上下對齊（推文數加粗）。顏色全照原列（使用者定案：桌機／手機同 PTT 原色）。
- **卡片固定高 3em（`LIST_CARD_ROWS`=3 × chh）是承重條件**：`list_scroll.js` 的位置↔scrollTop 是純乘除。
  兩行內容（`LIST_CARD_LINES`=2，標題行 1.3em＋次行 1.1em）＋卡片間距＝border-box 固定高內的 `padding-block`；分隔線用 inset
  box-shadow；不可 border／margin（加在固定高之外）。CSS 高度與常數一致由 `list_card_css.test.js` 守。
  次行（`.listCardMeta`）只縮字 0.8em、**不自帶 opacity**（會與已讀低亮疊乘，同支測試守）。兩個 session 的 `_rowHeight()` ＝
  `chh × listRowSpan(listCards)`；`_pageRows()`（PgUp/PgDn 一次翻幾筆）＝ `mobile_layout.listFillRows`；
  `_bodyRows()` 仍是 server 的 p_lines（抓頁單位），**不可**跟著換。
- **短清單補白筆數＝`listFillRows`（一屏放得下的筆數），不是 bodyRows**：`term_view.build{,Board}ListWindowLines` 的補列與
  session `_maxScrollTop`／`applyScrollAfterRender` 傳給 `maxScrollTopFor` 的 `bodyRows` 同源。照 bodyRows 補，卡片 43×3 列
  ≫ 視口 47 列 ⇒ 清單下方一大塊捲得到的空白。組視窗跑在 `_syncMobileSurface` 對帳之前 ⇒ 卡片旗標取 `_listCardsThisFrame()`
  （＝是否手機），不讀上一幀的 `listCards`。守護 `list_card.test.js`、`board_list_accumulate.test.js`。
- **不滿一頁的空白卡片（P85，pref `mobileListEndHint`，預設開）**：整列空白（`list_card.isBlankListRow`，PTT 補的空列
  或上面的補白列）的卡片帶 `data-list-blank`（值＝提示字），CSS 拿掉分隔線，**緊接在有內容的卡片後**那一張用 `::after`
  寫「沒有更多了」（absolute 疊在卡片裡，固定高不變、不會被複製）。「第一張」交給 CSS 相鄰選擇器，每列只看自己 ⇒
  dirty-row 逐列 patch 的前提不破；`listCardEndHint` 進 `annotationsKey`。守護 `list_end_hint.test.js`、
  `mobile_list_end_hint.offline.spec.js`。
- **視口幾何單一真相源 `mobile_layout.listViewportGeometry({rows, headerRows, cards})`**：桌機＝header 下 `rows-4` 列；
  卡片＝`bodyTopRows:0`、`viewportRows: rows`（header／footer 收起）。消費端三處必須同源：`term_view._renderScreenLines`
  的 `listScroll.viewportPx`（對帳**之後**算）、`App.clientToPos`、兩個 session 的 `_pageRows()`。
- **採用原生落點（進板 `_seedAnchors`／回 buffer `_resumeBuffer`／看板列表 `_adoptLanding`）**：錨＝原生頁頂端
  只在桌機成立（一屏＝一頁）；卡片一屏只放 `_pageRows()` 筆 ⇒ 落點後第一次 `applyScrollAfterRender` 用
  `list_scroll.landingTopPos` 把原生頁底貼齊視口底、但游標不得出頂端（`_landingFit`／`_landingLastNum`，一次性；
  待還原閱讀進度 `_pendingViewport` 優先）。在 apply 才算是因為 seed 當下 `listCards` 可能還沒對帳。守護 `list_session.test.js`／`board_list_session.test.js`「手機卡片：採用原生落點」。
- 契約保留：`span[type=bbsrow][srow]`、`data-list-author/-title`、`.listCardBody[data-type=bbsline][data-row]`
  （游標底色的 class 下在這裡 ⇒ 整張卡片上色）。
- 點擊：`App.clientToPos` 的 body 列號除數換成卡片高（`listRowSpan`）；`App.mouse_click` 在 listCards 下
  不做退出帶／邊緣翻頁，點卡片本體＝ `onMouseClick(row, LIST_TITLE_COL_START)`（走 session 的列點擊開文
  合約）；**整張卡片都點得到，含上下間距**（`mobile_layout.isListCardTarget`）：間距佔卡片高的 1/5，只認本體的話
  每五下 tap 就有一下落空（底色移過去、文章沒開；debug 錄製留痕 `listTap` outcome `not-card`、target `listCard`），
  原生 App 的清單整列都點得到。間距在卡片固定高之內 ⇒ `clientToPos` 的列號換算落在同一張。視口外的 `.main` 留白
  （footer 收起後）不算、不落回列號換算；`clientToPos` 的 footer 分支在 listCards 下關閉。`term_view.listEdgeRegion`／`onListMouseMove` 同樣關掉以 col 判斷的部分。退出用按鍵面板的 ←。
- **卡片的游標底色變動只搬 class、不准重畫**（`render/screen.js#setCursorHighlight`：listCards 下一律走快路徑，
  **含「從沒有底色到有底色」**——NO_HIGHLIGHT 的 col 是 0、卡片底色的 col 是可點起始欄，只比 col 會漏掉這一下；
  卡片本體不吃 col，`_toggleRowClass` 在卡片只掛 `.listCardBody`，與重畫的 DOM 一致）。理由：tap 的相容事件是
  mousemove→mousedown→mouseup→click，Chromium 的 click 只發給 mousedown／mouseup 期間還在 DOM 上的節點；
  mousemove 沒追到 hover 時（例：畫面有選取）改由 `App.mouse_up` 搬底色 ⇒ 重畫換掉手指下的卡片 ⇒ click 不發
  （症狀：底色移過去了卻沒開文，再點一次才開）。守護 `list_card.test.js`（比節點身分，`toEqual` 只比結構會放過）、
  `mobile_list_cards`「畫面上有選取時 tap 卡片」「畫面沒有底色＋有選取時 tap 卡片」。
- **觸控連點的第二下落在卡片上不准選字**（`mobile_layout.isTouchCardMultiTap`，`App.mouse_down` 依同一下 pointerdown 的
  pointerType 判斷後 preventDefault）：連點同一張卡片（或先點一張、馬上補點）⇒ 第二下是 `detail=2`，
  瀏覽器預設選字 ⇒ mouseup 把字複製進剪貼簿、`mouse_click` 看到選取不處理 ⇒ 再點一次才開。主功能表／信箱大按鈕同理。
  只擋觸控：滑鼠雙擊選字是原生行為（`docs/enhanced-addon.md` 踩坑 A）。守護 `list_card.test.js`、`mobile_list_cards`「觸控連點」「tap 卡片上／下方間距」。
- **開啟中回饋**（P45）：開文交易一開始（`ListSession._beginOpen`／`_beginOpenPinned`）游標那張卡片
  （`onMouseClick` 先把選取移過去）就掛 `listCardOpening`（藍底＋標題行右側小轉圈），不必等 PTT 回文章畫面。
  走游標底色同一條管線（`cursor_highlight.withListOpening` → `term_view.applyCursorHighlight`）⇒ 只搬 class、
  不重畫手指下的卡片。交易的每個出口都會 `_setLoading(false)`，開啟中跟著收。只在卡片模式，跟「讀取中…」
  同一個開關（`showStatusHints`）；一個 byte 都不多送。守護 `list_card_opening.test.js`、`mobile_list_cards`「開啟中」。
  列表忙時點的那一下（P47）排隊中，標的是**被點的那張**而不是游標那張（見 `docs/easy-reading-list.md`「忙時點的那一下」）。
- **tap 留痕**：debug 錄製中，卡片模式的每一下 tap 在 `App.mouse_click` 記 `listTap`（outcome＝card／not-card／
  selection／modal／aid-navigation），session 忙碌吞掉時記 `listSession.clickBusy`。「點了沒開文」再出現時，
  錄製檔用 `yarn debug:screens` 看那一下的 outcome 就知道擋在哪一層。
- 長按選單的黑名單在 listCards 下**不分區域**：整張卡片＝同一組，作者與標題選項一起給
  （`context_menu_items.listBlacklistTargets`；依落點分段時作者那一小段手指按不中，選項全不出現）；「前已讀後
  未讀」用 `clientToPos` 的列號（已是卡片座標）。
- 手機字級＝pref `mobileFontSize`（預設 16，與桌機 `fontSize` 分開；設定頁「手機字級」下拉 12～28 偶數）。
  `mobileTermGeometry({ fontPx })` 用它取代 `MOBILE_ROW_FONT_PX` 算 rows 與 article／list 的 chh；
  `normalizeMobileFontPx` 把同步來的怪值夾回範圍、奇數進位成偶數（同 `calcTermSize`）。只有改這個設定那一下
  會重送 NAWS（`onPrefChange` 值沒變就不重套）；選單大按鈕（`MENU_CARD_PX`）寫死 px，不跟它走。

## Phase 5：選單大按鈕（`term_view.menuCards`）

- 判定：`menu_items.isMenuScreen`＝pageState 1、標題不是 `看板列表`／`分類看板`，且（標題 `MAIN_MENU` 或末列
  `string_util.parseListRow`＝`menu.c#show_status_bar` 的指紋，新舊格式都吃，與 setPageState 判子選單同一支）
  ⇒ 主功能表與所有 domenu 子選單（個人設定、私人信件、聊天、系統資訊、娛樂、名單…含巢狀）一致。
  分類看板根目錄也用 show_status，靠標題排除。選單項＝`parseMenuItemRow`（列文字形狀，快捷鍵可為數字如 `(2)FA`，
  依據 `mbbsd/menu.c#menu_renderer`／`stuff.c#cursor_show`，見檔頭）。
  同一組判定也讓桌機的 ANSI 圖區不可點、不上底色（`mouse_regions` case 1 的 `menuScreen && !menuItemRow`）。
- 幾何同 grid（chh 塞滿寬、rows 不變、不重送 NAWS）。`setTermFontSize` 在 menuCards 下改用
  `mobile_layout.mobileMenuLayout`：`.main` 撐到可視高（扣 inset）貼頂；不夠高退回格線規則，超出由 `.main` 捲動。
- 渲染：`render/screen.js#_renderRow` 在 `enhance.menuCards`（進 `annotationsKey`）時，選單項 →
  `render/menu_card.js#buildMenuCard`（高 `MENU_CARD_PX`=44、字級 16px，寫死 px 不跟 chh；CSS 一致由
  `menu_card.test.js` 守）；整列空白 → `buildMenuBlankRow`；第 0 列（標題）與末列（`show_status_bar`）→
  `buildCollapsedRow`（Phase 8；末列是 prompt 時 `isMenuScreen` 不成立，收不到它）。
  兩者都只看該列自己 ⇒ dirty-row patch 的列獨立前提不破。按鈕文字**不走 LinkSegmentBuilder**（`.wpadding`
  被 `fixedResize` 改成 chh 寬會疊字）。`#cursor` 在 `.main.mobileMenu` 下隱藏（row×chh 座標對不上）。
- 點擊：`App.mouse_click` 在 `view.menuCards` 下以 DOM 目標取列（`mobile_layout.menuCardTargetRow`，
  `data-menu-row`），走 `App._sendRowEnter`（與 ACT_ENTER 同一份「↑↓ × delta ＋ \r」）；按鈕外什麼都不送。
  `resolveMouseRegion({ menuCards })` 早退 NONE（觸控 tap 的相容 mousemove 不在錯的按鈕上底色）。
- 守護：unit `menu_items`／`menu_card`／`main_menu_mouse`／`mouse_regions`；offline e2e `main_menu`（桌機 hover／點擊）、
  `mobile_main_menu`（按鈕高、真 tap 送鍵）。素材是合成畫面 `tests/e2e/helpers/main_menu.js`。
- **動態看板收成一列（P87）**：pref `mobileMenuBannerCollapse`（預設開）＋本機 `pttchrome.menuBannerExpanded`
  → `enhance.menuBanner`（`'collapsed'`／`'expanded'`，信件列表與開關關＝undefined，進 `annotationsKey`；
  `js/menu_banner.js#menuBannerMode`）。收起時 row 1～`MENU_BANNER_LAST_ROW` 每列只看自己：
  整列空白 ⇒ `buildMenuBlankRow`；其餘畫 `menu_card.buildMenuBannerBar` 摘要條（`bannerSummaryText` 拿掉框線／色塊
  後沒有可讀字 ⇒ `.menuBannerArtOnly`、文字「（圖）」）。CSS 兄弟選擇器只留第一條可讀的；整區都沒有可讀字時
  （`#mainContainer:has(...)`）才留第一條 artOnly ⇒ 整片是圖的看板也有「展開」。row 12 的心情點播附註
  （`menu.c#menu_header` EXP_ALERT_ADBANNER_USONG）`isUsongAlertRow` 跟著收。展開時 row 0 畫「收起」條。
  條是 `<button data-own-control>`（`isOwnControlTarget` 擋掉選單列點擊），按下呼叫 `view.onMenuBannerToggle`
  （App 指派一次：切本機狀態＋`redraw(true)`），不送鍵。守護：unit `menu_banner.test.js`、offline `mobile_main_menu`「P87」。

### 信件列表卡片（P31，`render/mail_card.js`）

- 信件列表（Ctrl+Z m／主選單 (M)ail）**共用 Phase 5 的 `'menu'` 版面**（幾何、`data-menu-row` 點擊取列、
  `_sendRowEnter`、`#cursor` 隱藏、`resolveMouseRegion` 早退全部沿用），只差列怎麼畫：`term_view._frameSurface`
  在 `buf.isMailListScreen()` 時也回 `'menu'`，`enhance.menuCards` 傳 `'mail'`（主功能表／子選單是 `true`，
  進 `annotationsKey`）。
- 判定 `js/mail_list.js`（依 `mbbsd/mail.c#maildoent`／`mail_coldefs`，檔頭）：底列 caption ∈
  `MAIL_LIST_CAPTIONS`（便宜的第一關）＋第 0～3 列有「編號 日期 作者 信件標題」欄位標題列。**不看 pageState**；
  反過來 `setPageState` 用它把信件列表定成 1（以前沿用上一個畫面：讀完一封信回來黏在 3）。
  信件列不靠欄寬，認「編號 狀態? 日期 作者 ◇／R:／轉 標題」的順序；認不出的列照舊格線，整個畫面認不出照舊格線。
- 渲染：信件列 → 兩行卡片（標題；寄件人・日期；未讀＝`+`／`M`／`R` 粗體＋圓點，高 `MAIL_CARD_PX`=60）；
  欄位標題列、第 0 列、末列收起；按鍵說明列（第 1 列，功能鍵可點）照舊縮小格線。
- P59（pref `mobileMailListTools`，預設開）：按鍵說明列收起（`mail_list.isMailKeyHintRow`：第 1～3 列、整列都是
  「[鍵]名稱」且至少 3 項，只看該列自己；認不出照舊縮小格線），`enhance.mailHideKeyHint` 進 `annotationsKey`。
  底部導覽第 1 格「搜尋」（只給標題／作者：`searchGateFacts.mailListTools`＝手機＋pref＋信件列表；推文數在
  `RMAIL` 被 `ask_filter_predicate` 直接取消、`s` 不是信箱指令；桌機的 `/`、`a` 照舊原生 prompt）、第 2 格「寫信」
  開「寫文章」頁（`docs/compose-page.md`；關掉就送 ^P，`mail.c#mail_comms` 的 `Ctrl('P')`。按下前再驗本幀還是信件列表、沒有 prompt）、「到底」送 End（read.c 共用）。
- P104（pref `mobileMailNav`，預設開）：讀信時「更多」清單第一列「信件：上一封｜下一封」，送 b／f
  （`mbbsd/more.c#more_list_nav_cmds`，`mail.c#mail_read` 掛這層；到頭到尾由 PTT 自己停）。出現條件＝
  `mobile_toolbar` 的 `mail`（本幀是讀信的 pager 狀態列、游標不在輸入欄），認不出讀信就不出現。
  守護：unit `mobile_toolbar`（判定與元件）、`ptt_src_screens`（upstream 產的讀信畫面），offline e2e `mobile_mail_nav`。
- 第一版只做卡片＋點開；不做累積捲動與背景預讀（信箱不接列表好讀）。讀信是同一個 pmore 狀態列，好讀照常接手（upstream 產的 `mail_read` 場景驗過）。
- 守護：unit `mail_card`（upstream 產的畫面＋各種狀態＋DOM）、`parse_failure_degrade`（突變）；offline e2e
  `mobile_mail_cards`（卡片高、真 tap 送「↑↑＋⏎」、認不出 ⇒ 格線）。

### 精華區卡片（P88，`js/essence_list.js`、`render/essence_card.js`，pref `mobileEssenceCards`，預設開）

- 看板精華區（列表按 z）**共用同一個 `'menu'` 版面**：`term_view._essenceCardsNow()` 成立時 `_frameSurface`
  回 `'menu'`、`enhance.menuCards` 傳 `'essence'`（`menuBanner` 一律不給）。點卡片＝`data-menu-row` →
  `_sendRowEnter`（↑／↓ 到那一列＋⏎），跟主功能表、信件卡片同一條。
- 判定（依 `mbbsd/announce.c`，新版 `announce_renderer`／`announce_coldefs`／`announce_caption`，舊版
  `a_showmenu`，檔頭）三件都要：row 0 col 0 的【精華文章】、第 1～2 列的「編號 標題 編選 日期」欄位標題列
  （新版在第 2 列、舊版在第 1 列，字距不同只認字序；標題剛好填滿自己那欄時跟編選者之間沒有空白，照編選者欄 13 格切開）、底列 caption（新版「精華列表／精華管理」、舊版
  「【功能鍵】／【板  主】」）。**複製佇列中（標記項目／【已標記(複製) N 項】）不接**：c 標記要看得到。
  **PTT 在問東西（`isPromptPending`）時不接**：搜尋／跳號的 getdata 開在舊畫面上、底列 caption 可能還在，
  收成卡片會把輸入欄當空白列收掉（P87 #440 同一類）。
- 項目列：`%6d` 編號＋`.`／`X`（板主限定）／`)`（隱藏）＋`c`（已標記）、標題（自帶 ◆ 目錄／◇ 文章／◎ 前綴）、
  編選者、`[MM/DD/YY]`；認不出的列照舊格線。
- 渲染：row 0 → 一列小字「板名 精華區 › 這一層」（中間的 mtitle 跟板名一樣就只寫「板名 精華區」）；
  項目 → 兩行卡片（圖示＋標題；目錄・編選者・日期，目錄有 ›，高 `ESSENCE_CARD_PX`=60）；欄位標題列、末列收起；
  按鍵說明列（新版第 1 列，功能鍵可點）照舊縮小格線。精華區裡開的文章不動（pmore，好讀照常）。
- 守護：unit `essence_card`（upstream 新舊兩代產的畫面＋各種旗標＋DOM）、`parse_failure_degrade`（突變）；
  offline e2e `mobile_essence_cards`（卡片高、真 tap 送「↑↑＋⏎」、開關關／認不出／開輸入欄 ⇒ 格線）。

## Phase 6：App Bar（`components/MobileAppBar`）

- 標題純函式 `mobile_app_bar.appBarFromFacts(facts, {pageState, articleTitle, articleBoard, prev})`，與底部導覽同一次計算
  （`mobileToolbarContext` 的 `appBar` 欄位、`sameToolbarContext` 一併比）。判斷順序：pageState 3 → article（`view._articleTitle`，
  與 `_articleAuthor/_articleBoard` 同一個檔頭事件記；副標＝看板）；文章列表（listOwner 或 `boardListContextKind==='article-list'`；
  row 0 是 `【板主:x】` ⇒ 必須先於 menu）→ `parseBoardKey`（「看板《X》」被 server 省略 ⇒ 標題留空，不沿用 prev：可能是換板前的別板），
  副標＝`listSubtitle`「人氣 N · 看板中文標題」（收起的第 2 列右端＋第 0 列中段；認不出的那段不畫，投票／新信件提示不當標題）；看板列表 → row 0【X】；其他 row 0【X】（`screen_titles.parseHeaderTitle`）→ menu；
  都不是 ⇒ 沿用 prev（不閃）；prev 不跨連線（`App.onConnect` 清空，不然重新登入的畫面還寫著「主功能表」）。`newMail`＝row 0 含「你有新信件」（`menu.c#redraw_title`）。
- 「目前這篇」（作者／看板／標題）只准成組寫（`term_view._setArticleContext`）。逐幀規則 `comment_parse.articleContextFromScreen`：
  有檔頭 ⇒ 設；首頁（`第 01~`／舊式狀態列第 1 頁）卻無檔頭（進站系統公告等）⇒ 清空；其餘沿用。離開文章 ⇒ App 的 screenSettled
  依 `shouldClearArticleContextOnSettle` 整組清空（例外：functionMode／跳行修補／pageState 5）。守護 `tests/unit/article_context.test.js`。
  debug 錄製有 `article.context`／`appBar` log（起點補一筆、之後只記變動；info 字串照樣 redact）。
- **文章：標題看得到只寫看板、捲出去才補作者**（P58，pref `mobileAppBarArticleDetail` 預設開）：appBar 多一欄 `detail`＝
  「作者 · 看板 · 時間」（`mobile_app_bar.articleDetail`；作者原大小寫＋時間由 `comment_parse.articleBylineFromScreen` 從檔頭
  row 0／row 2 讀，存 `view._articleByline`，跟 `_setArticleContext` 同一處設、同一處清）。元件依檔頭卡片 `.articleMeta--title`
  是否在 App Bar 下緣與視窗之間（`app_bar_article_header.articleHeaderVisible`，`.main` 捲動與換畫面時 rAF 重算）決定顯示：
  看得到 ⇒ 標題＝看板、無副標；看不到或找不到卡片 ⇒ 標題＋detail。被跳過的分塊裡量不到尺寸（高 0）⇒ 當成看不到。只改文字、不送鍵。
- **無返回鍵**（使用者定案）。AID 跳文的「返回原文」不屬 App Bar：是浮在 App Bar 正下方置中的 `components/AidBackButton`（桌機共用，見 `docs/easy-reading.md`「返回原文」UI）；**不可放底部**（會被工具列蓋掉，回歸守 `mobile_app_bar.offline.spec.js`）。事件規則同工具列（mousedown preventDefault＋stopPropagation）。z-index 150（低於 Mantine overlay 200）。
- **點標題捲回頂端**（pref `mobileAppBarScrollTop`，預設開）：`app_bar_scroll_top.scrollContentToTop`，只綁在標題塊
  （新信徽章、收件匣不算）。捲動對象：首頁儀表板開著 ⇒ 它的容器；卡片列表視口在 DOM 上 ⇒ `screen.scrollListTo(0)`
  （**不可直接寫列表視口的 scrollTop**：頂端保留區會被算進去，平滑動畫也會被保留區重設殺掉）；其餘 ⇒ `view.mainDisplay`。
  自己不送鍵；列表捲到頂後照平常往上捲的規則補頁。reduced-motion 直接跳。守護 unit `app_bar_scroll_top`、offline e2e `mobile_app_bar`。
- 幾何：高 `MOBILE_APPBAR_PX`(48)＋`--safe-top`，**全畫面常駐** ⇒ rows 與 surface 無關（不重送 NAWS）。上緣經
  `term_size.termLayoutOffsets({topInset})`（0＝桌機舊值）、`mobileMenuLayout({topInset})`、`view.setTopInset`。`.main` 高公式不動。
  `PageTopAlert` 手機下 margin-top 讓開 48px。

## Phase 8：收起終端機標頭／狀態列

- 共用 `render/collapsed_row.js#buildCollapsedRow(row, cls)`（`.mobileCollapsedRow` display:none，bbsrow/srow/data-row 契約保留）。
  `_renderRow` 三個分支都只看列號＋該列文字 ⇒ `annotationsAreRowIndependent` 不動；桌機 golden 不經過。
  - listCards：`row < bodyStart || row === last`（視口幾何見 Phase 4）；menuCards：第 0 列與末列。
  - 好讀文章（`enhance.commentCards`）前 `ARTICLE_META_MAX_ROWS`(5) 列：`render/article_meta_card.js`（pmore `_fh_disp_heads`
    作者/標題/時間/轉信 → 卡片；整列 `─` 分隔線 → 收起；形狀不吻合照舊）。
- 好讀 footer `#easyReadingLastRow`：reflow 下 `display:none`（`_mirrorStatusRowToFooter` 與 `setMobileSurface` 切換時）。
  好讀累積頁底部 1em padding 仍在（無害）。
- `term_view.pageRowTop` 跳過 `offsetParent===null` 的列（收起列 offsetTop＝0 會把閱讀位置還原拉回頂端）。

## Phase 9：Bottom sheet（`components/MobileSheet`，Mantine Drawer position bottom）

- 用在：「更多」（`MobileToolbar` 自己持有，`panel==='more'`）、長按選單（`ContextMenu` 在 `useMobile` 時畫 `ContextSheet`，
  項目清單 `ContextMenu/context_menu_entries.js` 與桌機 `DropdownMenu` 共用）、搜尋（`SearchModal` 的 `mobile` prop 換外殼）、
  長推文（`LongPushModal` 的 `mobile` prop）。
- **原則：鍵盤、選單不可擋住畫面上要互動的東西。**
  - 有輸入框的 sheet：送出鍵放 `footer` prop（`.mobileSheetFooter`，在捲動區外）⇒ 內容再長、鍵盤再高都點得到，
    不必先收鍵盤（實錄：置中 Modal 的送出鍵被鍵盤蓋住）。守 `long_push_modal.test.jsx`「手機版」。
  - 長按選單像原生浮動選單：**貼著長按的那一列浮出來**（手指移動距離短），且不蓋住它（選中文章外框才看得到）。
    `onContextMenu` 記 `menuAnchor`（`sheet_placement.menuAnchorRect`：`span[type=bbsrow]`／`[data-menu-row]` 的矩形，
    否則觸點 ±16px；另帶觸點 `x`），`floatMenuPlacement` 選上下較大的一側（同大往下），選單緣距對象 8px、左緣對齊觸點
    （右側放不下往左推）、寬 ≤280px、高度到視窗邊為止、內容捲動。`MobileSheet` 的 `float` prop 把 Drawer 改成絕對定位
    （`data-position="float"`、`data-float-side`），無拖曳把手（遮罩／返回照樣收）。量不到對象 ⇒ 退回貼底 sheet。
    收起時沿用開著時的位置（退場不跳位）。舊版「對象在下半部就貼頂」離手指一整個畫面遠，已廢。
  - 長按推文時，常用項目收成選單最上面一排圖示鈕（`ContextMenu/context_sheet_quick.js#splitQuickActions`：
    回覆／複製／只看他／只看原PO（篩選中換「看全部」）／關注（已關注換「取消關注」）／黑名單，依序取前 5 顆，畫面上是短字、完整的字在
    `aria-label`），其餘照舊列在下面，少捲一次。只在有推文項目且 ≥3 顆時收（列表卡片長按的黑名單／關注照舊一列一項）。
    項目本身（出現條件、handler、反灰）仍只來自 `context_menu_entries.js`，這裡只重新分組。守 `context_sheet_quick.test.js`、
    `context_sheet.test.jsx`。
    守 `sheet_placement.test.js`、`context_sheet.test.jsx`、`mobile_list_cards.offline.spec.js`。
  長按的 disposition／touchLongPress／清選取都在 render 前，**不動**。
- **外殼恆為暗色**（同 App Bar／底部導覽），裡面的 Mantine 元件也照暗色畫，不跟淺色主題：`.mobileSheet` 掛
  `data-mantine-color-scheme="dark"`，`MobileSheet#sheetDarkVarsCss` 用 Mantine 產 `:root` 變數的同一組函式
  （`defaultCssVariablesResolver`＋`convertCssVariables`）把暗色變數掛在 `.mobileSheet[data-mantine-color-scheme="dark"]`。
  元件 CSS 的明暗兩條規則特異度相同、先淺後暗 ⇒ 子樹裡暗色勝出（`mobile_sheet_dark_scope.test.js` 守順序）。
  沒有這層時淺色主題的指令面板選中項＝淺灰底配淺色字，看不見（`mobile_sheet.offline.spec.js`「淺色主題」）。
- 開著＝modal：每個實例 `setModalOpen('mobileSheet'+useId, opened)`。遮罩是一般 div、Drawer 在 portal ⇒ 點擊會到 window 的 App 滑鼠入口，
  **靠 modalShown 早退**才不會被當成點終端機。z-index 3000（蓋過工具列 2500）。
- 系統返回＝收起：開著時 `App.registerSheetDismiss(onClose)`；`history_back_guard#onPopState` 在送 ← 之前問
  `App.dismissTopSheet()`，true ⇒ 補 sentinel、不送 ←、不出逃生提示（接住原生返回，非模擬）。
- 「更多」的子頁（「分享」「資訊」，`MobileToolbar` 的 `MORE_SUB_PANELS`）返回只退一層：`MobileSheet` 的 `onSystemBack`
  （沒給＝`onClose`）＝左上角「‹」的同一個函式，回「更多」；再返回一次才收掉。點遮罩、往下拉、選了項目、實體鍵盤 Esc
  仍一次全部收掉（Esc 是 Drawer 自己接的，不經 `dismissTopSheet`）。新增子頁要加進 `MORE_SUB_PANELS`。
  兩個 sheet 互換時舊的先撤 modal 來源、新的才加，所以整組另掛一個 `mobileMore` 來源，否則中間焦點會被搶回 `#t`。
- 拖把手（`[data-sheet-handle]`，`touch-action:none`）往下 > `SHEET_DISMISS_DRAG_PX`(80) 收起。
- Mantine 9 Drawer `size="auto"` 會解析成未定義變數 ⇒ content 被撐全高、內容貼頂；`MobileSheet.css` 明給 `height:auto`。
- sheet 裡的輸入框（搜尋）叫出的鍵盤不經 `softKeyboard`：`mobile_layout.overlayKeyboardInset` → CSS `--vv-kb-inset`
  （`.mobileSheetInner` padding-bottom），不碰終端機幾何。真機 `guess`。
- 新依賴只在 src 深處 import ⇒ 列進 `vitest.config.mjs` unit-browser 的 `optimizeDeps.include`（否則中途重新預打包、瀏覽器斷線）。

## Phase 10：系統整合

- `index.html`：`viewport-fit=cover`、`theme-color` #141418（＝manifest，`index_html_meta.test.js` 守；仍禁 interactive-widget／鎖縮放）。
- safe-area：`App._readSafeInsets`（探針元素的 `env(safe-area-inset-*)` padding）→ `mobileChromeInsets` → CSS `--safe-top/--safe-bottom`
  ＋終端機 inset；`mobileRowsHeight(h, safe)` 扣掉。APK 原生已 padding ⇒ env＝0（`docs/android-app.md` 第 8 點）。
- 等待進度條：`mobile_busy.busyNext`（action → 500ms 內真的 `conn.onDataSent` → pending → 300ms 後 shown → `screenSettled` 或 3s 逾時收）。
  action 只來自我們的 UI（`App.noteUserAction`：底部導覽 sendKey、選單大按鈕、列表卡片 tap）⇒ 列表本地捲動、實體鍵盤不亮。
  畫在 App Bar 底邊，reduced-motion 靜態。
- 點擊波紋 `src/js/ripple.js#installRipple`（main.jsx 開站一次）：document capture-passive pointerdown 委派，只處理 `.pttRipple`，
  **`#mainContainer` 內一律跳過**；Mantine `Button`／`ActionIcon`／`Menu.Item` 由 `MantineRoot` theme classNames 掛（桌機也有）；
  手機底部導覽、sheet 項目手動掛。核心畫面卡片只用 CSS `:active`。工具列／App Bar 關掉 `-webkit-tap-highlight-color`。
- 焦點框只在鍵盤操作時畫 `src/js/focus_ring.js#installFocusRing`（桌機也適用）：`#t` 是文字輸入框、恆為 `:focus-visible`，
  focus trap 把焦點搬進 sheet／對話框時新焦點會**繼承** `:focus-visible` ⇒ 點開就有焦點框。改記最後一次輸入
  （capture 的 pointerdown／keydown → `<html data-input-modality>`），`main.css` 在 `pointer` 時拿掉 `:focus-visible` 的 outline。
  守護 `focus_ring.test.js`、`mobile_sheet.offline.spec.js`。
