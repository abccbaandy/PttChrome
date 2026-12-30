# 文章列表好讀模式 — 架構（v5：封閉互動＋確定性交易）

## 核心原則（最高優先，違反＝方向錯誤）

**v5 合約（2026-07-05 拍板，取代舊 parity 合約；論證見 `docs/easy-reading-list-research.md` §1「困難點本質」／§3「BePTT 的穩定性來自哪」）：**

1. **外觀近似**原生（24 列高的畫面＋游標 `>`＋鍵盤習慣近似），**不再承諾**「與原生無可感知差異」。捲動本身自 2026-08-30 起是**瀏覽器原生捲動**（與文章好讀模式同一套），刻意偏離原生的整頁翻。
2. **封閉互動**：白名單＝導覽/開文/跳號/離板；未列鍵分 **A/B 兩類**（2026-09-03，pref `enableListNativeAutoResume` 預設開）——
   **A 類（原地重繪：`= \ ] + [ - < , . > { } t`）走凍結交易，全程不切原生**（送真鍵 → 等真回應 → 採用真落點，畫面逐像素凍住，不丟 cache）；
   **B 類（其餘）一鍵切原生 passthrough**（可選 sync 腿 → enter-function-mode → queue 代送原鍵），操作完成、畫面靜下來 250ms 後由**靜置探針**自動切回好讀。
   pref 關掉＝逐位元回到 2026-07-10 的黏性行為（切原生後停在原生，只有 article/menu 才恢復）。**不做**氣閘（同鍵二連擊）與模擬交易。
3. **確定性交易**：server 互動一律 CommandQueue 交易；高風險交易尾附 `\f`（Ctrl+L，igetch 全域熱鍵→全幅重繪，協定 §2）→ 必得一幀全幅畫面，timeout 降為真異常。
4. 交易期間 render=frozen＋吞鍵＋讀取中指示。
5. **失敗顯性化**：timeout → 單獨 `\f` 探針拿全幅畫面重分類 → 恢復或 banner＋切原生。禁止靜默墜落。

**勿回頭走 parity**（「與原生完全一致、read.c 逐格對齊」）：「測試全綠 ≠ 實測穩」跨 v3/v4 兩代重現，失敗面積在素材之外，屬結構性成本（論證見 research doc §1）。`list_window.js` 視窗數學保留但允許偏離 read.c（web 慣例優先），`list_window.test.js` 只留行為級守護、不做 read.c lockstep。

## 操作分類（枚舉即合約）

| 類 | 操作 | 處置 |
|---|---|---|
| T0 忽略鍵 | `keyEventToBytes(e) == null` 的鍵：CapsLock／F1–F12／NumLock／ScrollLock／不可映射的 Ctrl+Shift 組合 | `_classifyKey` 回 keyClass `ignore` → 吞掉、**不轉態、不 preventDefault**。判準即「這個鍵交給原生鍵盤路徑會不會送出 byte」，不硬列鍵清單。**Alt remap（`Alt+A~Z` ＝ PTT 的 `Ctrl+A~Z`）不歸此類**：`keyEventToBytes` 對 `altKey` 一律回 null（**刻意的**，見不變量 12），但它們經 `altRemapCharCode` 送得出對應控制碼 ⇒ 由 `onKeyDown` 在 `_classifyKey` **之前**攔下改走 T3-B |
| T1 本地 | ↑↓ jk／PgUp PgDn／Home End（buffer 內）／滾輪；read.c 同義鍵 `空白`＝`N`＝PgDn、`P`＝PgUp、`p`＝↑、`n`＝↓、`$`＝End | 零 server。視窗/游標語意＝web 慣例，不 read.c 逐格對齊（同義鍵集合本身照 read.c:858-902，**Ctrl-F/Ctrl-B 不納入**，維持 Ctrl 組合與瀏覽器快捷鍵的分界）。滑鼠 hover＝上游標底色（`term_view.onListMouseMove`，只對有文章的 body 列；**只有列表起點（pref `mouseListClickStart`，預設作者欄 col≥17）以右給 pointer 並接受點擊，底色也只蓋那一段**，見 `docs/mouse.md`） |
| T2 列表內交易 | 開文（Enter／**左鍵單擊該列**）、數字跳號、End/Home 邊界確認、`←`/q/e 離板 | 腳本交易（CommandQueue 序列化） |
| **T3-A 原地重繪（凍結交易，全程不切原生）** | `INPLACE_KEYS`＝`=` `\` `]` `+` `[` `-` `<` `,` `.` `>` `{` `}` `t`（read.c#i_read_key 的 `thread()`／`search_read()`／`ToggleTagItem` 三組 case，**枚舉即合約**，不得改成「猜會不會開 prompt」的啟發式）| `_beginInplaceTransaction`：state→functionMode（吸收 settle／吞鍵）但 **render=frozen**，選取≠`_serverNum` 時先 `inplace-sync-jump` → `native-inplace` 命令（尾附 `\f`）→ expect＝**park 指紋**（`curX<=1 ∧ 3<=curY<=rows-2 ∧ (cursorRowNum≠null ∨ kind='clean-list')`；**不可寫成 `kind==='clean-list'`**：跳號腿之後底列本來就空，`redrawwin` 重繪的是現狀，協定 §4✚/§6）→ `_resumeInPlace`：採用落點當選取／`_serverNum`，**錨（`_topNum`/`_scrollFrac`）一律不動**、只 reveal（不變量 N6）。`_boardName` 全程保留 ⇒ 不丟 cache。落點不在緩衝→退回 `_resumeBuffer`+`rebuild`。失敗＝`_degradeToNative`（banner＋原生）。**Ctrl-C（ClearTagList）不在此組**：FULLUPDATE 只重畫當前頁，緩衝其他頁的 tag 標記會殘留 ⇒ 歸 B 類 |
| T3-B 一鍵切原生 passthrough | `v`、`/`、`s`、`a`、`Z`、Ctrl-P、Ctrl-Q、Alt+任一字母、`z`……**其餘一切未列鍵** | 單按即生效：有序號選取且 `_serverNum` 未同步→先 `native-sync-jump`（frozen；這段時間接著按的鍵記著，落地後跟第一個鍵一起送，見 12a-1）→ `enter-function-mode`（原生 excursion，不變量 15 拋 cache）→ 代送原鍵（`native-key` 佇列命令，**尾附 `\f`**：PTT 完全忽略某鍵時零 byte 零 settle，沒有它只能等滿 3s）＋提示「已切至原生（操作完成後自動恢復好讀）」。**Ctrl 組合與 Alt remap（`Alt+A~Z`，全 26 字母）一律代送**（2026-09-13 修，見不變量 12）；只有算不出 bytes 的鍵（Ctrl+Shift／`CtrlShiftMap` 無對應）才不代送、事件放行原生鍵盤路徑。**hold＝`'passthrough'`**：clean-list settle **本身**一律 stay（settle 不解除 hold），由靜置探針決定何時回好讀；article／menu 情境切換照舊立即解除 |
| T3a 右鍵「前已讀後未讀」 | 右鍵選單項（只在列表好讀、游標下是**有序號**的文章列時出現） | 同 T3 的序列，但 payload 是**兩步**：`v`（expect＝畫面上出現 getdata prompt「…(W)前已讀後未讀…」，**掃整個畫面**，prompt 在 row 22 不是底列）→ 落地後才送 `w\r`。第二步只在第一步的 `onDone` 裡 enqueue —— `v` 沒進 prompt 時 `w` 會落回列表按鍵 `b_call_in`（對該列作者送呼叫器），協定見 `docs/pttbbs-screen-protocol.md` §11.5。`markReadTargetAtRow(renderRow)` 是零副作用的可行性查詢（React 端不重複判斷）。**全程是凍結交易**（`resumeOnLanding` → `_beginLandingTransaction`，見下方「落地即回好讀」）：不切原生鏡像，`w⏎` 落回列表那一幀直接 `resume-buffer`+`rebuild`（已讀標記變了＝累積 buffer 過時）；sync 腿失敗**不送** `v`（游標沒對上＝拿錯的文章當界線）；PTT 拒絕（`vmsg`）或落點認不出 ⇒ 停原生鏡像交給靜置探針。「設為全部已讀」同一條（`mark_all_read.js`）。pref 關掉＝舊行為（照 T3-B 停在原生） |
| T3b 貼上 | Shift+Insert／右鍵選單「貼上」／中鍵貼上 | 同 T3，但 payload 是整串：`App.onPasteDone` → `ListSession.onPaste(text)`（回 true＝已接手）→ 需要時 `native-sync-jump` → `enter-function-mode` → `native-paste` 佇列命令送出 `ansiHalfColorConv(u2b(normalizePasteText(...)))`。**PTT 收到後完全原生**：不代按 Enter、不特判 AID（`#` 仍要 Enter 才跳且只移游標不開文，協定 §8.1）；貼上內容自帶換行則照送 Enter。交易在途（opening／frozen）吞掉＋提示 |
| T3c 文字輸入（IME） | 中文輸入法組完字送出（compositionend） | 同 T3b，只是**不套 `normalizePasteText`**（那是貼上專屬的換行／折行正規化，IME 送的是剛組完的一段字）、佇列命令 kind 為 `native-input`。入口是 `term_view.onTextInput` 這條共用漏斗 → `ListSession.noteTextInput(text)`（回 true＝已接手）。**按鍵路徑抓不到它**：IME 的 keydown keyCode 是 229，被 `keyEventFilter` 擋在 `onKeyDown` 之外 ⇒ 走不到 `_classifyKey`。見不變量 12d |
| T4 非請自來 | 水球/廣播（server 主動寫入） | 唯一自動切原生路徑：banner 明示（水球專屬措辭）＋停在原生（`'passthrough'` hold ⇒ 畫面靜下來後靜置探針自動回好讀；pref 關掉時才是 article/menu 才恢復）|

pref `enableEasyReadingList`（**2026-09-16 起預設 on**）＋`easyReadingListPrefetchCount`（預設 200，0=停背景 fill）
＋`enableListNativeAutoResume`（**預設 on**，一顆同時管 A 類凍結交易與 B 類自動回復；
關掉＝逐位元回到黏性原生。三階梯：全開／中（關這顆）／全關（關母開關＝純原生 24 列）——
每一階都必須是完整可用的狀態）
＋`mouseWheelSmoothScroll`（預設 on＝捲動交給瀏覽器；關＝滾輪一次一頁。滑鼠分頁，
見 `docs/mouse.md`）。
三原則：**A 內容判定**（settle 只定何時評估；是什麼靠指紋謂詞，`docs/pttbbs-screen-protocol.md` §3-5）、**B 顯式狀態機**（ListSession 單一擁有者）、**C 命令序列化**（CommandQueue 單一 in-flight；typeahead 跳繪 §2）。誤判永遠往 native 降級（catch-all functionMode）。

## 檔案地圖

| 物件 | 位置 |
|---|---|
| 導覽序列與游標標記（純函式）：`windowVisibleSequence`/`pruneListToSegment`/`labelListCursor`/`LIST_HEADER_ROWS` | `src/js/list_window.js`（unit：`list_window.test.js`）。**read.c 視窗數學已整組退場**（見「視圖模型」） |
| 捲動數學（純函式，零 DOM）：`topPosFromScrollTop`/`anchorScrollTop`/`revealScrollTop`/`revealPlan`/`maxScrollTopFor`/`isRowVisible` | `src/js/list_scroll.js`（unit：`list_scroll.test.js`） |
| 純函式層：`classifyListScreen`/`classifyListBurst`/`transitionListSession`/`mergeListPage`/`flattenListBuffer`/`moveListSelection`/`visibleListIndices`/`parseBoardName`/`evictListBuffer`/`bufferEdgeNum` | `src/js/list_session.js` 上半（unit：`list_session.test.js`） |
| class `ListSession(core,view,termBuf,queue)`：狀態機＋捲動錨（`_topNum`/`_topPinnedKey`/`_scrollFrac`）＋游標（`_selectedNum`）＋demand＋`getListView`／`captureScrollAnchor`／`applyScrollAfterRender`／`onDomScroll` | 同檔下半；`pttchrome.jsx` App constructor 接線 |
| 文章列表與看板列表**逐字相同且行為相同**的方法（靜置探針排程、凍結後盾、列高／翻頁筆數…），兩個 prototype 都 `...LIST_ENGINE_SHARED` 展開。改這些方法只改這一份；文字一樣但呼叫各檔私有 helper（例：`nativeResumeHint` 提示字不同）的不搬 | `src/js/list_engine_shared.js`（unit：`list_engine_shared.test.js`；架構改善 A9 第一步） |
| `CommandQueue`（注入 send/timer/onEvent、soft/hard/probe timeout、`expedite`、flush 靜默） | `src/js/command_queue.js` |
| 送出契約（2026-09-17 變更）：queue 的 send 綁 `conn.send`＝**機器模式**，server 停在 `VKSTATE_ESC` 時一律先補一個 ESC 化解。**`_beginPassthroughBytes`／`_enqueueInplaceKey` 送的使用者 byte 也一樣**——那些是單一按鍵、不可能是 ESC 組合鍵的第二個位元組（組合鍵的 Esc 走 `term_view._send`、不排進 queue），而化解反而修好「使用者漏一個 Esc 之後按 `[`／數字 → 命令零回應到 timeout → 誤降級原生」。推導見 `src/js/vtkbd_send_state.js` 檔頭與 `docs/pttbbs-screen-protocol.md` §1.2 | `src/js/vtkbd_send_state.js` |
| 序號解析：`parseListArticleNum`/`isPinnedListRow`/`recoverCursorArticleNum`/`pageArticleNums` | `src/js/comment_parse.js` |
| settle snapshot | `src/js/term_buf.js` `_armSettleTimer` |
| render：redraw buffer/frozen 分支（`buildListWindowLines`＝header/footer 快取＋`getListView()` 的整段序列＋`>` 游標裝飾）、`accumulateListLines`（merge→evict→prune→flatten→chrome 快取）、`relabelListCursorRow` | `src/js/term_view.js` |
| body 捲動視口（`.listBodyView`）：`_patchRows`／`_ensureBodyView`／`getListScrollTop`／`setListScrollTop`／`scrollListTo`／`getListViewportPx`／scroll listener | `src/render/screen.js`（unit：`render_list_scroll.test.js`） |
| 鍵盤 hook（僅 buffer/frozen；native 全直通）；滾輪：`pttchrome.jsx mouse_scroll` buffer 分支 → **early return 交給瀏覽器**（pref 關才走 `ListSession.onWheel`） | `term_view.js onKeyDown`／`pttchrome.jsx` |
| 測試 | offline `tests/e2e/offline/easy-reading-list.offline.spec.js`（CI gate）＋ `scenario_navigation.offline.spec.js`（`]` 凍結交易、游標捲出視野 ↓；素材 `scn-list-bracket`）；live 只剩 `core.spec.js` 的列表好讀不跑版檢查（2026-10 起 live 只保證核心，soak 已退役）；素材 `cchat-list-nav/prompt/pinned/mark/search`（**新 `>` 游標世代**，2026-08 重錄）＋ `cchat-list-*-wide`（**舊 `●` 世代**，只被「雙支援」那一條用；勿刪，它是兩代 parser 的唯一真瀏覽器覆蓋） |

## 視圖模型（render 層）

- **畫面＝header 3 列（快取）＋ body 視口（固定 20 列高＝`bodyRows = rows-4`）＋ footer 1 列**。
  body 視口（`.listBodyView`，`src/render/screen.js#_patchRows`）裡放的是**整段過濾後
  序列**（上限 `MAX_LIST_ROWS`≈300 列），`overflow-y:auto` ⇒ **捲動完全交給瀏覽器**，
  與文章好讀模式同一套引擎。header/footer 留在 `#mainContainer` 直系子層（不跟著捲）。
  `mainDisplay.scrollTop=0` 仍維持（`.main` 的內容恰好 24 列高，沒有可捲距離）。
  序列短於 `bodyRows` 時補 blank 列到 20（維持 24 列外觀，且不產生額外可捲距離）。
- **`data-row` ＝ 傳給 `<Screen>` 的 lines index**，所以 footer 的 data-row 是 `3+N`
  （隨序列長度變動，**不再固定 23**）。消費端只有選取複製（`App.doCopyAnsi` 用
  `view._renderedLines` 反查，`term_view._renderScreenLines` 記的那一份）與 golden。
  - **連帶：buffer/frozen 幀的 `srow` 不是 `buf` 的列號**，所以 `#cursor`／`#t` 在這裡
    **沒有可錨的列**。`term_view._rowAnchor` 除了 `_gridRender`（這裡是 true）還要
    `_srowIsBufRow`（這裡是 false，由 `_renderScreenLines` 依
    `cursor_anchor.paintedRowsAreBufRows` 逐列參考比對推導），量不到就退回 `.main`
    可視區左下角＝原生輸入列將出現的位置。少了這道守門，`buf.cur_y` 會反查到
    `.listBodyView` 深處、通常已捲出視野的一列，`#t` 被寫到視窗外（2026-08-31 的
    IME bug，見不變量 12d）。
- **捲動位置＝內容錨**：`(_topNum | _topPinnedKey, _scrollFrac)` ＝ 視口頂端是哪一列、
  那一列被捲掉幾 px。列高恆為 `chh` ⇒ 位置 ↔ scrollTop 是純乘除（`src/js/list_scroll.js`
  的純函式，零 DOM）。每幀順序：`captureScrollAnchor()`（重繪前從 DOM 擷取）→
  `accumulateListLines()`（merge/evict/prune，序列可能整段位移）→ `buildListWindowLines()`
  → render → `applyScrollAfterRender()`（錨 → 新位置 → 寫 scrollTop ＋消費 reveal）。
  frozen 幀走快照、不做上述任何一步（畫面逐像素凍住）。
  錨遺失（那一列被 evict／黑名單／pinned 門控拿掉）的退路三層：錨 → 游標 → 0，
  退到第二/三層時發 `listSession.scrollAnchorLost` 診斷（不變量 7f）。
- **游標與捲動解耦（網頁式語意）**：游標＝行首半形 `>`（`labelListCursor`，只蓋 cell 0
  ＝`%7d` 的前導空格，同 server `STR_CURSOR` 畫法；ASCII 免 u2b；**不反白**——原生
  lightbar 是 `UF_MENU_LIGHTBAR` 旗標非預設）。捲動**不動游標**，游標可以被捲出視野；
  鍵盤導覽移完游標後排一次 reveal 把它帶進視野。舊的「游標被視窗推著走」與
  `normalizeListWindow`（視窗以游標重錨）**已退場**——那條耦合正是 v1–v4 混合模型失敗
  的接縫（research doc §4）。`list_window.js` 只剩 `windowVisibleSequence` /
  `pruneListToSegment` / `labelListCursor`；read.c 的視窗數學（`listCursorPos` /
  `moveListCursorWindow` / `scrollListWindow` / `normalizeListWindow`）整組刪除。
  **兩代游標**：server 自 pttbbs `b9a5029f` 起畫 `>`（舊為全形 `●`，蓋 cells[0,1] 含
  序號最高位）——**讀 server 畫面的 parser 必須雙支援**（cassette 是舊素材，協定 §4），
  我們畫的假游標則一律 `>`。map 內永遠存序號欄正規化過的乾淨列（`relabelListCursorRow`
  依 resolved num 重寫 cells[0,7) 為 `%7d`），游標只畫在 render-time clone。
- 導航空間＝**過濾後序列**：`visibleListIndices`（黑名單）→ `windowVisibleSequence`
  （pinned 門控）。`_sequence()` 有記憶化（O(緩衝列數) 的 rowToText，捲動每幀都要問）。
- **鍵盤語意**（白名單一律零 server、零 byte；serverOp 的邊界判準照抄 read.c:842-880。newui 搬成
  `read.c#read_nav_cmds` → `read_cmd_up/down/pgup/pgdn/home/end` ＋ `read_move_cursor`（＝舊 `cursor_pos`，
  含 from_top 語意與 ↑ 在第 1 列 wrap 到 `last_line`），同義鍵集合與邊界逐鍵相同，CONFIRMED 2026-09-25）：

  | 鍵（含同義鍵） | 游標 | 捲動 |
  |---|---|---|
  | `↑` `k` `p` | `cursor-1`；第一列 ∧ `_edgeDown` → wrap 到最後一列；`!_edgeDown` → serverOp `end` | 移動前可見 → `nearest`（**instant**）；不可見 → `center`（smooth） |
  | `↓` `j` `n` | `cursor+1`（到底不 wrap） | 同上 |
  | `PgUp` `P` / `PgDn` `空白` `N` | `視口頂 ∓ bodyRows`，游標落在那裡 | `start`，smooth |
  | `Home` / `End` `$` | **一律 serverOp**（送原生鍵；2026-09-05 起無本地捷徑） | `start` / `end`，smooth |

  **表中的 smooth 只適用單發**：按住／連發時 block 不變、behavior 一律退成 instant（下一條）。

  兩個刻意的決定：**PgUp/PgDn/Home/End 以「視口頂」為基準**（游標在視野外時，先瞬移
  回游標再翻一頁很怪；游標可見時與 read.c 一致）；**↑↓ 的 nearest 一律 instant**。
  政策收斂在 `list_scroll.js#revealPlan` 一支純函式；`prefers-reduced-motion: reduce`
  時一律 instant。
- **連發（按住／連續滾輪刻度）一律 instant**（2026-08-30 第二輪修正）。理由是瀏覽器的
  能力邊界：programmatic 的 `scrollTo({behavior:'smooth'})` **不保留速度** —— 每次呼叫
  都取消上一個動畫、從 ease 曲線的**起點**重新起跑（Blink 的 ProgrammaticScrollAnimator；
  Chrome 自己的鍵盤捲動走 `ScrollAnimator::UpdateTarget`，那個保留速度的 retarget 沒有
  暴露給 web）。於是按住 PgUp/PgDn 時 keydown 約 30/s 比動畫快，目標又一次往前一整頁 ⇒
  **按著只慢慢爬、放開後才快速補捲 1~2 頁**（使用者回報）。
  判定＝`e.repeat`（OS 自動重複；抓得到初次延遲後的第一發）**或**距上一次導覽 <
  `NAV_BURST_MS`（250ms，補上沒有 repeat 旗標的來源：滾輪一次一頁、貼上的 bytes、
  使用者自己連按）。單發維持 smooth（＝Chrome 的「慢速捲一下」）。
  守護：`list_scroll.test.js`「連發」＋`list_session.test.js`「按住 PgUp」／「連發視窗」
  ＋offline e2e「按住 PgUp（自動重複）」（用 CDP `autoRepeat` 送真 trusted keydown，
  斷言**送完鍵當下**就到位、放開後 scrollTop 不再動）。
- **平滑動畫 × 背景補頁：兩個不同的錨，缺一就回捲**（`_scrollAnim`）。實測每按一次
  PgUp 都會觸發 prefetch，回應約 110ms 後落地，而動畫要 200~400ms ⇒ **必然重疊**。
  重疊時要同時做到兩件事：
  1. **補償**：prepend 在上方插入 N 列＝內容整體下移 N 列 ⇒ scrollTop 必須 +N 列才能
     維持視覺連續。這件事靠**視口錨**（`_topNum`，每幀從 DOM 擷取，動畫期間照樣擷取）。
  2. **目標跟著內容走**：動畫的終點是「某一列」，`_scrollAnim` 記的是那一列的**內容
     身分**（序號／pinned key）而不只是 px；序列位移後用 `_animTargetPos` 重算目標 px，
     只有在真的變了才重發 `scrollListTo`（序列沒動 ⇒ 動畫不被打斷）。

  **歷史坑（勿重蹈）**：第一版為了修「PgUp 只捲了幾列就停」而在動畫期間**凍結視口錨**
  （錨＝目標），於是失去「現在顯示哪一列」的資訊、做不了補償 ⇒ 補頁時畫面瞬間往上跳
  過頭，動畫再把它拉回來 —— 那就是使用者回報的**回捲**（黑名單多寡改變過濾後的位移量，
  所以各板強弱不同）。正解是「兩個錨各司其職」，不是凍結。
  逾時逃生門 `SCROLL_ANIM_MAX_MS=1000`（使用者中途自己捲動會取消瀏覽器的動畫，那時
  永遠到不了目標）。目標那一列被 evict／黑名單拿掉 ⇒ 放棄動畫、停在原地。

  **補償寫入只有在真的要補償時才准做**：同步寫 `scrollTop` 會取消瀏覽器
  進行中的平滑捲動（`_cancelScroll` 正是靠這個副作用停住畫面的）。`applyScrollAfterRender`
  原本每一幀都無條件寫一次「與現值相同」的值 ⇒ 動畫被殺，而重發條件又是「目標變了才發」
  ⇒ **不重發、動畫永久停擺**（症狀：單按一次 PgUp，中途來一幀重繪就捲到一半停住）。
  現在是 `compensated = |top - 現值| >= 0.5` 才寫，而且**寫過就必定重發**動畫（即使目標
  px 一格沒變）。instant 的 reveal 則相反：上一發的動畫還在飛時**一定要**寫一次把它殺掉，
  否則放開手畫面還會被舊動畫帶走。
  守護：`list_session.test.js`「序列沒位移的幀不得寫 scrollTop」／「補償寫入之後必定重發
  動畫」。注意 unit 的 mock 量不到「寫入＝取消動畫」這個副作用，所以斷言的是
  `setListScrollTop` 的**呼叫次數**，別把它改回單純比對數值。
  翻頁的基準是 `_navTopPos`（動畫在飛時取**動畫終點**，不是中間值），否則連按 PgUp
  的第二次只會從半路再翻一頁、距離不足。
  交易凍結（`_freezeForTransaction`／`_beginOpen`／`_beginOpenPinned`）必須
  `_cancelScroll()`：`overflow:hidden` 不會取消已排定的 `scrollTo({smooth})`。
  補償的另一半在 CSS：`.listBodyView` 的 `overflow-anchor: none` —— 瀏覽器內建的
  scroll anchoring 也會在前置插入時調 scrollTop，兩邊各補一次就是補過頭。
  守護：`list_session.test.js`「平滑捲動 × 背景補頁（回捲的回歸）」六條。
- **純位移不寫 scrollTop：頂端保留區吸收**（`render/screen.js#absorbListShift`，兩種列表共用）。
  CONFIRMED（Android 14 模擬器 Chrome 113，`adb input swipe` 真甩動）：**觸控捲動／慣性甩動進行中，
  JS 寫進捲動容器的 scrollTop 會被 compositor 蓋回去**——`scrollTop=`、`scrollBy`、先切
  `overflow:hidden` 再寫、改開 `overflow-anchor:auto`（瀏覽器沒有自己補）全部一樣。舊補償因此遺失 ⇒
  畫面跳一頁，下一幀錨從 DOM 讀成「快到頂」⇒ 又補一頁 ⇒ 無限往上補。
  機制：視口頂端一段空白（`.listBodyView::before`，高度 css 變數 `--list-reserve`；**不可用 padding-top**，
  border-box 下 padding 超過指定高度會把視口撐高）。`screen.get/setListScrollTop`／`scrollListTo`
  一律是**內容座標**（不含保留區，保留區在視野裡時為負）。`applyScrollAfterRender` 用
  `list_scroll.shiftOnlyDelta` 判斷「差距＝錨上方增減的列」⇒ `absorbListShift` 縮／放保留區，不寫入
  （同步 `_lastScrollTop`／`_scrollAnim.px` 加 shift）；其餘（落點、還原、clamp、保留區不夠）照舊寫。
  保留區目標＝`listReservePx`（未到頂 `LIST_RESERVE_PAGES`=4 頁，到頂 0），回補需寫入 ⇒ 只在靜止時做
  （`LIST_RESERVE_IDLE_MS` 內無 scroll 事件；**不追蹤觸控**：按下的那列被重畫換掉時 touchend 傳不到視口／document，計數會卡住）。
  守護：`render_list_reserve.test.js`（真 DOM：不寫入、列原地、不撐高視口）、
  `list_session.test.js`／`board_list_session.test.js`「甩動中補頁」（替身照實測丟掉甩動中的寫入）。
  e2e 不收：模擬器軟體繪圖下取樣太稀，「甩動位移」與「補頁跳頁」量不出差別（修前修後同紅同綠）。
- **evict 不砍剛長出來的那一端**（`evictListBuffer` 的 `grewDir`，由 `listGrowthDir` 在合併前算；兩種列表共用）。
  CONFIRMED：緩衝滿 300、視口在中段時，舊規則「砍離樞紐序號最遠的
  那端」把剛補進的那頁原樣砍掉（序號距離已平衡），但 demand 水位是**可見**列數 `top < 2B`，刪文／黑名單隱藏列讓
  可見數永遠不到 ⇒ 長度卡在 230、每 ~90ms 補一頁停不下來；進文章重建緩衝才恢復。另一端只砍到離樞紐
  保護區為止、其餘退回平衡規則；**保護區不對稱**（樞紐＝視口頂）：砍底端時保住樞紐以下 `EVICT_PROTECT_BELOW`=100 列，
  砍頂端時只留樞紐以上 `EVICT_PROTECT_ABOVE`=10 列（對稱 100 列時往下補照樣卡死）。守護：`list_session.test.js`「evictListBuffer」、
  `list_accumulate.test.js`「往上補頁落地：緩衝已滿且視口在中段」。
- **文章列表的 evict 上限算可見列，不算原始列**（`evictListBuffer` 的 `opts.isHidden`＝`isHiddenListRow`，
  與 `visibleListIndices` 同一份判斷）：上限是為了重繪成本，隱藏列（刪除文／黑名單）不渲染。CONFIRMED（Test 板
  每週清板，214..766 幾乎全刪）：算原始列時視口頂 767 以下只有 24 列、保護區失效 ⇒ 剛補的頁離視口 >300 列一進來就被砍，
  `_edgeUp` 被清、可見列不增 ⇒ 一路 PgUp 到第 1 篇又重來，畫面永遠只有十幾列。隱藏列一列 ≈16KB，另有總列數硬上限
  `MAX_LIST_TOTAL_ROWS`=1200；撞到它而把剛長的那端整段砍回去（隱藏列連續超過硬上限）⇒ `noteGrowthStalled(dir)`
  設 `_stallUp`／`_stallDown`，demand／fill 不再往那邊送（**已知限制**：好讀模式捲不過去，原生照常）。stall **不是**
  邊界旗標（`_edgeDown` 會放出置底文），重建緩衝或那端被 evict 時解除。看板列表沒有隱藏列，維持原規則。
  守護：`list_accumulate.test.js`「刪除文大量隱藏時往上補頁不得卡死」、`list_session.test.js`「隱藏列不計入上限」「成長停滯」。
- **錄製檔的列表捲動 tag**（debug 錄製期間才有）：`list.scroll`／`touch`／`list.wheel`（`debug_recorder.js#_watchList`，
  document capture 層收，視口晚建也收得到；欄位見 `listViewSample` 註解；`touch` 另有 `id` 與 `pts`＝此刻還按著的每一根）、`listView.write`（每次程式寫 scrollTop，
  `busy`＝寫入當下在捲／觸控中）、`listView.absorb`、`listView.reserve`（applied／deferred／detached）、
  `listView.overflow`（hidden＝使用者捲不動）、`listSession.prefetch`（每次補頁的 origin 與當下 top/B）、
  `listSession.scrollApply`（吸收或寫入的決策）、`listSession.loading`；看板列表對應 `boardList.fetch`／`boardList.scrollApply`。
  判讀：「卡住」先看有沒有 `touch` 卻沒有 `list.scroll`（捲不動，查 `ov`）、`prefetch` 的 top 是否隨補頁增加、
  `write` 之後的 `list.scroll` 是否被蓋回去。
- **Home/End 一律走 server，且直送原生鍵**（2026-09-05 使用者決定「真的直通原生」）：
  End→`_requestEnd`（`ESC[4~`，read.c:898-902 `KEY_END`/`$` → `new_ln = last_line`，
  **含置底文**）；Home→`_requestHome`（`ESC[1~`，read.c:893-896 `KEY_HOME` →
  `new_ln = 0`）。onDone 確認 edge → 本地套 End/Home（`_anchorOverride` ＋ reveal）。
  - **零回應由 `fullRepaint` 兜住**：單發 End 在游標已於底端時 PTT 一個 byte 都不送
    （live-tested），而 queue 對 `fullRepaint` 送的是「鍵 ＋ Ctrl-L」，igetch 的全域
    熱鍵保證回一個完整幀給 expect 判（協定 §6）。這正是舊碼繞去 `99999999` ＋ Enter
    的唯一理由，而 `open-pinned-end` 早就用同一招。順帶：跳號的 `search_num(ch, last_line)`
    夾到的也是含置底的 `last_line`（舊 read.c NEWDIRECT 分支／newui `read.c#read_loader`），超大號
    會落在最後一個 ★ 列——舊文件寫「只夾到最大編號文章」是錯的。
  - **前景優先，不再靜默丟棄**：舊碼開頭 `if (!this._queue.idle) return;` 讓佇列忙碌時
    整個按鍵零 byte 消失（見不變量 18）。現在改為 `flushPendingKind('prefetch')` ＋
    `expedite(250)` ＋ 排在在飛的那筆後面（**不 flush 它**，不變量 7），並
    `_setLoading(true)`。連按用 `queue.hasKind('jump-')` 去重；
    還沒落地就按 Enter ⇒ 記下來等落地再開（`_openWaitsForJump`；直接開會開到按 End 之前選的那一篇），看板列表同樣；`_prunePivotOverride`
    改在 `cmd.onSend` 才設（排隊期間設會讓那筆 prefetch 的 prune 用到錯的樞紐）。
  - **交換條件**：Home/End 從此每次一趟 round-trip（實測 ~100ms），沒有「邊已確認就
    本地瞬移」的快路徑。換掉的是「`_edgeUp`/`_edgeDown` 被誤設 ⇒ End 只跳到 buffer
    末列而不是板尾」這一類狀態相依的失效。
  - **落點頁必須真的進緩衝**：onDone 的「本地套 End/Home」拿的是
    `_sequence()` 的首/末位置，所以落點頁被 evict/prune 丟掉時它就落在**舊緩衝**的
    邊上（使用者體感＝「只移到列表頂/底部」），接著 demand prefetch 還會用舊邊界
    當 anchor 跳號把 server 游標一起拉回舊位置。三道守門見不變量 19。
  - 看板列表（`board_list_session.js`）一字不差地照做（board.c:1768/1830 CONFIRMED；newui
    `board.c#board_cmd_home/end`），前綴用 `BRD_CMD_PREFIX`。
- **pinned 門控**：置底列只在 `_edgeDown`（已確認板尾）時進導航序列（native：置底只存在
  last page）→ 舊文區往下讀不會先看到置底文。seed/resume 時畫面含 ★ ⇒ `_edgeDown=true`。
- **缺口 prune**：序號是連續整數，`pruneListToSegment` 在 accumulate（merge 後、**evict 前**）
  只留 pivot 所在連續段，視窗永不跨缺口。pivot＝`session.prunePivot()`：平常＝selection；
  End jump 在途＝null（留最大段）；Home jump＝1。**far-jump 必設 `_prunePivotOverride`**，
  否則 prune 會把剛抓到的目標頁丟掉。而 `evictPivot()` **必須讀同一個覆寫**，
  「prune 先、evict 後」的順序也是契約——兩者的理由見不變量 19。
- demand：視口頂/底距 buffer 邊 **< 2×bodyRows（兩頁）** 即補（方向性，方向由 scrollTop
  的變化量推導；chain 不跨來源 fill/key）。到邊等待＝右下「讀取中…」指示
  （`view.setListLoading`；prefetch onDone/markEdge 清除）。
  - **捲不動時也要補頁**（`onWheelAtEdge`，`App.mouse_scroll` 在放行給瀏覽器之前呼叫）：
    demand 由 scroll 事件驅動，而 buffer 只有一頁時內容高＝視口高 ⇒ **零可捲距離 ⇒ 沒有
    scroll 事件**，使用者往上滾會看到畫面不動也不補頁（剛進板的常態）。到邊的滾輪本身
    就是「請給我更多」。補進來的舊文接在上方，畫面**刻意不動**（不變量 6），要再滾一次
    才會往上看到它們。守護：`list_session.test.js`「滾輪到邊即請求」＋ live spec 的
    「滾輪原生捲動本地執行」。
- **滑鼠**：座標一律先換成**渲染後**的列號（`clientToPos` 對 body 區用
  `floor((y - bodyTop + scrollTop×scaleY)/rowH)`），再經 `LIST_HEADER_ROWS`（=3）換算
  body index ＝**序列位置**，用 `getListView().seq[idx]` 反查絕對索引。
  - hover → `term_view.onListMouseMove`：只有「body 區且 idx < seq.length（非補列）」才
    上游標底色；`cursor:pointer` 另需 `mouseLeftClick` 且落在可點區（列表起點以右、
    總開關關＝整列，`mouse_regions.clickableColStart`）—— **底色的範圍與可點區相同、
    條件不同**（底色不看 `mouseLeftClick`），與原生一致。整條路徑受總開關
    `useMouseBrowsing` gate；frozen 一律清掉。**不得走 `term_buf.onMouse_move`**。
  - 左鍵單擊 → `ListSession.onMouseClick(renderRow, col)`：寫回序號錨 → `_forceRedraw`
    → 走鍵盤同一條 reducer（`open`／`open-pinned`）＋ `_beginOpen`。**永遠不得放行到
    `App.onMouse_click`**（那條依 `buf.mouseAction` 與 server 幾何直送
    `\x1b[A`×N+`\r`，座標不對應且繞過 CommandQueue）。非 active／frozen 時吞掉＋提示。
- header/footer 快取：accumulate 時從「像 clean-list 的 live 幀」更新（row0 是文章列表標題列（`screen_titles.isArticleListTitleRow`：有《板名》或左段是 `【板主:…】`／`【徵求中】`——《板名》會被 server 省略，protocol §3）＋row2 含 編號 → header；底列 caption 是文章列表 → footer，判定 `screen_captions.js#isArticleListFooter`，新舊 caption 見 protocol §11.10）——跳號空底列不會污染 footer 快取。

## 狀態機（reducer＝`transitionListSession`，unit 全枚舉為準）

states：`idle → active ⇄ functionMode`；`active → opening → suspended → active`。
`listRenderMode` 映射：active→buffer、opening→frozen、其餘→native。**例外：passthrough 的 sync 腿、leave/jump 交易、以及 A 類鍵的凍結交易（`native-inplace`，全程）期間 state=functionMode 但 render=frozen**——frozen∧functionMode 時 onKeyDown 吞所有鍵（含淡出提示「指令處理中」——**吞鍵不得無聲**）。

- idle：clean-list ∧ pref ∧ rows==24 ∧ `!buf.startedEasyReading` → active（seed＋start-fill）。engage 守門不用 `view.useEasyReadingMode`（article ER 離篇後仍 latch true）。
- active：clean-list 板名同→continue-fill；異→rebuild；article→suspended；**menu→idle cleanup**（離板可與 in-flight prefetch 的 jump 重繪交錯：jump settle 先把 functionMode 彈回 active，menu settle 若走 catch-all 進 functionMode 會因靜止畫面無下一個 settle 而卡死）；prompt/transient ∧ 無 in-flight ∧ **不在 resume grace 內**→functionMode **＋banner**（`withinResumeGrace`＝剛從原生自動回好讀後 `RESUME_GRACE_MS=400` 內：server 的殘餘半繪／prompt 收尾幀還在路上，打到 catch-all 就是「剛回好讀又被踢回原生」，不變量 N4，與 `consumed` 放寬同型）（失敗顯性化：`isWaterballSettle` 命中（protocol §9 底列 ◆ 指紋）→水球專屬措辭，否則通用「畫面偏離列表」；顯式入口不出 banner——`_enterFunctionMode(facts)` 只在 facts 非 null 時顯示）；有 in-flight→stay。交易 onFail 一律 `_degradeToNative(訊息)`＝banner＋原生鏡像。
- key（active）：nav（↑↓jk/PgUp/PgDn/Home/End → read.c op）；Enter/→＝opening（selectedNum 有值→begin-open；null＝pinned→begin-open-pinned）；數字＝jump-digit（overlay 收參）；`←`/q/e＝leave 交易（**先 sync-jump 同步 server 游標再送離板鍵**——pttbbs getkeep 記 REAL cursor，不 sync 則再進板落點錯；`_serverNum` 快路徑同 passthrough，共用 `_enqueueCursorSyncJump`）；**A 類鍵（`INPLACE_KEYS`）＝keyClass `native-inplace` → `_beginInplaceTransaction`：凍結交易，全程不切原生**；**其餘鍵（`v` `/` `s` `Z`…）＝keyClass `passthrough` → `_beginNativePassthrough`：一鍵切原生＋代送**（`term_keyboard.keyEventToBytes` 轉 bytes，非 ASCII 單字元 `u2b`）。pref `enableListNativeAutoResume` 關掉時 A 類整組落回 `passthrough`。
- opening：settle 等 article；timeout→functionMode 自癒；期間吞所有鍵。
- functionMode：新事件 **`resume-probe`**（靜置探針合成，見下）→ `holdReason==='passthrough'` ∧ 無 in-flight ∧ clean-list ∧ hasNumberedRow ∧ engageEligible 時 →active（`landedNumInBuffer ∧ 板名同`→resume；否則＋rebuild），其餘一律 stay。clean-list **settle**→**`holdReason` 非 null（passthrough/external）時 stay 鏡像**（settle 本身永不解除 hold——一個回應可能 settle 兩次，第一個 settle 內容已新、游標還在舊位置，在它上面 resume 會採用到錯的落點）；無 hold（leave/jump 交易）→active（landedNum∈buffer ∧ 板名同→resume；否則＋rebuild）；article→suspended；menu→idle cleanup。**enter-function-mode（passthrough/自癒/降級——原生 excursion）在 action 層清 `_boardName`** → 回 clean-list 必走 rebuild 分支（不變量 15）；只有保留 `_boardName` 的 frozen 交易（leave/jump）可走純 resume 快路徑；passthrough 屬原生 excursion → 黏性停原生；經 article/menu 回好讀時因 `_boardName` 已清必 rebuild。
- suspended：clean-list ∧ 落點在緩衝 ∧ 板名同→**`resume-in-place`**（只採用落地幀的游標，**捲動錨一律不動**——文章期間視口不在 DOM 上，錨本來就是使用者離開前的那一個，不變量 N6）；否則 `resume-buffer`＋`rebuild`（畫面要換一份，重新錨定）；menu→idle。
- 任意：pref-off/斷線→cleanup。

### 落地即回好讀（`resumeOnLanding`；pref `enableListNativeAutoResume`）

多步序列（`_beginPassthroughBytes(steps, { resumeOnLanding: true })`，經 `submitSerializedSteps` 的 `opts.resumeOnLanding` 傳入）
改走 `_beginLandingTransaction`：形狀同 A 類凍結交易（frozen＋可選 sync 腿＋逐步送真鍵，步驟改用凍結交易的快速失敗預算；
比一般按鍵慢的步驟自帶 `timeoutMs`／`probeTimeoutMs`／`hardTimeoutMs`，例：進板與搜尋送出用 `aid_navigation.SLOW_STEP_BUDGET`，
在飛那一步的 hard＋probe 會撐長凍結後盾 `_frozenStepBudgetMs`，否則後盾 2.5s 會比命令自己的逾時先把畫面降級），
最後一步的 expect 判定的那一幀交給 `_resumeFromLanding`：條件與 `resume-probe` 逐條相同（clean-list ∧ hasNumberedRow ∧ engageEligible），
**只差不等 `RESUME_QUIET_MS`** ⇒ `resume-buffer`+`rebuild`（rebuild 前照樣 `_adoptPendingViewport`）；不合格 ⇒ `_enterFunctionMode`（passthrough hold，退回探針）。
任一步 onFail 而畫面仍凍著 ⇒ 切原生（N8）。

可以不等靜置的前提＝**最後一步的落點能證明游標是 server 這次 park 的**，二選一：
- 最後一步從 prompt 送出（getdata、CompleteBoard、跳號的「跳至第幾項」）：送出前游標停在 prompt 那一列的行中，落地幀要過
  clean-list 就得游標在編號列行首（N9）⇒ 必是 server 重畫完才 park 的，洞 3（settle 兩次、游標還在舊位置）不成立；
- 最後一步的 expect 本身自證游標：舊位置能過指紋就代表跟真落點同一列（End 的 `endLanded`＝游標在最後一列非空列）。

做不到的步驟（PgUp 的 `pageLanded` 只看「在條目區」）標 `trustLanding: false`：它若成了最後一步，落地幀當 null ⇒ 退回探針。
**整條序列都不符合的不要 opt in**（例：游標本來就在列表上的多步翻頁）。目前用的：右鍵「前已讀後未讀」、「設為全部已讀」、
重新整理（文章列表 `s<本板>⏎`）、搜尋彈窗送出（`/` `a` `Z` `s` → 關鍵字⏎；第二步 expect＝prompt 消失，回顯幀不算）、
跳到第一篇未讀（End → PgUp… → `<編號>⏎`，PgUp 標 `trustLanding:false`）。看板列表的重新整理（`/` → ⏎）走
`board_list_session._beginLandingTransaction`，同一個合約，落地 ⇒ `seed`＋`start-fill`。
實測三道命令 218ms 就做完，舊流程卻是「切原生 → 空等探針 250ms → 切回」，
使用者看到畫面翻面兩次。守護：`reading_record_list.test.js`／`reading_record_board_list.test.js`「落地即回」兩組
（不推進計時器就斷言回到好讀）、offline `list_landing_resume.offline.spec.js`（真 F5：送出板名時仍凍著、全程沒有原生幀）。

### 蓋在列表上的來回（`beginOverlayTrip`／`endOverlayTrip`，看名片）

PTT 自己存、還原整個畫面的功能（`^U`，`talk.c#talk_key_hook` 的 `scr_dump`／`scr_restore`）做完，列表內容與真游標都沒動過
⇒ 凍住畫面（同凍結交易）→ 呼叫端自己在共用佇列排命令、中途看畫面決定怎麼退 → 退回同一個板就 `_resumeInPlace({ keepView: true })`：
只記真游標，**選取與捲動錨都不動**、不重建。不必先同步游標（那個人的帳號是打進去的，跟游標列無關），也不看
`enableListNativeAutoResume`（全程沒有切原生）。退回來的不是同一個板、或停在別的畫面 ⇒ 切原生鏡像，交給靜置探針。
**會重寫列表的功能不可以用**（真游標、已讀標記、編號空間會變的走上面兩種）。守護 `user_card.test.js`「從列表好讀看名片」。

### 靜置探針（`resume-probe`，2026-09-03；pref `enableListNativeAutoResume`）

`holdReason === 'passthrough'` 期間維護一個計時器（`_scheduleResumeProbe`）：

- **排定於**：進入 hold 當下、每一次 settle、每一次使用者送 byte（`noteNativeInput()`）。
- **取消於**：`holdReason` 不再是 `'passthrough'`（resume／seed／handoff／cleanup 都會清）、pref 關掉。
- **到點時不看事件、直接量當下畫面**（`_collectFacts(null)`，形狀同 `evaluateNow`），
  **只讀不寫**（不變量 N2：不送 byte、不排命令、不改錨），唯一輸出是一個合成事件。

它只堵三個判定漏洞，**不是體感旋鈕**：

| 條件 | 堵哪個洞 |
|---|---|
| `facts.kind === 'clean-list'`（其中的 `curX <= 1`） | 洞 1：PTT 還在等輸入的畫面。**`curX <= 1` 是本功能的承重牆**（不變量 N9）——`v` 的 getdata prompt 畫在 row 22、游標停在提示字後面；`vmsg`/`pressanykey` 的框在 row 23；編輯器／說明根本沒有文章列表 caption 的 footer。放寬它＝使用者在原生 prompt 打字時畫面被搶 |
| `!queue.inFlightKind` | 洞 2：命令還在線上。`native-key` 的 expect 恆真 ⇒ idle 來得比「PTT 真的做完」早，所以還要下面那條 |
| `now - max(_lastServerActivityAt, _lastUserByteAt) >= RESUME_QUIET_MS(250)` | 洞 3：**一個回應會 settle 兩次**（`term_buf.js`：內容視窗與游標 park 視窗跨過 `SETTLE_MS` 時）。第一個 settle 的內容已是新清單、游標卻還在舊位置，在它上面 resume 會採用到**錯的落點**（游標跳列）。所以要等「畫面真的不動了」而不是「使用者不動了」。值沿用 `CMD_PROBE_AFTER_MS`，**不要另開新數字、不要拿它調手感** |
| `hasNumberedRow` | 不變量 17 |
| `engageEligible` | 母開關／rows==24／不在讀文中 |

`_lastServerActivityAt` 掛在 settle 上（settle 本身就是「server 活動後靜止 `SETTLE_MS`」）——
**不要**去 `term_buf` 另開 hook，那會踩到不變量 2/2b。
`_lastUserByteAt` 的觀測點必須**繞過所有權層**（原生鏡像時 `activeListSession()` 回 null，
而那正是要記的那段時間）：`term_view.onKeyDown`／`term_view.onTextInput`／
`App.onPasteDone`／`App.onFunctionKey` 四處**無條件**呼叫 `App.noteListNativeInput()`。

回復當下 `flashListHint('操作完成，已回到好讀列表')`——換畫面永不靜默（不變量 N7）。

## 關鍵不變量（違反即復發）

1. **零內容 settle 不驅動轉移**：`_onScreenSettled` 開頭 `changedRows.size===0 → return`（本地 `_forceRedraw` 也 re-arm settle）。
2. **`_settleChangedRows` 只在 server 寫入點 add**（統一走 `_touchRows`），不可掛 `lineChangeds`。`needUpdate` 已於 2026-08 去 sticky ⇒ `lineChangeds` 現在**是**真的 dirty 集合，但視窗與語意都不對：它由 `term_view.redraw` 清除（一個 settle 視窗可跨多次 redraw），而且本地強制重繪（`lineChangeds.fill(true)`）會餵它，混進去就是 2b 的「按住 nav 鍵永遠不 settle」。
2b. **settle timer 只由 server 活動 re-arm**（`_serverActivity`：`_touchRows`＋游標 escape 的 posChanged；notify 的 changed 分支 gated）。本地 `_forceRedraw` 不得推遲 pending settle——否則按住 nav 鍵（~30ms 一次重繪）永遠不 settle → queue expect 餓死 → prefetch timeout →「按住 PgUp 無效」＋ markEdge 假邊界（置底文顯示異常的來源）。守護：`settle_gating.test.js`。
3. **跳號回應 settle 底列是空的**（classify=transient 永不 clean-list）→ jump 類 expect 用「park 在 entry 區 col≤1 ∧ 游標列=目標序號」。`_requestEnd` 落點可為置底列（cursorRowNum null 也接受）；**prefetch 向下翻頁腿同理**：真板尾 PgDn 游標落置底列（cursorRowNum null ∧ clean-list）＝`{edge, landed:null}`，不可 miss——miss 的 hard timeout 會讓 \f 探針回應變無主 settle → catch-all 誤降級「畫面偏離列表格式」。向上腿 null 仍 false（置底只在板尾）。另有三道放寬，皆為「板尾/完成幀的無主 settle 不得誤降級」：
   - (a) `classifyListScreen` 板尾短頁規則——編號列 <3 時，若游標列本身是列表形（編號/loose/置底/刪除）∧ entry 區每個非空列都是列表形 → 仍 clean-list（板尾最後一頁可能只剩 1 列編號＋置底＋空白；舊 `●` 游標蓋掉最高位時僅 loose 可讀，新 `>` 游標 strict/loose 同值——**loose 仍須 strip `>`**，否則此規則失效、板尾無主 settle 全數誤降級）。
   - (b) prefetch 翻頁腿 expect 第二道防線——facts 非 clean-list 但 park（entry 區 col≤1）∧ cursorRowNum 相對 base 位移確定 → 照收 moved/edge（null 在 transient 幀不得判 edge，等探針幀）。
   - (c) **consumed 標記**——`queue.onSettle` 回傳 `'done'|'miss'|null`，settle event 帶 `consumed`，active 的 prompt/transient catch-all 對 consumed settle 一律 stay（完成當下 inFlightKind 已 post-account 成 null，板尾 edge 探針幀＝jump-park 後底列空的 transient，會被當無主 settle 誤降級 functionMode＋黏性 hold）。miss 也算 consumed（onFail 自己善後，否則 catch-all double-banner）。
   守護：`list_session.test.js`「板尾短頁」×3、「transient 幀但 park 指紋」、「被完成指令消費的 settle」（真 CommandQueue 全鏈）＋reducer 枚舉 consumed case＋`command_queue.test.js` onSettle 回傳三態。
4. demand 只朝移動方向。
5. pinned map key＝`pinnedRowKey`（author|title）；`_pinnedKeyAt` 必須同函式。游標停置底列（有★）仍收錄、游標格還原空白（`blankListCursorMark`，依 `row[0].isLeadByte` 判 1 格（`>`）或 2 格（`●`））；無★游標列排除。**loose-parse guard**：`parseListArticleNumLoose`（**只 strip 游標標記 `●`/`>` ＋空白、不 strip `★`**，之後有行首數字）非 null 的列永不進 pinned map——mid-response 幀（jump 回應寫入中）游標標記可畫在非 cur_y 列，該列 num 無法回推＋作者欄有效會誤檔成置底，標記未還原永久殘留（●52880 污染 bug）。**不得 strip `★`**：★ 之後緊接推文數欄，常為純整數（`★    4 …`、`★   35 …`——無 m/M/=/+ 標記的公告），strip ★ 會露出推文數→pinned 列被誤判成編號列而排除→該公告固定消失（使用者實測「部分置底文固定消失」）；★ 天生屏蔽推文數（`^(\d+)` 不 match 仍以 ★ 開頭的列）。守護：`comment_parse.test.js`（純數字推文數→null）＋`list_accumulate.test.js`（純數字推文數置底列收錄）。
5b. **frozen 讓位 pageState 3**（redraw list 分支條件 `pageState !== 3`）。
5c. **`accumulateListLines` 只掃 entry 區 `[LIST_HEADER_ROWS, rows-2]`**（與看板列表、list_session 各掃描點同範圍）。標題列會通過 `isPinnedListRow`：PttCurrent row 0 前 17 字 4 個全形 ⇒ realign 後作者欄切到敘述「Current」的 `C` ⇒ 被收成置底文、排在序列最尾，點它走 open-pinned 然後 timeout 降級。只在「標題列 col 28 附近恰為 ASCII」的看板發作。守護：`list_accumulate.test.js`「看板標題列不得被當成置底文收錄」。
5c. **預讀＝錨定命令對或鏈式單腿**：首次＝jump 到 `bufferEdgeNum(方向)` → PgUp/PgDn；同方向連補＝`_chainState={dir,lastLanded}` 跳過 jump 直送翻頁（moved/edge 判準改以 lastLanded 為基準——PgDn 落新頁**頂**、anchor 在新頁**底**，用 anchor 等值判 edge 會誤判）。**鏈失效點必須齊全**（漏一個＝錯位翻頁）：所有 flush 呼叫點、任何非 prefetch enqueue（End/Home/open/passthrough）、無 in-flight 的 server settle（`_onScreenSettled` 在 `queue.onSettle` **前**檢查）、seed/rebuild/resume/cleanup、markEdge、noteEvicted。錨定失敗 onFail flush。回退開關＝`_chainState` 恆 null。offline 門控支援省略的同位置 jump（replay.js「先餵 jump 回應再餵翻頁」分支）。
6. 選取以序號為身分；pinned 選取以標題 key；**視口頂同理以 `_topNum`／`_topPinnedKey`
   錨定**——prepend/evict 不動畫面（PgUp 不被新文往下擠的機制）。原生捲動下的形式＝
   「重繪前 `captureScrollAnchor` 從 scrollTop 擷取錨、重繪後 `applyScrollAfterRender`
   把錨換算回 scrollTop」，列高恆定所以是一次乘法。守護：`list_session.test.js`
   「錨定還原」（prepend 20 列 ⇒ scrollTop 恰 +20 列；evict 10 列 ⇒ 恰 -10 列；錨遺失
   三層退路）＋ offline e2e「demand 落地後視口第一列的序號不變」。
6b. **evict 的樞紐＝視口，不是選取**（`ListSession.evictPivot()`＝`_topNum`，退路才是
   `_selectedNum`）。游標與捲動解耦後使用者可以把畫面捲到離游標兩百多列外，樞紐若還
   綁著選取，撞到 `MAX_LIST_ROWS` 時被丟掉的正是**眼前那一段**（症狀：列突然消失、
   畫面跳）。**刻意不做「選取那一列一定留著」**：留一列孤島會讓 buffer 不連續，隨後
   的 `pruneListToSegment` 本來就會把它丟掉；選取被淘汰的降級是既有且正確的
   （`_cursorPos` snap 到最近存活列，開文走序號 jump 不依賴 buffer）。守護：
   `list_session.test.js`「evictListBuffer」＋「evictPivot」。
6c. **錨的真相源是 DOM 的 scrollTop —— 但只有 `.listBodyView` 還在 DOM 上時才成立。**
   視口節點是 `ScreenController._bodyView` 上的常駐快取；切到文章／原生鏡像時
   `_patchRows` 把它移出容器（節點還在，只是 detached），而 **detached 節點的
   scrollTop 恆為 0**——那是「沒有資訊」，不是「捲到最上面」。兩道防線：
   - `captureScrollAnchor` 開頭問 `screen.hasListViewport()`，false 就整幀不擷取。
   - 凡是「這一幀的錨由 action 指定」的路徑都要設 `_anchorOverride`：`_requestEnd`／
     `_requestHome`／**`_resumeBuffer`**（退文回列表）。錨的三個欄位
     （`_topNum`/`_topPinnedKey`/`_scrollFrac`）一律一起重設，同 `_seedAnchors`。
   漏掉任一道的症狀＝**退出文章後視野跑掉**：`_resumeBuffer` 剛採用的 server 落點
   被緊接著的 `_forceRedraw` 那一幀覆寫成序列位置 0，畫面跳到緩衝最舊那一列、剛讀
   的文章捲出視野（緩衝只有一頁時 0 剛好正確 ⇒ 症狀「有時候」）。另一半：程式化定位（補償寫入／instant reveal）必須
   同步 `_lastScrollTop`，否則它引發的 scroll 事件會被 `_onScrollFrame` 讀成
   「使用者往下捲」而偷送一次反方向 demand（違反不變量 4）。
   守護：`list_session.test.js`「退文回列表：視野停在 server 落點那一頁」三條＋
   「視口不在 DOM 上（文章期間）→ 完全不動錨」，`render_list_scroll.test.js`
   「hasListViewport()」。**offline e2e 的 cchat-list-nav 卷測不到這條**：它錄的開文
   目標恰好是緩衝最舊一篇 ⇒ 落點頁頂＝序列位置 0，覆寫與否同值。
7. 預讀 timeout＝良性到邊；開文 timeout＝functionMode 自癒；flush 靜默（**flush 不觸發 onFail → `_prunePivotOverride` 要在 flush 出口手動重置**）。timeout 一律只是 **\f 探針觸發器**（`command_queue.js`），非訊號（**勿再引入 RTT 自適應 timeout**）。**交易前導用 `flushPending`（保留 in-flight 配對，序列化排隊）**；全量 `flush` 只准在退原生鏡像路徑（`_enterFunctionMode`/`_handoffArticle`/`_cleanup`）——flush 掉 in-flight 會讓在線回應變無主 settle、提早滿足下一交易的 expect（live race）。prefetch anchor onFail 用 `flushPendingKind('prefetch')`，不誤殺排隊中的交易。
7b. **凍結延遲必須有界**（2026-08「畫面停住、顯示處理中，過一陣子才復原」）。三道，缺一即復發：
   - **`_timedOut` 的探針分支只重新武裝 soft**（`probeTimeoutMs` 預設 2000），**不得 `_armBoth`**——舊碼在探針時重給一份完整 hard ⇒ 單一命令最壞 2×hard（~20s）。hard 是送出當下就定死的絕對截止。上限＝`max(hard, soft+probe)`。
   - **前景交易凍結畫面時要 `queue.expedite(250)` 催 in-flight 的背景 prefetch**（`_expediteBackground`，只對 `kind` 以 `prefetch` 開頭者；`_freezeForTransaction`/`_beginOpen`/`_beginOpenPinned` 三處）。`_freezeForTransaction` 只 `flushPending`（不變量 7 禁止 flush in-flight）⇒ 交易只是排進 pending，畫面卻已 frozen＋吞鍵，得等背景 prefetch 走完整個 soft/hard 預算才送出第一個 byte（連按翻頁後開文／離板必踩）。`expedite` 只縮短 soft → 觸發既有 `\f` 探針（必有回應），**刻意不提前 `_finish`**（提前 finish＝無主 settle，正是不變量 7 的 live race）。
   - **全面快速失敗預算**：PTT 正常 RTT 約 90ms＋`SETTLE_MS` 50ms，超過這個量級的沉默就該馬上問一次，而不是坐等秒級 timeout。列表側具名常數（`list_session.js`）：`CMD_PROBE_AFTER_MS=250`（soft＝探針觸發器）、`CMD_PROBE_WINDOW_MS=600`、`CMD_HARD_MS=1200`；背景 prefetch 同樣 250/600 但 `PREFETCH_HARD_MS=1500`。**例外：`native-key`／`native-paste`／`native-input` 維持 `NATIVE_PASSTHROUGH_MS=3000`**——它們不凍畫面（原生鏡像已在畫面上），唯一職責是撐住 functionMode 的 settle 吸收直到自己的回應落地，砍短就是 state churn。舊的「縮 soft 會提高 markEdge 假邊界風險」由不變量 7g 的完整幀守門抵銷。
   守護：`command_queue.test.js`「探針不得重新武裝 hard」「expedite …不提前 finish」＋`list_session.test.js`「背景 prefetch 在線時開文」＋`list_command_budget.test.js`（表格式：每一腿的預算與 \f 契約）。
7c. **frozen 看門狗＝「無進展」計時**（`_armFrozenWatchdog`，`FROZEN_WATCHDOG_MS=2500`，**每完成一腿（`queue.onSettle` 回 `'done'`）就重新武裝**，`_freezeForTransaction`/`_beginOpen`/`_beginOpenPinned` 武裝，只 `_cleanup` 拆）：任何「回呼從未觸發」或「reducer 對該事件無轉移」的路徑都會永久 frozen＝畫面永遠不重繪＋全吞鍵。已知洞：`_openFailed` 的 `open-timeout` 只有 `opening` 有轉移，其他狀態 `return stay` ⇒ actions 空。到期若仍 frozen／opening → `_degradeToNative('指令逾時…')`。不在 frozen 時＝no-op ⇒ 不需在每個解凍點清除。**改成「有進展就重算」是把 12s 砍到 2.5s 的前提**：`_beginOpenPinned` 一次交易可能排十幾腿（每列一個 `open-pinned-step`），固定絕對上限會誤殺合法的多腿開文。
7d. **「讀取中…」膠囊的擁有權**：`_moveSelection` 在到邊且 queue 非 idle 時 `_setLoading(true)`，**其 serverOp 出口 `_requestEnd`/`_requestHome` 的 onDone 與 onFail 都必須 `_setLoading(false)`**——onDone 會設 `_edgeUp/_edgeDown`，之後不再重新評估該分支 ⇒ 膠囊永久卡在右下角直到開文／切原生／離板。↑ 在 buffer 頂端的 wrap 語意就會送 `jump-end`，極易踩到。
7e. **共用 queue 的 `flush()` 靜默會洩漏別人的旗標**：`CommandQueue` 由 ListSession 與 `AidNavigation` 共用，list 的 `_cleanup`/`_enterFunctionMode`/`_handoffArticle`/斷線都 `flush()`（不呼叫 onFail）⇒ in-flight 的 AID 命令被丟掉、`aidNavigation.active` 永遠 true ⇒ `term_view.onKeyDown` 吞掉**全部**鍵盤並一直閃「AID 跳文中」，無法自行復原。修法＝命令層 opt-in 的 `onFlushed`（flush 對其他命令仍靜默）。守護：`aid_navigation.test.js`。
7e-2. **斷線之後排進佇列的命令不可以活到新連線**：關掉的線路吃掉它的鍵、它自己卻還在等（線路靜默寬限最長 4 秒），重連後登入畫面的第一幀被當成回應 ⇒ 下一步 `s<板名>⏎` 打進帳號欄。
   入口先問 `serialized_op_gate.disconnectedNow`（AID 跳文 `_cannotStart`、`submitSearch`／`submitSerializedSteps`、看板補全），不排、提示 `disconnectedHint()`；
   漏網的由 `App.onConnect` 在線路接通前 `queue.dropForNewConnection()` 清掉，在飛與排隊中的都通知（`onFlushed`，沒有就 `onFail('disconnected')`），回呼裡接著排的不送。守護：`command_queue.test.js`「dropForNewConnection」、`app_feature_isolation.test.js`。
7f. **診斷**：`CommandQueue` 的 `opts.onEvent` 接到 `app.debugRecorder?.log('queue.'+name, info)`（`pttchrome.jsx`），info 帶 `{kind, sinceSentMs, pendingLen, probed}`。recorder 預設 null＝零成本；下次回報卡住時請對方按 Debug 錄製鈕重現，時間軸直接指出哪個 kind 卡住、多久、done/miss/timeout。
7g. **跳號腿一律 `fullRepaint: true`，且 miss 只能由完整幀定讞**（2026-08-25「開文偶發凍四秒」）。兩半缺一不可：
   - **零回應跳號**：跳到真游標**已經所在**的序號時畫面零差異 ⇒ server 不寫任何一格 ⇒ `term_buf` 的 settle timer 只由 server 活動 re-arm（不變量 2b）⇒ 沒 settle ⇒ expect 永不被評估，只能苦等軟逾時。（**2026-09 起「零回應」不再等於「零 byte」**：PTT 的 DEC 2026 同步輸出讓每個 `doupdate()` 都吐一對 `ESC[?2026h/l`，連 `!ft.dirty` 早退也吐 ⇒ 線上會看到 16 bytes。但那兩條序列不觸發 `_touchRows`／`posChanged` ⇒ **依然零 settle**，所以下面的結論與 `fullRepaint` 解法完全不變。細節見 `docs/pttbbs-screen-protocol.md` §1.1。）prefetch 錨定腿剛把游標跳到 2381，open-jump 又跳 2381 ⇒ 凍 4094ms（其中 4002ms 純空等）。→ **keys 形如 `<數字>\r` 的每一腿都必須 `fullRepaint: true`**（目前八腿：`open-jump`、`open-pinned-jump`、`jump-number`、`jump-end`、`jump-home`、`prefetch-anchor-*`、`native-sync-jump`、`leave-sync-jump`），另加 `open-pinned-end`（游標已在底部時 End 同樣零回應）。**expect 不變**：協定 §6 M1——`redrawwin` 重繪的是 server 虛擬螢幕「現狀」，跳號後底列仍空 ⇒ 永遠不會變成 clean-list，park 指紋（不變量 3）仍是唯一判準。**翻頁腿（`prefetch-up/down`）刻意不掛**：有動的翻頁本來就確定性回應，附 \f 只是流量×2；`native-key`／`native-paste`／`native-input` 也不掛（bytes 是使用者任意輸入，且 §8.2 明訂 `view_postinfo` 這類交易不可帶 `fullRepaint`）。
   - **`isCompleteFrame` 守門**（`command_queue.js` 可注入，預設 `() => true`；`pttchrome.jsx` 注入 `changedRows.size >= rows`）：探針從 4000ms 提前到 250ms 之後，「探針送出後的下一個 settle 就是探針的答案」不再成立——慢速連線上指令自己的真回應常常晚於探針才到，而**部分幀不是「我在哪」的答案**。沒這道守門，那種幀會被判定讞 miss → 常態誤降級原生。判準來源：\f 的 `redrawwin` 回應固定以 `ESC[H ESC[2J` 開頭，而 `term_buf` 的 erase-display `case 2` 走 `_touchRows(0, rows-1)` ⇒ 全螢幕清除必然讓 `changedRows` 涵蓋所有列。非完整幀改用**探針窗**重新武裝並計數，上限 `MAX_PROBE_EXTENSIONS=1`（最壞 ≈ 250+600+600，仍在 2500ms 看門狗之內，沒有無限延長的路）。守門失效的退路是 hard timeout → `onFail('timeout')`，只可能把 miss 延後到硬上限，**不可能卡死**。
7g-2. **回應已到、還沒判讀時不判逾時**（`command_queue.js` 的 `hasUnsettledOutput`，App 接 `term_buf.hasUnsettledOutput`）：資料寫進緩衝後要再過
   notify 30ms＋settle 50ms 才輪到 expect，逾時計時器卻是送出時就排好的 ⇒ 主執行緒卡超過約 1.1 秒（手機切回 App、機器忙）時逾時先跑，
   列表操作明明成功卻提示失敗、切回原生。判失敗的當下還有沒判讀的輸出就再等 150ms、最多 3 次；沒有未判讀的輸出時預算不變。
   守護 `command_queue.test.js`「回應已收到但還沒 settle 時不判逾時」、`term_buf_settle_snapshot.test.js`「hasUnsettledOutput」。
7h. **線路靜默寬限**（`command_queue.js` 的 `stallCapMs`，App 接 `LINK_STALL_CAP_MS=4000`）：命令送出後**一個 byte 都沒收到**（`App.onData` → `queue.noteRecv()`），
   探針窗與 hard 到期都不判 timeout，等到「送出起算 4000ms」才照舊 `onFail('timeout')`。量到的事實（手機 APK）：行動網路閒置一下之後的第一個命令，
   回應 1.1～2.0 秒後才整包到、內容正確，緊接著的命令只要十幾 ms；7b 的 250/600/1200 會在 850ms 把**每一個**前景交易判逾時降級
   （點卡片開文、返回鍵離開列表全失敗，使用者的動作丟掉）。這**不違反「勿再引入 RTT 自適應 timeout」**：判定仍只看內容、計時仍只觸發探針；
   它只區分「有回但不是答案」（照舊快速 miss／timeout）與「完全沒聲音」（降級也看不到新東西）。界線：收過任何 byte、`probe:false`、
   被 `expedite` 催過的背景命令都不享有（已在寬限裡等的被催 ⇒ 短窗後讓線）。凍結後盾（7c）到期時 `queue.stallWaitMs()>0` ⇒ 往後挪到寬限用完＋200ms
   （`_setFrozenWatchdog`，兩種列表 session 同一條規則），否則 2.5s 後盾會先降級。死線最壞多凍到 4s 再降級。
   守護：`command_queue.test.js`「線路靜默寬限」、`list_command_budget.test.js`「線路慢一兩秒才回」、`board_list_session.test.js`「凍結後盾 × 線路靜默寬限」。
   守護：`list_command_budget.test.js`（跳號腿 \f 契約＋真 CommandQueue 的零回應重現）、`command_queue.test.js`「isCompleteFrame…」一組。
8. CommandQueue timer 要包 wrapper（Illegal invocation）。
9. `_renderScreenLines` list 分支傳 `{pageState:2}`；**dropHidden=false**（黑名單已在 `visibleListIndices` 前置過濾，視窗切片本來就不含隱藏列）。
10. `visibleListIndices` 與 `screen_annotations#computeAnnotations` PAGE_LIST 分支同規則——**此同步只在好讀列表視窗（`enhance.listEasyReading` 為 true）成立**：好讀視窗刪除文＋黑名單無條件隱藏（`isDeletedListRow`＝作者欄 `-`；刪除文開文永無 article → 必 wedge，故比照黑名單隱藏）。**原生模式（無 listEasyReading）刻意分歧**：刪除文原生顯示（不隱藏不反黑）、黑名單改渲染成被刪除樣式通知列「（本文已被黑名單） <作者>」（`blacklistNoticeText`；作者＋標題黑名單皆適用；全形括號＋raw 前綴保留游標標記 → 不歪不位移）。`listEasyReading` **只在 term_view 的 buffer/frozen 視窗 render 呼叫傳入**（`:442`/`:446`）；native／functionMode 鏡像**不傳** → 走原生規則（通知列），故「好讀暫時切回原生」與純原生一致（不再變回反黑）。守護：`screen_dropHidden.test.js`（雙模）＋`row_render.test.js`（通知列渲染＋forceWidth）＋`comment_parse.test.js`（`blacklistNoticeText` raw 前綴/全形括號）。
12. **非白名單鍵＝keyClass `passthrough` → `_beginNativePassthrough`**：reducer 先轉 functionMode（sync 腿在途吸收 settle＋frozen 吞鍵——非 native！閃現原生一幀＝黑名單/刪除文裸露），有序號選取且 ≠`_serverNum` 時先 `_enqueueCursorSyncJump('native-sync-jump')`（jump＋key **不可同 tick 直送**：pttbbs typeahead 跳繪，協定 §2），onDone/onFail 皆 `_enterFunctionMode`＋raw 代送原鍵（onFail 也送＝顯性降級，原生鏡像所見即所得）。**`_serverNum` 快路徑**沿用：選取＝`_serverNum`（seed/re-seed/resume facts、prefetch 落地都會教；native 出走/article/探針 fail＝null）→ 免 sync 腿零 round-trip 直切。pinned 選取＝走 `_enqueuePinnedCursorSync`（見下方子項）；無選取＝免 sync 直切＋代送。**勿再為個別鍵寫模擬交易**（relative 配對／mark／search 模擬都試過並移除）。守護：`list_keys.test.js`。
   - **12a-1 連著按不掉字**（`list_type_ahead.js`，兩個列表 session 共用）：`^Z` `m`、`s`＋板名這種連續按鍵，原生 PTT 不會掉字。`native-sync-jump`／`native-pinned` 在途時只有「使用者按的單一個鍵」那條會收後面的鍵（貼上、IME、多步序列、開文、離板、原地重繪照舊擋掉並提示）。落地後併成**同一串**送出：分開送的話，切到原生後直接打的字會插到前面。游標沒對上 ⇒ 第一個鍵照送、後面的丟掉並提示（`d` 落在別篇時 `y` 不可以自動跟上）。按住不放的重複不收。守護 `tests/unit/list_type_ahead.test.js`。

    - **Ctrl 組合與 Alt 重映射鍵一律代送**（2026-09-13 修「查詢作者會跑去其它文章」）。舊碼兩處把它們擋在 passthrough 序列之外，因而**跳過 sync 腿**：`_beginNativePassthrough` 開頭寫死 `e.ctrlKey ? null : keyEventToBytes(e)`；`onKeyDown` 開頭 `if (clipboard || e.altKey || e.metaKey) return;` 把 Alt remap 鍵整個早退（那條更隱蔽——連原生鏡像都不切，好讀畫面完全不動而 server 狀態已變）。但 read.c 有一整組**對真游標那一列**動作的 Ctrl 鍵，`:904 Ctrl-Q` `my_query(headers[crs_ln - top_ln].owner)`、`:911 Ctrl-S`、`:957 Ctrl-T` TagThread、`:970 Ctrl-D`（看板列表對應 board.c `:1890 Ctrl-S`、`:2044 Ctrl-T`、`:1731 Ctrl-W`）；T1 導覽零網路，真游標通常停在背景 prefetch 的落點 ⇒ 查到別人，按 ← 退出後 resume 又以那個錯游標 re-seed ⇒ 選取一起跑掉。證據 pointer：`#t=5926` 裸送 `^Q`（前面零 `queue.enqueue`）／`#t=5940` 是另一位作者的 my_query。**判準是「這個鍵會不會吃真游標」，不是「它是不是 Ctrl」** —— 新增 cursor-relative 鍵時先查 pttbbs source（表在 `docs/pttbbs-screen-protocol.md` §11.7）。
    - `bytes == null` 分支現在**只服務算不出 bytes 的鍵**（Ctrl+Shift 組合、`CtrlShiftMap` 沒對應的 Ctrl+數字／Ctrl+F1）。
    - **Ctrl 組合的 bytes 不可過 `u2b`**：它們是控制碼（`CtrlShiftMap` 全 < 0x80，2026-09-23 修掉 upstream `[`/`\`/`]`＝219/220/221 的 keyCode bug，理由見 `docs/pttbbs-screen-protocol.md` §11.8「不在範圍內」），原生鍵盤路徑也不轉碼。守門條件 `!e.ctrlKey &&` 保留作合約表達，勿拿掉。
    - Alt remap 的判定**唯一來源是 `term_keyboard.isAltRemapEvent`**（2026-09-15 收斂；在那之前同一組條件在 `TermKeyboard._onKeyDown`／`list_session`／`board_list_session` 三處手抄，註解還要求「必須逐項對齊」——手抄必定漂移，症狀是**啞巴鍵**：這裡接手了、原生那邊卻不送）。攔截點在 `state !== 'active'` gate **之後**（交易在飛時與其他鍵一樣吞掉＋提示）、`_classifyKey` **之前**（兩個理由：`keyEventToBytes` 對 altKey 回 null ⇒ 會被誤判成 T0 `ignore`；而且 `j/k/n/p`（看板列表另有 `b`）同時是導覽白名單的同義鍵，順序一反 `Alt+J` 會變成本地移游標而不是送 `^J`）。
    - **`keyEventToBytes` 對 `altKey` 回 null 是刻意的，不要「順手」讓它支援 Alt remap**：它緊接著就被 `_classifyKey` 按 `e.key` 分派白名單，一旦回傳 byte，`Alt+J/K/N/P` 落進 `nav`、`Alt+M` 落進開文、`Alt+0~9` 落進 jump-digit ⇒ 全部變成本地動作而非送鍵，整組 remap 靜默失效。守護 `tests/unit/alt_ctrl_remap.test.js`、`tests/unit/list_keys.test.js`（全 26 字母表驅動）。
    - **置底列選取（`_selectedNum == null`、`_selectedPinnedKey` 有值）走 `_enqueuePinnedCursorSync`**：跳號 `search_num` 到不了置底列（§11.6），改用 `_beginOpenPinned` 原本的走位——`<緩衝最大編號>\r`→End→逐格方向鍵，最後一格以 `pinnedRowKey` 內容驗身分。三個入口（passthrough／inplace／leave）與開文共用，kind＝`<native|inplace|leave|open>-pinned-<jump|end|step>`。規則：
      - **失敗不送鍵**（與編號腿「onFail 照送」相反）：多腿走到一半失敗時真游標在任意中間列，Ctrl-D／Ctrl-X 落錯列無法收回 ⇒ `_degradeToNative`。
      - **無「真游標已在該置底列」快路徑**（刻意）：需與 `_serverNum` 並行的欄位，`_serverNum` 十幾個賦值點漏清一處＝過期快路徑＝破壞性鍵落錯列。序列開始即 `_serverNum=null`（停在置底列＝無編號）。
      - 緩衝無任何編號列（無 jump 錨，`_canPinnedCursorSync` false）＝舊行為直切代送；實際 engage 必有編號列，只剩測試的空緩衝會走到。
      - inplace 落點是緩衝內已有的置底列 ⇒ 算 `inBuf` 走 `_resumeInPlace`（選取改記該 pinned key、錨不動，N6），不 rebuild。
      - 成本 4+N 腿（N＝End 落點到目標列格數），每腿 250/600/1200；`FROZEN_WATCHDOG_MS` 每腿 done re-arm，**不是**整串總預算。
      - 守護：`tests/unit/list_pinned_cursor_sync.test.js`（行為）、`list_command_budget.test.js`（\f／預算）。
12b. **剪貼簿鍵不得進 passthrough，貼上不得裸送**（2026-08「AID 文章碼要貼兩次」）。兩半缺一即復發：
   - `onKeyDown` 的剪貼簿早退是 Ctrl-C/A/V ＋ **Shift+Insert**（app 自己的 i18n `alert_pasteShortcutText` 就是叫使用者用它）。Shift+Insert 不是 ctrl 組合 ⇒ 舊碼落 `passthrough` → `_beginNativePassthrough` 的 **`e.preventDefault()` 會取消瀏覽器的貼上預設動作** ⇒ `#t` 收不到 `paste` 事件、`App.onDOMPaste` 永不觸發，PTT 只收到 `keyEventToBytes` 產出的 `\x1b[2~`。畫面切原生卻沒貼上任何東西，使用者得貼第二次（那次才成功——此時 `listRenderMode` 已是 native、hook 根本不被呼叫）。**純 `Insert`（無 shift）維持 passthrough**。
   - **成員資格條件＝「真的有人接手這顆鍵」，不是「看起來像剪貼簿快捷鍵」**（2026-09-19「Ctrl+X 轉錄轉到別篇」）：`c`/`a` 有 `term_view.onKeyDown` 的 `doCopy`/`doSelectAll`、`v` 與 `Shift+Insert` 有 `term_keyboard._onKeyDown` 的 `return false`（讓給瀏覽器）。**`x` 三不管**——終端機畫面不可編輯、focus 在恆空的隱藏 input `#t` ⇒ 瀏覽器「剪下」沒有作用對象，而早退**不 preventDefault** ⇒ 事件一路落到 `term_keyboard` 的 `CtrlShiftMap['x'] = 24` **裸送 `^X`**、跳過 cursor-sync 腿。`^X` 在文章列表是 `read_comms` 的 `{ 1, cross_post }`（`bbs.c:4555`，`needitem=1` ⇒ 吃真游標那一列）⇒ 轉錄到背景 prefetch 的落點那一篇。**`x` 已移出白名單，別加回去**；判定收斂在 `term_keyboard.isBrowserClipboardEvent`（以前在 `list_session`／`board_list_session` 兩處手抄，與 Alt remap 當年同型的漂移風險）。守護：`list_keys.test.js`「Ctrl-X（轉錄）不是剪貼簿鍵」、`board_list_session.test.js` 同名案例。
   - 貼上本身要走 `ListSession.onPaste`（T3b）而非 `view.onTextInput` 裸送：裸送會與 in-flight prefetch/jump 競態（typeahead，協定 §2），且 buffer 模式渲染的是累積清單 ⇒ **PTT 畫的 prompt 看不見**，要等某個 settle 觸發 catch-all 才現形。使用者讀成「沒反應」再貼一次 → AID 被 append 進同一個 prompt（`#1gIeu-3A1gIeu-3A` → 找不到文章）。
   - 正規化規則放 `string_util.normalizePasteText`（`term_view.onTextInput` 與 `onPaste` 共用），兩條路徑必須送出**逐 byte 相同**的內容；`CommandQueue` 的 send 綁 raw `conn.send`（不做 u2b）⇒ `onPaste` 自行 `u2b`＋`ansiHalfColorConv`，順序照 `telnet.js#convSend`。
   守護：`list_keys.test.js`（Shift+Insert 放行＋純 Insert 反向）、`list_paste.test.js`（sync 腿／快路徑／降級／吞鍵有提示／回傳值／bytes 等值）、`string_util.test.js`（normalizePasteText）、`easy-reading-list.offline.spec.js`（真瀏覽器一次貼上只送一次、無 `\x1b[2~`）。
   文章好讀同源缺口：`_onKeyDown` 只對 `e.key.length === 1` 進 functionMode，貼上不是按鍵 ⇒ prompt 被長頁蓋住。修在 `App.onPasteDone`（送出前先 `easyReading._enterFunctionMode()`）。
   序列化操作（AID 跳文／長推文）在途時**連 `ListSession.onPaste` 都不准進**（那會排進同一條 CommandQueue）：守門在 `App.onPasteDone` 開頭，條件走 `serialized_op_gate.serializedOpHint`（四條送字入口共用，見 12d 末）。
12c. **送不出 byte 的鍵不得進 passthrough**（2026-08「按 Caps Lock/F2 畫面跑掉」；與 12b 同型，該處是 Shift+Insert）：`_classifyKey` 開頭 `keyEventToBytes(e) == null → keyClass 'ignore'`（吞掉、不轉態、**不 preventDefault**——F12 開發者工具／CapsLock 的 OS 行為留給瀏覽器）。舊碼把 CapsLock／F1–F12／NumLock／ScrollLock／不可映射 Ctrl+Shift 全歸 passthrough → 落 `bytes == null` 分支 → **跳過 cursor sync 腿直接 `_enterFunctionMode()`**：畫面瞬間換成 server 真實 24 行（本地導覽零網路，真游標通常停在背景 prefetch 的遠處頁面）＝畫面跑掉，外加黏性 hold＋拋 cache（不變量 15），而 server 從頭到尾沒動——該分支假設的「事件放行後原生鍵盤路徑會送出去」對這些鍵不成立（`TermKeyboard._onKeyDown` 對 KeyMap miss 且 `key.length !== 1` 一律回 false）。判準必須綁 `keyEventToBytes`（＝送出路徑本身），**不可改成硬列鍵清單**（會與送出路徑漂移）。文章好讀的同源守門是 `e.key.length === 1`（`easy_reading.js`）。同批修的還有白名單缺 read.c 導覽同義鍵（`空白`/`N`/`P`/`n`/`p`/`$` 原本落 passthrough，翻頁被當成切原生）。守護：`list_keys.test.js`（dead keys／同義鍵等價／Ctrl-P 反向）、`easy-reading-list.offline.spec.js`。
12d. **IME 送字不得裸送**（2026-08-31「切到中文輸入法打字，整個畫面就卡住」；與 12b 同型，只是 payload 來自組字而非剪貼簿）。兩半缺一即復發：
   - 送出要走 `ListSession.noteTextInput`（T3c）而非 `view.onTextInput` 裸 `_convSend`。IME 的 keydown `e.key` 是 `'Process'`（keyCode 229），`term_view.keyEventFilter` 第一條就把它擋在 `onKeyDown` 之外 ⇒ `_classifyKey` 的 passthrough（一鍵切原生）**對 IME 永遠不觸發**。裸送的後果與 12b 逐字相同：與 in-flight prefetch/jump 競態（typeahead，協定 §2），且 buffer 模式渲染的是累積清單 ⇒ **PTT 畫的 prompt 看不見**。使用者這次讀成「整個畫面卡住」。
   - `term_view.onTextInput` 的 `isPasting` 分支**不得重複攔截**：貼上已經在 `App.onPasteDone` 問過 `listSession.onPaste`，這裡再問一次就是同一段文字送兩次。
   - **序列化操作（AID 跳文／長推文）在途時，四條送字入口一律吞掉並給提示**：`term_view.onKeyDown`／`onTextInput`、`App.onFunctionKey`／`onPasteDone`，條件與提示文字統一在 `serialized_op_gate.serializedOpHint(core)`（2026-09-01；在那之前只有前兩條有守門，IME 與貼上照樣裸送——長推文期間 IME 是被進度遮罩的 `modalShown` **間接**擋住的巧合，AID 跳文不開 modal ⇒ 整段裸送）。守護 `tests/unit/serialized_op_gate.test.js`＋`aid_back_ui.offline.spec.js`／`long_push.offline.spec.js`。
   同一次修法還補了 `#t`（注音組字框）的落點：buffer/frozen 幀沒有可錨的列，見「視圖模型」節與 `docs/easy-reading.md`「游標／`#t` 的錨點契約」禁止事項 4。守護：`list_text_input.test.js`、`term_view_text_input.test.js`、`row_anchor.test.js`、`easy-reading-list.offline.spec.js`「中文輸入法（離線）」。

12e. **使用者 byte 的唯一出口＝線路出口的 fail-closed 守門**（2026-09-19，治本層；12b/12c/12d 與 2026-09-13 的 `^Q` 全是同一個形狀的第 1~4 次復發）。

   **為什麼一直復發**：`term_view.onKeyDown` 對「session 沒接手」只有**一種**表達方式（不 `preventDefault`），它卻同時承載兩種語意 ——
   (a)「這顆鍵歸瀏覽器／app，PTT 不該收到任何 byte」、(b)「放行給原生鍵盤路徑送出去」。
   被歸到 (a) 卻**實際上沒有 handler 接手**的鍵，會靜默退化成 (b)＝繞過 cursor-sync 腿裸送。
   「哪些鍵要跑 sync」過去是**每個按鍵分派點各自 opt-in**，漏一個就靜默壞掉，而漏的症狀最嚴重的一種（`^X`）連原生鏡像都不切：好讀畫面完全不動，server 卻已經對別篇動作。

   **不變量**：列表好讀的 `buffer`/`frozen` render 期間，任何**使用者來源**的 byte 只能經 `_beginPassthroughBytes`（內含 sync 腿）上線。
   守門在 `term_view._send` / `_convSend` —— **真鍵盤／IME** 的唯一出口（`vtkbd_send_state.js` 檔頭列出全部六個出口，`user_key_send_wiring.test.js` 靜態守住「只有 term_view 可以叫 `conn.sendUserKey`」）：
   `bbscore.adoptUserBytes(data)` → `App.activeListSession()` → `session.adoptUserBytes()` → 決策在純函式 `list_user_bytes.decideUserBytes({ renderMode, state })`（`native`→pass／`opening`・`frozen+functionMode`→swallow＋提示／`active`→adopt／其餘→pass；分支與 `onKeyDown` 既有兩道守門同源）。

   - **界線是送出入口，不是位元組內容**：刻意**不看 bytes 是哪一顆鍵**。內容判準正是前四次復發的來源（每次都要有人記得把新鍵加進 §11.7 那張表）。代價只是對「不吃真游標的鍵」多跑一次跳號，而那一腿本來就有 `_serverNum` 快路徑。形狀照抄 2026-09-17 立的同一條先例（`guardEscSequence`）。
   - **`_convSend` 要帶 `{ conv: true }`**：它的 payload 是 **Unicode 文字不是 byte**，接手方必須走會做 `u2b`＋`ansiHalfColorConv` 的 `_beginTextPassthrough`（與 IME／貼上共用），直接丟進 `_beginPassthroughBytes` 送出去是亂碼（`CommandQueue` 的 send 綁 raw `conn.send`）。
   - **這道網對使用者按鍵今天幾乎攔不到東西**（分派點都已自己走 sync 腿），價值在下一次 ⇒ 最容易被「順手簡化掉」，而拿掉之後的症狀是靜默的。靜態守護 `user_key_send_wiring.test.js`「使用者 byte 上線前必經列表好讀的 cursor-sync 守門」（含**順序**：`adoptUserBytes` 必須在 `conn.*UserKey` 之前）；行為守護 `list_keys.test.js` 的三條 `adoptUserBytes`；決策層 `list_user_bytes.test.js`。
   - ⚠️ **但它一開始攔到的是「機器 byte」，而且天天攔**（2026-09-20 更正，`78c276a` 的回歸）。本條原本寫的是「`term_view._send` 是全專案**唯一**的使用者 byte 出口」—— 錯，而且是承重的錯：機器狀態機當時也走 `view._send`。兩個實測症狀：
     | 症狀 | 判定 | 觸發頻率 | 後果 |
     |---|---|---|---|
     | 從好讀列表進文章，第一次自動翻頁卡 ~620ms＋閃假的「開啟文章中，請稍候…」 | `SWALLOW`（`frozen`+`opening`） | **每篇文章**（窗口決定性，見下） | 好讀的 PageDown 零 byte 上線，只剩 watchdog 救；燒掉 `PAGE_DOWN_MAX_RETRIES=1` |
     | 在好讀列表上開設定頁再關掉 → 被踢到原生鏡像＋閃「已切至原生操作」 | `ADOPT`（`buffer`+`active`） | **每次關設定頁**（`switchToEasyReadingMode` 末尾的 `^L` 無條件送） | `_beginPassthroughBytes('\x0c')` → `_enterFunctionMode()`，連 cache 一起丟（不變量 15） |

     第一條的窗口為何是決定性的：`_onScreenSettled` 裡 `_queue.onSettle` → `queue.done` → `_maybeIdle` → `easyReading.onWireIdle()` 是**同步**跑的，而它在 `_dispatch`（`handoff-article` 清 owner）**之前**（`list_session.js` 的「Command completion first」）⇒ 好讀補送那一刻 owner 必然還是 `article-list`、state 必然還是 `opening`。
   - ⇒ **這一層只管使用者來源的 byte**。機器 byte 走 `App.sendMachineBytes`（`conn.send`），不經這裡。`decideUserBytes` 的四個分支**刻意不動**：它不看內容也不看來源，來源的分辨屬於**入口**（同「界線是送出入口」那條先例）。守護 `tests/e2e/offline/pref_close_in_list.offline.spec.js`（第二條症狀，還原 code 即紅）、`tests/unit/easy_reading_send_gate.test.js`（第一條）。
   - **其餘仍走 `view._send` 的 `pttchrome.jsx` 呼叫點都查過了**，不需要搬：`ACT_EXIT`/`ACT_EXIT_ARTICLE`/`ACT_ENTER` 的方向鍵、aux-click 返回、`onFunctionKey` 是**真的由使用者觸發**（該過守門）；滑鼠 report（`encodeClick`/`encodeWheel`）與 dismiss bytes 都在 `buffer||frozen` 早退**之後**或 `listRenderMode === 'native'` 的條件內 ⇒ 這道守門對它們本來就是 no-op；開燈的 pmore 設定鍵只在文章畫面（owner 為 null ⇒ `PASS`）。

12f. **cursor-sync 腿落地要驗身分，不是只驗編號**（2026-09-19，與 12e 同批）：`<編號>\r` 只保證真游標停在那個**編號**。pttbbs 的 `crs_ln` 是 `.DIR` 純行號、**不綁文章身分**，一般刪文（`record.c#delete_record2`）把後面每一筆 index 往前搬 ⇒ 我們幾秒前累積進緩衝的編號可能已指向別篇（完整推導見 `docs/long-push.md:86-130`）。這一腿的下游正是對那一列動作的破壞性指令（`^X` 轉錄、`^E` 管理、`%` 推文），誤動作無法收回。
   `_enqueueCursorSyncJump` 在 `onDone` 比對落地列與本地選取列的作者／主題（重用 `long_push_anchor.listRowIdentity` / `checkCursorAnchor`，零額外 round-trip）：
   - **只在明確 `'moved'` 時擋** → 不送下游那顆鍵，`_degradeToNative('列表已變動，游標對不上選取的文章，已切至原生模式')`。
   - **`'ok'` 但這一頁有兩列以上同身分**（`anchorMatchCount`；同一人同一串的原文／回文，主題剝掉 Re: 後相同）⇒ 身分證明不了沒位移，改比編號 ±1 的鄰居跟本地緩衝是否同一篇（`neighborsAgree`）；有鄰居不同或兩個都讀不出 ⇒ 同 `'moved'` 處理。
   - **`'unknown'` 照舊放行**（置底列／已刪除列／呼叫端 facts 沒帶 `rowTexts`）——一起擋掉會製造一批「按了就切原生」的假陽性，比原問題更常見。這是**純粹加法**的安全網。
   守護：`list_cursor_identity.test.js`（相符／moved／兩條 unknown 反向／列表截斷的 `…` 前綴比對）。

13. `relabelListCursorRow` ＝**依 resolved num 把 cells[0,7) 重寫成 `%7d` 右對齊**（pttbbs `readdoent` 的 `prints("%7d", num)`），且對**每一列編號列**都跑（不只游標列）。一次覆蓋三種污染：(a) 兩代游標蓋格；(b) partial-redraw 留白的高位格（`"  51281"` ← 351281——`pageArticleNums` 的 monotonicity repair 只修 `nums` 不修 cell；舊全形 `●` 佔兩格剛好蓋住此瑕疵，換半形 `>` 後露出成「> 51281」）；(c) 短序號（`/` 搜尋結果 531 → `"    531"`）。**勿再回頭用 prefix 拼接**——舊法會把序號末兩位灌進行首並存進 map（污染跨頁殘留）。
11. edge 確認（markEdge/_requestEnd）後要 `_forceRedraw`——pinned 門控開啟需要重繪才可見。
15. **原生 excursion＝cache 失效**：`_enterFunctionMode` 一律清 `_boardName`（與 `_serverNum=null` 對稱）——原生任意鍵可改寫清單內容/序號空間（Z/a/A/`/` 的 MODE_SELECT 皆獨立序號空間，協定 §8），回 clean-list 若板名同＋落點恰在舊 buffer 內走純 resume 會把舊條目 merge 進新清單（症狀：多輪搜尋後清單混雜、點舊序號開文 jump expect 永不中→timeout）。守護：`list_keys.test.js`「native excursion 一律拋棄 cache」（含反向守護：leave 交易 resume 不 rebuild）。passthrough 走 `_enterFunctionMode` → 自動涵蓋。
16. **last-read 高亮＝title-match（pttbbs 真實邏輯）＋normalize-on-store＋decorate-on-render**：真實邏輯在 `3rd_script/pttbbs/mbbsd/bbs.c` `readdoent`——`strcmp(currtitle, subject_ex(title))==0` 的**每一列**都塗 `1;3c`（c 依該列自身 title_type：`□`=1紅 `R:`=3黃 `轉`=6青 `鎖`=5紫 `ˇ`=2綠），範圍 mark→行尾、**不含 author 欄**；author 亮白 `1;37`＝`isonline`（作者在線），與 last-read 無關；currtitle per-login 全域、讀完文即設 subject。⇒ **同主題多列同亮是正常行為**，單一列號游標模型必然殘紅（勿再回頭做 `_lastReadNum`）。現行模型：map 永存去色列（`normalizeLastReadListRow`；**雙豁免＝[8,12) 推文數欄 ＋ [17,29) 作者欄**——`paintLastReadListRow` 只重畫 [29,)，作者欄若被壓回預設就再也還原不了 isonline 亮白）；session 記 **`_lastReadTitle`**（`subjectOfListRow`＝title 區去 mark＋防禦性 loop 剝 `Re:`/`Fw:`，＝pttbbs `subject_ex` 等價）；教學雙路——frame-taught（`isLastReadStyledListRow` 命中 fg∈{1,2,3,5,6}→`noteLastRead(subject)`）＋**主動教學**（`_beginOpen`/`_beginOpenPinned` 開文成功 onDone 直教，堵 partial 幀無樣式列的洞）；render（`buildListWindowLines`）對 subject 命中的**每列** clone 重上 `paintLastReadListRow`（色＝`listRowMarkFg` 由該列自身 mark 推，author 欄不動；subject 以 `row._subject` memoize）。生命週期：只有 cleanup 歸零；seed/rebuild/resume 一律保留（currtitle 全域、title 與序號空間無關，新幀自動重教）。守護：`list_accumulate.test.js`（殘留＋欄位豁免＋游標共存＋同主題多列紅黃並亮＋換篇退色＋isonline 不誤觸＋**isonline＋last-read 同列作者亮白保留（accumulate/游標實況/render 三面）**＋subject/markFg 純函式）、`list_session.test.js` 生命週期。
14. **T2 輸入 overlay（`promptListInput`）鍵收束要焦點無關**：input.focus() 在 setTimeout，focus 生效前的 Esc/Enter 落在 `#t`、被全域 handler 的 overlay 守門整個忽略（防鍵漏 server）→ overlay 卡死。修法＝overlay 期間掛 window **capture** keydown：Esc/Enter 直接 finish、其他鍵導焦點回 input（`term_view.js`；soak 站 7 曾穩定踩中）。
17. **無編號列的 clean-list 幀不得驅動 seed／rebuild／resume**（2026-08-20 錄製檔 `20260820-015809`「列表好讀卡在一頁、PgUp 沒反應」）：進板時 pttbbs getkeep 還原的閱讀位置若剛好在板尾，`readdoent` 只畫得出那幾列**置底文**就 `clrtobot`（該幀 entry 區零編號列，但通過不變量 3a 的板尾短頁放寬 → 判 clean-list）。seed 之後 `listLineNums` 全 null ⇒ `bufferEdgeNum` 回 null ⇒ **錨定式 prefetch 的每一條腿都在 `_enqueuePrefetch` 的 `base == null` 靜默 return**（`_startFill`／`_maybeFill`／`_maybeDemand` 全走這裡），`_requestEnd` 的 `anchor == null` 同理，`_demandDownIfWindowShort` 又被「畫面有 ★ ⇒ `_edgeDown=true`」擋掉。使用者端的症狀＝導覽鍵在那兩三列裡原地打轉、**零網路、零重繪、連「讀取中…」膠囊都不亮**（`_moveSelection` 的 `!queue.idle` 不成立），唯一逃生口是 Home 的 `serverOp`；切原生（flush＋鏡像）或進出文章（re-seed）才會恢復——正是回報的三個現象。
   修法＝reducer 事件帶 `hasNumberedRow`（`hasNumberedEntryRow(facts)`，單點推導自 `facts.nums`；**勿改成由 `_collectFacts` 預先塞進 facts**——呼叫端會手組 facts）：idle 不 engage、functionMode／suspended 的 clean-list 一律 stay 鏡像原生、active 板名同 stay／板名異 `enter-function-mode`。停在原生無風險：使用者原生翻一頁就拿到有編號的幀，下一個 settle 自動 engage。
   **與不變量 3a 的分界**：3a 放寬的是「板尾最後一頁只剩 1 列編號＋置底＋空白」，**編號列 ≥1 是底線**；分類器本身**不動**（改它會讓板尾無主 settle 回頭誤降級）。`_enqueuePrefetch` 的無錨點分支另留一則 `listSession.noAnchor` 診斷（不變量 7f），下次同型卡死可直接在錄製檔看到。守護：`list_session.test.js`「無編號列的 clean-list 幀…」三條（分類器不變／落點只有置底文不 engage／板尾 1 列編號仍 engage）＋ reducer 全枚舉的 `hasNumberedRow:false` 四列。
   **2026-09-05 補洞**：`_requestEnd` 的 `anchor == null` 靜默 return 已移除——沒有錨點就純粹不拿它當 expect 條件，命令照樣送得出去。文中說的「唯一逃生口是 Home 的 serverOp」在當時其實也是壞的（`!queue.idle` 會把它一起丟掉，見不變量 18）。

18. **前景導覽鍵不得因佇列忙碌而靜默丟棄**（2026-09-05 回報「好讀列表有時 Home/End 會失效」）：`_requestHome`／`_requestEnd`（以及 `board_list_session` 的同名函式）開頭是 `if (!this._queue.idle) return;` ⇒ **零 byte、零重繪、零提示，也不排隊重試**（`queue.onIdle` 只接給 EasyReading，ListSession 沒有補做機制）。而 `_moveSelection` 是 `return this._requestHome()`，early return 讓 reveal／`_forceRedraw`／`_maybeDemand`／`_setLoading(true)` 全部不執行。
   觸發窗口極寬：`_moveSelection` 尾端必定 `_maybeDemand` → `_enqueuePrefetch`，**剛按過任何一次 ↑↓/PgUp/PgDn，佇列通常就非 idle**；進板後 `_startFill` 最多鏈式 3 頁（錄製檔 t=4480~4962 就是連續 4 筆 prefetch，每筆 ~100ms），前 1–3 秒的 Home 幾乎必掉。直接違反本文開頭的「失敗顯性化，禁止靜默墜落」與「吞鍵不得無聲」。
   **通則**：使用者按的鍵是前景意圖，背景 prefetch 是投機工作 —— 衝突時讓背景讓路（`flushPendingKind` 丟未送出的、`expedite` 縮短在飛的），不是把前景意圖丟掉。新增任何走 queue 的按鍵路徑時，`!idle` 只能用來**排隊或去重**，不能用來**丟棄**。守護：`list_session.test.js`「Home/End 不得因佇列忙碌而靜默丟棄」六條、`board_list_session.test.js` 兩條、`command_queue.test.js` 的 `onSend`／`hasKind` 三條。

19. **遠跳落點頁的保護必須同時覆蓋 prune 與 evict，而且 prune 在前**（2026-09-10 回報「好讀列表 Home/End 有時失效，體感變成單純移到列表頂/底部」）：錄製檔證實**鍵送得出去、server 也回對的畫面**（End → 真板尾 `351832..351846`），但約 300~600ms 後 `prefetch-anchor-down` 用**舊**緩衝邊界當 anchor 跳號（送 `340111` ＋ CR，回的是 8/18 的舊頁），把 server 游標一起拉回舊位置 ⇒ 整個跳躍被抹平。七次 Home/End 全是同一形狀，End 的 anchor 逐輪 `340111 → 340180 → 340229`（＝被 prefetch 撐大的舊緩衝）。
   根因在 `term_view.accumulateListLines`：它原本**先 evict 再 prune**，而 `evictPivot()` 回的是 `_topNum`＝**跳之前的視口頂**，`evictListBuffer` 砍的是「離樞紐最遠的那一端」⇒ 遠跳時那一端恰好就是剛落地的那一頁。緩衝一旦吃滿 `MAX_LIST_ROWS=300`，落點頁就在遠跳專用的 `prunePivot()` 覆寫（End=`null` 留最大段／Home=`1` 留第 1 篇段）輪到之前被砍掉。連鎖：`noteEvicted` 把 `_edgeDown`／`_edgeUp` 清回 false（onDone 剛設的 true 被它自己的 `_forceRedraw` 廢掉）→ onDone 的 `_setCursorPos(seq, seq.length - 1)` 落在**舊緩衝**末列（＝使用者說的「只移到列表底部」）→ `_maybeDemand` 看到 edge 未確認就用 `bufferEdgeNum(舊緩衝)` 跳號。**「有時」的條件就是緩衝已達 300 列**；剛進板列少時 evict 不觸發，覆寫正常生效 ⇒ 能用。
   三道一起修：(a) `accumulateListLines`／`accumulateBoardListLines` 改成 **prune 先、evict 後**（不相干的舊段先整段丟掉，evict 才量到對的列數，遠跳時通常直接變 no-op；無洞時 prune 是 early-return、evict 只剔兩端不可能製造洞 ⇒ 非遠跳路徑逐位元不變）；(b) `evictPivot()` 與 `prunePivot()` 共用同一個 `_prunePivotOverride`（落點頁與緩衝**連續**時沒有洞可 prune，(a) 救不了）；(c) onDone 最後一道 `_adoptJumpLandingIfDropped(landed, edge)`：落點編號真的不在 `listLineNums` 就照已驗證的 `_beginJumpNumber` 模式 `_rebuild(landed, edge)`（落點頁 wholesale），並留一則 `listSession.jumpLandingDropped` 診斷。`_rebuild` 的 `edge` 參數必須在 `_demandDownIfWindowShort` **之前**生效，否則板上沒有置底文時會在真板尾送一個零回應的 PgDn（見「已知限制」的滿版落點）。
   守護：`list_accumulate.test.js`「遠跳落點頁不得被 evict 砍掉」三條（真的呼叫 `TermView.prototype.accumulateListLines`，stub 的 `evictPivot` 刻意回舊視口 ⇒ 驗的就是順序本身）、`list_session.test.js`「遠跳在飛時樞紐改成落點那一側」＋「遠跳落點頁被丟掉時改成重建」五條、`board_list_session.test.js` 的同構兩條。
20. **`_boardName`／`facts.boardName` 是看板身分鍵，不是真板名**：「看板《X》」會被 server 省略（看板描述太長，protocol §3），此時身分鍵＝整條標題列（`screen_titles.parseBoardKey`，以「【」起頭）。只拿來比「同一板嗎」；要真板名（`s` 跳板、nav_history 錨點）一律過 `boardNameFromKey`（省略時回 null，呼叫端已有 null 退路）。新增「這是文章列表嗎」的判斷不准再寫 `indexOf('《')`，走 `isArticleListTitleRow`。
21. **認不出 ⇒ 原生，是功能的一部分**：任何指紋要素壞掉（PTT 改版／解錯）只准落到「idle 不 engage、不送命令」或「active → functionMode 鏡像」，不准「認錯 ⇒ 送鍵／畫錯清單」。突變矩陣守護：`tests/unit/parse_failure_degrade.test.js`（真實 C_Chat／LoL 畫面 × 逐一破壞指紋要素，含看板列表、文章好讀狀態列、跳過進板畫面）。新增指紋要素時同步補一條突變。

### 不變量（2026-09-03 自動回好讀新增；違反即復發）

- **N1 external hold 永不自動解除**：`_holdReason` 有兩種語意，`'external'`（`beginExternalNavigation()`，
  呼叫者＝`aid_navigation.js`（AID 跳文的逃生前導）與 `long_push_session.js`（長推文））要的是
  「在我這條多步序列跑完之前，你不准自己彈回 buffer、不准自己排命令」。序列途中 clean-list 幀很多、
  命令與命令之間 `inFlightKind` 也會是 null ⇒ 讓靜置探針看到就會**從中間截斷別人的序列**（靜默壞掉，
  只在特定時序復現）。`'passthrough'`（非白名單鍵／自癒降級）才吃自動回復。
- **N2 回復探針只讀不寫**：計時器到點時除了「量畫面 + dispatch」不得有任何副作用（不送 byte、不排命令、不改錨）。
- **N3 回復必須同時滿足「內容 OK」與「畫面/使用者都停了」**：兩者 AND，缺一即回到 2026-07-10 黏性當初要解的問題。
- **N4 回復後有 grace window**：`active` 的 prompt/transient catch-all 在 `RESUME_GRACE_MS` 內不得 banner／不得切原生
  （事件欄位 `withinResumeGrace`，純函式全枚舉守護）。
- **N5 A 類集合＝枚舉即合約**（`INPLACE_KEYS`，來源 read.c/board.c 的 case 表），**不得**改成啟發式；新增鍵要同步 unit。
- **N6 A 類交易與退文不得動捲動錨**：`_resumeInPlace` 只採用落點＋reveal，**不重設** `_topNum`/`_topPinnedKey`/`_scrollFrac`、
  不設 `_anchorOverride`（那是 `_resumeBuffer` 給「畫面本來就是 server 那一頁」用的；套在凍住的 buffer 上＝視野瞬間跳走）。
  **退出文章回列表同組**：文章期間視口不在 DOM 上（不變量 6c）⇒ 錨與緩衝原封不動，
  `suspended --clean-list--> active` 走 `resume-in-place`（落點在緩衝∧板名同）。舊行為採用 server
  落地幀的視窗頂列，等於把畫面釘回 read.c 的 20 列分頁：把某篇捲到視口最下面、進去再退出，
  那篇跳回畫面中間（使用者回報）。守護：`list_session.test.js`
  「退文回列表：視野停在使用者自己捲到的位置」。**落點不在緩衝／板名異仍走 `resume-buffer`+`rebuild`**
  （畫面本來就要換一份，重新錨定才是對的）。
- **N6b 編號空間不變的原生交易回好讀時還原捲動錨**（2026-10 起泛化：由閱讀紀錄 `reading_record` 的決策表決定哪些交易還原，涵蓋設已讀、重新整理、`s` 取消、身後的列表——**模型與決策表見 `docs/reading-record.md`**；下面是執行端的細節）：
  落地一律 `resume-buffer`+`rebuild`（opt in 的序列是落地即回好讀，其餘是靜置探針），而 `_resumeBuffer`／`_seedAnchors` 會改採
  PTT 分頁頂端 ⇒ 閱讀進度丟失。閱讀紀錄在交易收尾時存 `_pendingViewport`；`rebuild` 之前
  `_adoptPendingViewport` 驗證「同板∧落點游標＝發起那篇」（否則丟棄＝舊行為）；`applyScrollAfterRender`
  裡 `_tryApplyPendingViewport` 等**錨列進緩衝且捲得到**（`pos*rowH+frac<=maxScrollTop` 或 `_edgeDown`）
  才套用——rebuild 後緩衝只有一頁，捲不到時 capture 會把錨改寫成被夾住的那列。期間 `_maybeFill` 無視預抓
  目標往上補（≤2 頁，**自己的 `upFills` 計數，不可共用 `_fillPages`**——往下的 demand 每頁也累加它）、
  `_demandDownIfWindowShort` 以待還原錨為頂往下補，而且**往下的鏈到邊（`markEdge`）時要把工作交回 `_maybeFill`**：
  rebuild 當下佇列常被往下的 demand 佔住、`_maybeFill` 直接返回，到邊的鏈不會自己回頭 ⇒ 錨在落點頁之上時
  永遠等不到（實測只往下補 4 頁、4.4 秒零往上）。
  生命週期進 debug 錄製檔：`listSession.viewportRestore`（saved／adopted／applied／dropped＋reason）。作廢：使用者按鍵／滾輪／點擊、
  `_seed`／`_handoffArticle`／`_cleanup`、到頂仍找不到、逾時 `PENDING_VIEWPORT_MAX_MS`。
  **只對決策表上的交易開**：`/` 搜尋、`s` 換板等會改編號空間，舊錨不可信（驗證另含編號空間 `mode`）。守護 `tests/unit/list_mark_read_viewport.test.js`、`tests/unit/reading_record_list.test.js`。
- **N7 吞鍵/換畫面永不靜默**：切原生、回好讀、逾時降級都要 `flashListHint`。
- **N8 判定失誤不得造成「完全不可操作」**：凍結交易必須同時具備 `onFail → _degradeToNative`、`hardTimeoutMs=CMD_HARD_MS`、
  `_armFrozenWatchdog(FROZEN_WATCHDOG_MS=2500)` 三重保護 ⇒ 最壞情況是「2.5s 後掉回原生＋banner，再由靜置探針自己回好讀」，
  **不存在**「畫面永久凍住／鍵永久失效」的路徑。**pref 是最後一道，不是唯一一道**，不要因為有了 pref 就省掉它們。
- **N9 `classifyListScreen` 的 `curX <= 1` 是本功能的承重牆**：它是「PTT 正在等輸入」的唯一判準，
  放寬它＝使用者在原生 prompt 打字時畫面被搶。

守護：`tests/unit/list_native_resume.test.js`（reducer 全枚舉＋假時鐘的探針行為＋凍結交易全鏈＋pref 關掉的逐位元回退）、
`tests/unit/list_keys.test.js`（A/B 分類）、`tests/unit/board_list_session.test.js`（看板列表版）、
`tests/e2e/offline/easy-reading-list.offline.spec.js`（`/`／`v` 兩條的自動回復）、`tests/e2e/offline/scenario_navigation.offline.spec.js`（A 類鍵全程不見原生，素材 `scn-list-bracket`）。

## 快速捲動把手（P30）

列表好讀的文章列表捲動時，`.listBodyView` 右緣出現一個把手（`js/list_fast_scroll.js`＋`components/ListFastScroll`，pref `enableListFastScroll` 預設開）。T2 數字跳號的另一個入口，不是新的交易。

- **出現**：捲動 `.listBodyView`（document capture 的 scroll）後出現，停下 `FAST_SCROLL_IDLE_MS` 收起；拖動中不收。條件 `fastScrollAvailable`：`ListSession.fastScrollInfo()` 不是 null（state `active`＋render `buffer`＋不是搜尋結果／文摘＝`_selectMode`），而且緩衝沒涵蓋整個看板（`lo > 1` 或 `hi` 小於看過的最大編號）。看板列表在畫（owner 不是文章列表）不出現。
- **編號換算**：軌道最上面＝1、最下面＝這個看板看過的最大編號，線性（`fastScrollNumAt`）。看過的最大編號 `nextHiSeen`：換板重來；`_edgeDown`（已補到板尾）以緩衝為準（刪文會讓板尾變小）；否則只增不減（遠跳到舊段後緩衝的最大編號會變小）。
- **送鍵**：拖動途中零送出（只改把手位置與旁邊的「編號 N」）。放開＝`ListSession.jumpToNumber(N)`，跟鍵盤數字跳號同一條 `_beginJumpNumber`（`jump-number`，`<N>⏎`＋fullRepaint，逾時退原生）；交易中（frozen／opening）回 false、零送出。放回視口頂端那篇自己＝不送。只點一下沒拖（位移 < `KEYPAD_DRAG_THRESHOLD_PX`）、`pointercancel`＝不送。
- **閱讀紀錄**：`list-fast-scroll`，三種結果都不還原（目的就是移動；失敗停在 PTT 給的那頁，同鍵盤跳號）。
- **輸入**：pointer 事件＋`setPointerCapture`，滑鼠與觸控同一套，只認主鍵（右鍵／中鍵不算抓住）；抓在把手的哪裡（`grab`）拖動時扣掉，把手跟指標走同樣的距離（大看板 1px 就是好幾十篇，不扣掉一按就跳走）；把手 `touch-action:none`（拖它瀏覽器不捲頁）、`data-own-control`＋`App._onUploadLayer` 認 `#listFastScrollHandle`（不被當成點終端機）。
- 守護：`tests/unit/list_fast_scroll.test.js`（換算、出現條件、拖動不送／放開送一次、點一下不送）、`list_fast_scroll_handle.test.jsx`（只認主鍵）、`list_session.test.js`「快速捲動把手」（兩個入口的 gate）、offline `list_fast_scroll.offline.spec.js`（真滑鼠）＋`mobile_list_fast_scroll.offline.spec.js`（真觸控）。

## 忙時點的那一下（P47）

列表在凍結交易中（到底／End、跳號、補頁接合、原地重整，以及 passthrough cursor-sync 那一小段 state≠active ∧ render＝buffer）時點文章，原本吞掉只閃「處理中」。現在記住**最後點的那一篇**，交易一結束還對得上就替使用者開（`js/list_pending_click.js`，pref `queueListClickWhenBusy` 預設開、在安全模式名單內）。

- **記什麼**：`ListSession._queuePendingClick` 從**畫面上那一列**（`term_view._listWindowLines[renderRow]`，凍結時就是使用者看到的快照）取編號＋作者＋主題＋看板。**不可以**用 `getListView` 算索引：凍結期間緩衝可能已被補頁／重建改掉，索引會指到別篇。置底文（沒編號）、讀不出身分、開文中（opening）、讀文章中（suspended）、原生鏡像不記。
- **何時判**（`pendingClickDecision`）：screenSettled 跑完 `_onScreenSettled` 之後、以及 `_setLoading(false)` 之後的 microtask（出口那一串同步呼叫跑完才定：resume-buffer 之後還有 rebuild）。state active＋render buffer ⇒ 同一板、同編號那一列在畫得出來的序列裡、作者＋主題對得上（`subjectMatches`，截斷的 … 也認）才開；同一人同一串的原文／回文身分一樣，緩衝裡同身分兩列以上時，點下去當時畫面上編號 ±1 的鄰居還要跟現在緩衝裡的一樣（前面刪掉一篇、整段移一格就落到同身分的另一篇），都讀不出也作廢；交易還沒結束 ⇒ 等；其他（收成原生、離開列表、換板、8 秒 `PENDING_CLICK_MS`）⇒ 作廢。
- **開文**：`_openAbs`，跟滑鼠單擊同一條（移選取 → `_forceRedraw` → reducer 的 open／`_beginOpen`），閱讀紀錄照開文的規則。
- **回饋**：手機卡片模式下排隊中的那張就標 P45 的「開啟中」（`_setOpening(true, renderRow)` → `term_view.setListOpening(on, row)` → `cursor_highlight.withListOpening` 的 `openingRow`）。凍結時游標常不在被點的那張上，所以標的是**被點的列**，不是游標列；補開時 `_beginOpen` 改標游標那張（選取已移過去），作廢就收。交易出口 `_setLoading(false)` 時還在排隊就不收，交給補開判定。走游標底色的快路徑，不重建卡片。
- **作廢**：使用者在這期間按了任何非修飾鍵（`term_view.onKeyDown` → `cancelPendingClick`）、之後又點了一下（覆蓋或清掉）。對不上（moved）閃「剛剛點的文章已不在原處，沒有開啟」。
- 守護：`tests/unit/list_pending_click.test.js`（決策表）、offline `easy-reading-list.offline.spec.js`「列表忙時點的那一下」（真滑鼠點凍結中的列表：按鍵作廢不送、交易結束開那一篇）。

## 已知限制

`buf.rows < 24` 不 engage（下界＝server clamp，`mbbsd/term.c:55`）——**≥24 的任意列數都可以**。
2026-09-11 之前是 `=== 24`，於是設定頁「固定字體大小」（列數由視窗高度反推）會讓列表好讀
與右鍵「前已讀後未讀」一起靜默消失；見 `docs/terminal-size.md`。MODE_SELECT（`/` 搜尋清單）＝`_selectMode` 子狀態：序號空間獨立（協定 §8），進出各強制 rebuild（`_boardName=null`）；**退出落點＝帳號已讀進度，非進 select 前位置**（協定 §8 live 事實）——fill 只向上，退回後 buffer 可能整段低於進板頁；**seed／rebuild 落點頁不滿版（下方空白列）時自動 demand-down 補頁**（共用 `_demandDownIfWindowShort`）——不補頁時，初次進版落在看板中段會導致向下 prefetch 的 markEdge 不觸發→`_edgeDown` 停 false→置底文整條被門控隱藏；**滿版落點不得探測**——板尾零回應 PgDn 的 timeout→`\f` 探針會與 hard timeout race 出無主 settle → 誤入 functionMode（live 實測）。（`/` 搜尋走 passthrough 原生打字，convSend 自帶 u2b；passthrough 代送的非 ASCII 單字元同樣先 `u2b`。）

非 userid 作者（`[系統]`、匿名 `xxx.`、站方改過的「系統」，見 `docs/pttbbs-screen-protocol.md` 列表欄位表）：有編號的列累積／導覽／開文都正常，但 `isListShapedRow`＝false ⇒ **不套標題關鍵字黑名單**；若這種作者的文章被**置底**（★），`isPinnedListRow` 要求 userid ⇒ 不會被收進緩衝。目前未修（實務罕見）。

## 素材再錄

`$env:RECORD_MODE='list'; $env:RECORD_BOARD='C_Chat'; $env:RECORD_NAME='cchat-list-nav'; $env:RECORD_LIST_SCRIPT='nav'; yarn record:cassette`（另需 `RECORD_ALLOW_LOGIN=1` 與帳密，PTT 已沒有 guest）。
pinned 卷＝`RECORD_NAME='cchat-list-pinned' RECORD_LIST_SCRIPT='pinned'`（要求該板置底 ≥3 篇）。
mark 卷＝`RECORD_NAME='cchat-list-mark' RECORD_LIST_SCRIPT='mark'`；search 卷＝`RECORD_NAME='cchat-list-search' RECORD_LIST_SCRIPT='search'`（需 `RECORD_ALLOW_LOGIN=1`＋帳密）。
**素材世代**：主名四卷（`cchat-list-{nav,pinned,mark,search}`）是 2026-08-12 重錄的**新 `>` 游標**世代，所有 offline 測試預設吃它們；`-wide` 四卷是重錄前的**舊 `●`** 世代，改名保留，只被「舊 ● 游標素材仍能 engage（雙支援）」那一條測試使用。重錄時**只換主名、不要動 `-wide`**——那是 `parseListArticleNum`/`parseListArticleNumLoose`/`serverCursorWidth` 三處兩代分支的唯一真瀏覽器覆蓋（實測：拿掉 loose 的 `●` strip，該條就會在 listLen=20 餓死）。
nav 腳本＝10 step（start/jump/pageup/jump/pageup/jump/open/back/jumpsame/pageup）。重放門控 map 在 `tests/e2e/helpers/replay.js#replayListCassette`（**jump/jumpsame 按 step.num 精確比對**）。offline 編排與 runtime 決策耦合：改 fill/demand 邏輯時 spec 內 prefetchCount／按鍵序列要重算（例：視窗 demand 觸發比舊選取邊距早——PgUp 一次即觸發，spec 只按一次就吃掉一對錨定命令，見 spec 內註解）。
