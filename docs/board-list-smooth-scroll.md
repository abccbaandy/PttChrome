# 看板列表平滑捲動（`choose_board` 的好讀捲動）

pref `enableBoardListSmoothScroll`（**預設 `true`**）。實作 `src/js/board_list_session.js`
＋純解析層 `src/js/board_list_parse.js`；渲染借 `src/render/screen.js` 的 `.listBodyView`
視口（與文章列表好讀同一套）。**動這三個檔或 `term_view` 的看板列表分支前先讀本文。**

先備知識：`docs/easy-reading-list.md`（文章列表好讀 v5 合約、捲動模型）、
`docs/pttbbs-screen-protocol.md`（§2 typeahead／§6 `\f` 交易）、`docs/mouse.md`。

---

## 1. 範圍（CONFIRMED，由 caption＋指令提示決定）

變體由 `class_bid`／`yank_flag` 決定。舊版（03cdf5eb）靠 footer 三元式（`board.c:1279-1290`）；新版
（上游 `main`，PTT1 10/18 預定上線）caption 由 `board.c#brdlist_caption` 依 `class_bid` 給，提示由
`psb.c#vs_cmd_bar` 依指令表產生（prio ≥ HIGH 進底列 ` (k)名`、≤ NORM 進 row 1 `[k]名`）。細節見
`docs/pttbbs-screen-protocol.md` §11.10。判定：`board_list_parse.js#boardListVariant`。

| 畫面 | 進入方式 | 舊指紋（footer） | 新指紋 | engage？ |
|---|---|---|---|---|
| 我的最愛（含子目錄） | 主功能表 `F` → `class_bid=0` + `LIST_FAV()` | `(a)增加看板` | caption `我的最愛` ＋ `(a)增加看板`／row 1 `[y]列出全部` | ✅ `fav` |
| 分類看板子分類 | 【分類看板】選一類 → `class_bid>1` | `(m)加入/移出最愛` ＋ `(s)進入已知板名` | caption `看板列表` | ✅ `class` |
| 熱門看板 | `TopBoards()`／`BRD_TOP` 群組 → `class_bid=-1` | `(m)加入/移出最愛` ＋ `(y)只列最愛` | caption `看板列表`（**與分類子分類無法區分**） | 舊 ❌ `all`／新 ✅ `class`（使用者定案，排序動態 ⇒ 拼接可能重複／漏板） |
| 全部看板 | 最愛按 `y` → `class_bid=0` + `LIST_BRD()` | 同熱門看板 | caption **仍是** `我的最愛` ＋ `(m)加入最愛`／row 1 `[y]只列最愛` | ❌ `all`（上萬列，evict 體感未驗） |
| 「新文章」模式 | 任一看板列表按 `c` | 同上之一 | 同上之一 | ❌ `newflag`（row2「總數」） |
| **精華區的目錄**（含文摘） | 列表按 `z`；c0ce95bf 起文摘也搬進來（看板按 `Tab` ＝精華區的「◆ [文摘]」） | 無（不接管） | 【精華文章】＋欄位列「編號 標題 編選 日期」＋底列 `精華列表` | ✅ `essence`（只有電腦版面） |
| 分類看板**根** | 主功能表 `C`（`class_bid==1`） | 無 footer | caption `分類看板` | ❌ 指紋不命中（row0 是【分類看板】） |

**精華區**（`board_list_parse.js#classifyEssenceListScreen`，2027-01）：`gem.c` 的目錄跟看板列表同一個 psb 清單
（編號 1 起的絕對位置、分頁對齊、數字跳號、`^L`），所以同一支 session 接管，只有這些不同：
- `classifyBoardListScreen` **不認它**（新文章標記、最愛、首頁都靠那支判「這是看板列表」）；`_collectFacts` 另外問。
- 手機版面不接管（`_essenceList` 看 `core.mobile`）：那裡是精華區卡片。板主的「精華管理」、有標記項目、輸入欄開著、
  空目錄、舊版精華區 ⇒ 照舊原生。
- 同一份清單的判準是編號後面那一段的中英數字（`listRowIdentity`），不是板名；進出子目錄＝內容不同 ⇒ 重建。
- `b`／`e`／`l`／`t`／`v`／`V` 沒有綁（`gem.c#announce_base_cmds`）⇒ 原樣送；沒有已讀、最愛的右鍵項。
- 看不到的項目按 Enter，PTT **零回應**（`gem.c#isvisible_man`，同 I5）：編號後面是 `X`（板主限定）⇒ 本地擋掉；
  `)`（隱藏，板友看得到、畫面分不出來）⇒ 照送但附 `\f`，還停在原來那一項就說「沒有開放閱讀」（`essenceRowLock`）。
守護：unit `board_list_parse`／`board_list_session`，offline e2e `essence_smooth_scroll`（假 server 翻頁、進子目錄、讀文章退回），
測試站 `helpers/walk_essence.js`（真的 `mbbsd`＋`gem.svc`：捲到底再回頂、進出目錄與空目錄、讀文章退回原處、文摘、退回文章列表）。
2027-01-02 另在測試站走過一遍都正常：剛好一頁與一項的目錄、跳號（含超過總數）、`f` 讀下一篇後退回停在那一篇、沒綁的鍵、
`/`／`?`／`h`／`i`／`^Y`／`z`（多層跳號）、`t` 標記後停在原生、自己管理的目錄（精華管理）停在原生、連按翻頁或 End 後馬上 Enter、
手機卡片進出、電腦與手機版面互換。

前提：row0 以 `【看板列表】` 開頭（`src/js/screen_titles.js#rowHasTitle`，**`【X】` 與 ` X ` 兩種形狀都吃**，理由見
protocol §11.9）**且** footer caption 是看板列表（`src/js/screen_captions.js#isBoardListFooter`）→ row2 是「編號」
還是「總數」（`board.c:1338`，畫面自己就分得出 newflag，不必攔 `c` 鍵）→ 變體 → 游標停在 body 且該列有編號。
舊版 **`(y)只列最愛` 要先於 `(m)加入/移出最愛` 判**，兩者都以 `(m)` 開頭。

**終端機列數不限 24**：engage 條件（`board_list_session._engageEligible`）只要求
`buf.rows >= 24`（下界＝server 端 clamp，`mbbsd/term.c:55`）。**不可寫死 `=== 24`**：
設定頁「固定字體大小」的列數由視窗高度反推，寫死會讓整個功能靜默失效。
整條管線的幾何本來就是 `buf.rows` 推導的（`_bodyRows() = rows - 4` ＝ pttbbs 的
`p_lines`），沒有對 24 的實質依賴。見 `docs/terminal-size.md`。

⚠ **guest 沒有我的最愛**：`choose_board` 開頭 `if (!cuser.userlevel) LIST_BRD();`
（`board.c:1665`）⇒ guest 按 `F` 落到「全部看板」。offline cassette 只能錄分類子分類。

---

## 2. PTT 端事實（讀 `3rd_script/pttbbs` 確認，CONFIRMED，勿再猜）

讀碼備忘：該 repo 是 **Big5**，`grep` 要加 `-a`，搜中文先 `iconv -f UTF-8 -t BIG5`，
讀片段 `| iconv -c -f BIG5 -t UTF-8`。

行號出處＝舊版（03cdf5eb）；「newui」欄＝新版（上游 `main`，原 `piaip.newui` 分支）的函式（`choose_board` 已搬進
`psb.c#psb_main`，`main@908bb063` 覆核）。

| 事實 | 出處（舊） | newui |
|---|---|---|
| 版型：`showtitle` row0 → 熱鍵列 row1 → `vbarf` 欄位列 row2 → body row 3..22（`myrow=2; while (++myrow < b_lines)`，b_lines=23、p_lines=20）→ `vs_footer` 在 row 23 | `board.c:1306-1364`、`var.c:297-299` | CONFIRMED：`header_lines=3`／`footer_lines=1`、`rows = t_lines - 4`（`board.c#choose_board`、`psb.c#psb_main`）；row1 改 `vs_cmd_bar(VS_SUB_HEADER)`（§11.10） |
| **分頁對齊**：`head = (num / p_lines) * p_lines` ⇒ 頁永遠是 `[0,20) [20,40) …`，**跨頁零重疊** | `board.c:1710-1716` | CONFIRMED（鍵盤路徑）：`psb.c#psb_sync_cache` 游標出窗才 `base = (curr / rows) * rows`。**例外**：server 端滑鼠滾輪 `base ± 1`（`psb.c#cmd_dispatch_layers`），只在 client 送 SGR 回報時發生，見 §2.2 |
| 序號欄 `prints("%7d", head)`（head 已 ++）⇒ **編號＝1-based 絕對位置**，可直接當 merge key／跳號目標 | `board.c:1374,1390,1427,1462` | CONFIRMED：`board.c#brdlist_renderer` `head = idx + 1` |
| 游標＝`cursor_key(3 + num - head, 0)` → 半形 `>` 後 move 回同格。`%7d` 右對齊 ⇒ `>` 只蓋前置空白，**永遠不蓋數字** | `board.c:1717-1720`、`stuff.c:214-251` | CONFIRMED：`psb_main` `header_lines + curr - base` → `board.c#brdlist_cursor`（分類根是 col 10） |
| `search_num` 把 `clen > max` 夾到 `max`（＝brdnum），之後 `brdlist_foot()` **重畫 footer** ⇒ 跳號落地幀是完整的看板列表 | `stuff.c:189-208`、`board.c:1843-1845` | CONFIRMED：`board.c#board_cmd_num`（`curr = total` → `psb_sync_cache` 夾到 `total-1`；`redraw_footer_lines = 1`）。newui 的 read.c 跳號也改成重畫 footer（協定 §4 ✚） |
| newflag 時 `%7d` 印的是 `B_TOTAL`（文章總數）；群組板／無權限板印 `%7s` 空白 | `board.c:1462-1466`、`1376,1425,1471` | CONFIRMED：`brdlist_renderer` |
| 無權限板：`prints("%7d", head)` **緊接** `prints("X%c …")` ⇒ 數字後面沒有空白 | `board.c:1427-1435` | CONFIRMED：`brdlist_renderer` |
| `num` 是 **`static int`** ⇒ 游標位置跨進出保留（等同 read.c 的 getkeep 語意） | `board.c:1646` | **變了**：`choose_board` 仍把 `num` 傳進 `cmd.curr`，但 `psb.c#psb_init_defaults` 在 loader 之前看到 `total == 0` 就把 `curr` 歸零 ⇒ **每次重新進 `choose_board` 都落在第 1 列**（newflag 時是 `board_find_first_unread`）。進板→退板仍在同一個 `psb_main` 迴圈，游標保留 |
| Enter 的三種落點：一般看板 → `Read()`；目錄／群組看板 → 遞迴 `choose_board`（新的編號空間）；**分隔線（`NBRD_LINE`）與無權限板 → switch 直接 break，零回應** | `board.c:1928-2018` | CONFIRMED：`board.c#board_cmd_select` → `board_enter_normal`（`!HasBoardPerm` 直接 return）／`board_enter_group`／`board_enter_fav_folder`；`NBRD_LINE` return 0 且無任何 dirty ⇒ 零回應 |
| 離開：`←`/`q`/`e`/EOF；有 `/` 關鍵字篩選時先清篩選（留在列表） | choose_board `case 'e': case KEY_LEFT: case EOF: ch='q'` | CONFIRMED：`board.c#boardlist_cmds` → `board_cmd_quit` |

### 2.1 ⚠ 導覽鍵會 wrap（與 read.c 不同，設計的承重點）

`choose_board` 的 switch 刻意用 fall-through 做 wrap（`board.c:1751-1840`；newui 搬成
`board.c#board_cmd_pgup/pgdn/up/down/home/end`，語意逐鍵相同，CONFIRMED；另多了 `Ctrl-B`/`Ctrl-F` 翻頁）：

| 鍵 | 行為 |
|---|---|
| `PgUp`/`P`/`b` | `if (num) num -= p_lines;` 否則 **fall through 到 `KEY_END`** ⇒ 第一項按 PgUp 瞬移板尾 |
| `PgDn`/`空白`/`N` | `num == brdnum-1` ? **`num = 0`** : `num += p_lines` ⇒ 最後一項按 PgDn 回捲第 1 頁 |
| `↑`/`p`/`k` | `if (num-- <= 0) num = brdnum-1` |
| `↓`/`n`/`j` | `if (++num < brdnum) break;` 否則 fall through `num = 0` |
| `End`/`$` | `num = brdnum-1`；`Home`/**`0`** | `num = 0` |

**本地游標照 web 慣例夾住，不照抄 wrap**（2026-09-02 使用者拍板）。守護在
`board_list_session.test.js`「本地導覽（游標夾住…）」那組。

### 2.2 server 端滑鼠（newui）

`psb.c#cmd_dispatch_layers` 只在 `key == KEY_MOUSE`（client 送 SGR 回報）時處理滑鼠：滾輪把
`base` 移 ±1（**打破分頁對齊**）、左鍵＝選取＋Enter。本 client 只在 `listRenderMode === 'native'`
且 pref `mouseServerReport` 開、主機也開了 tracking 時才回報（`pttchrome.jsx#_serverMouseReportable`、
`mouse_regions.js#resolveMouseGates`）⇒ 好讀接管期間不會送。原生鏡像（functionMode）期間的滾輪可能讓
server `base` 不對齊：抓頁以**絕對編號** merge、`boardListFetchVerdict` 只看游標落點 ⇒ 正確性不受影響，
只是那一腿補到的新列變少。**日後若在接管期間送回報，必須先處理 base 不對齊。**

---

## 3. 為什麼抓頁**不用** PgUp/PgDn（與文章列表的最大差異）

文章列表好讀的每次 prefetch 是「錨點跳號 → PgUp/PgDn」兩腿。看板列表改成**一腿跳號**：

- 編號＝絕對位置且分頁對齊 ⇒ 跳到 `緩衝邊界 ± 1`，server 自己會把 `head` 對齊到含它的那一頁。
- `search_num` 的夾值讓同一腿順便探邊：**往下跳一號卻停在原地就是板尾**
  （`boardListFetchVerdict`），不必第二腿、也不必處理 §2.1 的 wrap。
- 一次 round-trip（非鏈式時文章列表要兩次）。

代價：跳號腿一律 `fullRepaint`（附 `\f`）——目標與真游標同頁時 PTT 零回應，
而 `term_buf` 只在有活動時起 settle 計時器（協定 §6，同 `list_session` 的每一條跳號腿）。

`_edgeUp` 另有免費來源：`bufferEdgeNum(nums,-1) === 1` ⇒ 目標會是 0，直接判定上緣、零 byte。

---

## 4. 架構

### 4.1 兩個 session、一個旗標、一條佇列

`buf.listRenderMode`（`native`|`buffer`|`frozen`）**共用**——它已是十幾個消費端的分岔點
（滑鼠座標換算、左鍵、滾輪、游標高亮、`term_buf.onMouse_move`…），開第二個旗標＝每個
消費端寫兩次判斷。兩種畫面互斥，共用安全。

但兩個 session 都掛在 `screenSettled` 上，**同一幀**可能一邊 engage、另一邊收攤
（進板：ListSession engage、BoardListSession 收攤；離板：反過來）。故加兩層所有權，
都在 `src/js/list_render_owner.js`：

| 層 | 欄位／函式 | 規則 |
|---|---|---|
| 畫面 | `buf.listRenderOwner` ＋ `defineOwnedRenderMode` | 寫 buffer/frozen ＝宣告所有權；寫 native ＝**只釋放自己持有的**；讀 ＝別人持有時回 `'native'` |
| 佇列 | 命令 kind 的 `BRD_CMD_PREFIX`（`'brd-'`） | 各自的 settle handler 只在 in-flight 是自己的命令時才 `queue.onSettle`（兩邊的 facts 形狀不同，判錯是靜默的） |
| 收攤 | `queue.flushKind('brd-')` | **不得**用 `flush()`：整條 flush 會殺掉對方剛排進去的 prefetch |

⇒ **兩個 listener 誰先跑都得到同一個結果**。守護 `tests/unit/list_render_owner.test.js`、
`command_queue.test.js` 的 flushKind 那組。

`App.activeListSession()`（`pttchrome.jsx`）是「現在誰在畫列表」的**唯一真相源**，
七個分派點（鍵盤／貼上／IME／功能鍵／左鍵／滾輪／捲動事件／render 分支）一律走它；
`term_view` 這一側收斂在模組層純函式 `listOwnerOf(core)`。

**建構順序有意義**：`boardListSession` 排在 `listSession` **之後**（`pttchrome.jsx`），
於是「進板」那一幀 ListSession 先 engage、我們後收攤，收攤的 `flushKind` 才不會撞到它。

### 4.2 緩衝與渲染

| 項目 | 位置 |
|---|---|
| 緩衝 | `buf.brdListLines` / `buf.brdListLineNums`（**獨立**於 `listLines`，否則兩邊 cleanup 互踩） |
| 累積 | `term_view.accumulateBoardListLines`（`_brdNumMap`，編號當 key、整列覆蓋） |
| 視窗 | `term_view.buildBoardListWindowLines`（header 3 ＋ 整段序列 ＋ footer） |
| 序列 | ＝整份緩衝（無黑名單過濾、無置底門控）⇒ 位置就是索引 |
| 上限／連續段 | 共用 `evictListBuffer` / `pruneListToSegment`（key 換成看板編號） |
| 捲動數學 | 共用 `js/list_scroll.js`（`topPosFromScrollTop`/`anchorScrollTop`/`revealScrollTop`/`revealPlan`…） |
| 補頁位移 | 共用頂端保留區（`screen.absorbListShift`，甩動中不寫 scrollTop；見 `docs/easy-reading-list.md`「純位移不寫 scrollTop」）。到頂判準 `_atTopEdge`＝`_edgeUp` **或緩衝含第 1 項**；上緣在不重繪的路徑確認時要當場 `_syncReserveTarget`，否則保留區留著＝滾輪捲得進空白。保留區上限＝緩衝第一項編號 − 1 列（`listReservePx` 的 `rowsAbove`）：多出來的部分要寫 scrollTop 才收得掉、捲動中一直延後，補到第 1 項時就是一塊捲得進去的空白；有上限則補到頂正好吸收完 |
| 渲染輸出 | 共用 `_listWindowLines` / `_listCursorRow`（`clientToPos`／游標底色／複製選取都讀它） |

**enhance 的 `pageState` pin 成 1（MENU）且不帶 `listEasyReading`／`inListContext`**：
`computeAnnotations` 的 `PAGE_LIST` 分支會對每一列跑 `parseListAuthor` ＋黑名單比對，
而看板列的「作者欄」（cols 17-28）落在板名尾巴＋類別上，誤命中就**整個看板消失**。
pin 1 只跑 `applyFunctionKeys`，而 `functionKeyRows(1,n) === functionKeyRows(2,n)`
⇒ 功能鍵按鈕零損失。滑鼠的欄位規則讀的是 `buf.pageState`（在看板列表仍是 2），不受影響。
守護 `tests/unit/board_list_render.test.js`（含「誤用 pageState 2 就會整列隱藏」的對照組）。

### 4.3 狀態機（`transitionBoardListSession`，純 reducer）

`idle` → `active` ⇄ `functionMode`；`active` → `opening`；`active` → `suspended` → `active`。

**`suspended`（進板）**：進板時把畫面所有權交還，但**緩衝／捲動錨／變體整份留著**，退板回來
原樣接上（同 `list_session` 的 suspended，文章列表好讀的不變量 N6）。若退板後重新 `seed`，錨會
變成 server 落地頁的頂列，而 `head = (num / p_lines) * p_lines` 是 20 列分頁（board.c:1710-1716）
⇒ 使用者捲到視口最下面的看板進去再退出，會被吸附回畫面中間。

**別名守門（承重）**：同變體的**不同清單**共用同一個編號空間形狀——分類看板的目錄列
（`NBRD_FOLDER`）Enter 會遞迴進另一份 `choose_board`，footer 變體一模一樣（board.c:1279-1290
只看 `IS_LISTING_FAV`/`IN_CLASS`）。所以 resume 要過**兩道**守門：

1. 開板交易的落點是**另一個編號空間**（`brdlist`／`brdlist-other`／`menu`）才 `_reset()`；
   其餘（進板畫面、文章列表、prompt、落點未知）一律 `_suspend()`。
   **這道是排除法，不可以寫回「落點是 `article-list` 才 suspend」**：
   開板的落地幀通常**不是**文章列表，而是進板畫面 —— `Read()` 在 `i_read()` 之前先跑
   `more(<板>/notes)` ＋ `pressanykey()`（ctx 判成 `'other'`），而且它只在
   `currbid != bnote_lastbid` 時出現（同一連線第二次進同一板就沒有）⇒ 白名單版的守門會
   **時好時壞**：手測若進的是剛才進過的板就看不出來。
2. 退板落地幀再過一次內容指紋 `landedSameList`：落點那一列的**板名**（`parseBoardListName`）
   要跟緩衝裡同編號那一列相同，**而且整頁掃一遍**——落地頁每一列只要在緩衝裡有同編號的
   列，板名就必須一致（緩衝沒有的編號不算證據）。有任一列矛盾就 `seed`（整份重建）。
   整頁那半是 gate 1 放寬後補上的承重：群組看板（`BRD_GROUPBOARD`）遞迴也先過進板畫面
   （board.c:1992-1998 同樣是 `more(notes)`＋`pressanykey()`）⇒ 它也會經過 `suspended`，
   而它的落點是第 1 列（board.c:1985 `num = 0`），只比游標那一列的話「第 1 列剛好同名」
   就會把兩份清單 merge 進同一個緩衝（靜默錯誤）。

`parseBoardListName` **不用固定欄位**：未讀標記 `unread[1]` 是全形「ˇ」（board.c:1343），
`rowToText` 會把它收成**一個**字元 ⇒ 板名的字串索引隨已讀/未讀位移一格；改抓「編號之後的
第一個 ASCII 識別字」。守護：`board_list_parse.test.js` 的 `parseBoardListName` 那組、
`board_list_session.test.js`「進板 → 退板：緩衝與捲動錨跨畫面保留」。

| 狀態 | 事件 | 結果 |
|---|---|---|
| idle | settle `brdlist` ＋ engageEligible | active：`seed` + `start-fill` |
| active | settle `brdlist` 同變體 | `continue-fill` |
| active | settle `brdlist` 換變體 | `rebuild`（編號空間換了） |
| active | settle `article-list` | **suspended：`suspend`**（緩衝／錨留著，等退板） |
| active | settle `menu` | idle：`cleanup`（上一層是另一個編號空間） |
| active | settle 其他（含 `brdlist-other`） | 交易在飛／剛被消費 → stay；否則 functionMode：`enter-native`＋banner |
| active | key nav / open / leave / passthrough / native-inplace | move-selection / opening+begin-open / opening+begin-leave / functionMode（passthrough＝原生鏡像；native-inplace＝**凍結交易，全程不切原生**）|
| functionMode | settle `article-list` / `menu` | idle：`cleanup` |
| functionMode | **`resume-probe`**（靜置探針）| `holdReason==='passthrough'` ∧ 無 in-flight ∧ `ctx==='brdlist'` ∧ engageEligible → active：`seed`＋`start-fill`。**不可以走「回 idle 等下一個 settle」**——畫面靜止時不會再有 settle，那會卡死 |
| functionMode（frozen） | 凍結落地交易的最後一步落地（`_beginLandingTransaction`，`resumeOnLanding`：重新整理 `/`→⏎）| 同探針的條件、不等靜置 → active：`seed`＋`start-fill`；認不出 → `_enterNative`（交給探針）。合約見 `docs/easy-reading-list.md`「落地即回好讀」 |
| functionMode | 其他 settle | stay（繼續鏡像；settle 本身永不解除 hold）|
| suspended | settle `brdlist` ∧ 同變體 ∧ `landedSameList` ∧ engageEligible | active：`resume-in-place`（採用落點游標，**捲動錨不動**） |
| suspended | settle `brdlist`，但換了一份清單 | active：`seed`＋`start-fill`（整份重建） |
| suspended | settle `brdlist`，但 !engageEligible | idle：`cleanup` |
| suspended | settle `menu` | idle：`cleanup`（交易在飛時 stay，同 functionMode 的 AID 守門）|
| suspended | 其他 settle（板內翻頁、讀文、prompt…）| stay |
| opening | 任何 settle | stay（落地由 queue 的 expect 判） |
| 任何 | `pref-off` | idle：`cleanup` |

#### 背景填充要**雙向**（2026-09-03 live 實測）

`choose_board` 的 `num` 是 static ⇒ 舊版 PTT 記得上次離開的位置，**進來常常直接落在最後一頁**
（newui 一律從第 1 列進來，見 §2；但進板→退板仍會落在任意位置，雙向照樣需要）。
只往下填的話那一腿一次就撞到板尾（`search_num` 夾值），背景填充就此結束 —— 實測
`buffered=4`、視口 20 列、上面整份清單要等使用者自己按 ↑ 才補得回來。
`_maybeFill` 因此是「先往下、下面到邊了再往上」，而且**視口還沒填滿時無條件補**
（那不是預抓，是這一頁本身畫不滿）；頁數額度（`FILL_MAX_PAGES`）在 End 落地、退板回來而緩衝不滿一個畫面時重算（`_allowShortFill`），不然會空到下一個鍵；`_enqueueFetch` 判到 edge 之後也要再叫一次
`_maybeFill` 才換得了方向。回歸守護在 `board_list_session.test.js`。

### 4.4 交易

| 交易 | 序列 | expect |
|---|---|---|
| 抓頁 `brd-fetch-up/down` | `<base±1>\r` ＋ `\f` | 停在 body 且有編號 → `boardListFetchVerdict` 判 edge |
| End `brd-jump-end` | 原生 `ESC[4~` ＋ `^L` | 停在 body 且 curX≤1（board.c:1830 `KEY_END`／`$` → `num = brdnum-1` CONFIRMED） |
| Home `brd-jump-home` | 原生 `ESC[1~` ＋ `^L` | cursorNum === 1（board.c:1768 `KEY_HOME`／`0` → `num = 0`） |
| 跳號 `brd-jump-number` | `<n>\r` ＋ `\f` | 停在 body → `rebuild`（落點可能離緩衝很遠） |
| 游標同步 `brd-*-sync-jump` | `<sel>\r` ＋ `\f` | `cursorNum === sel ∧ 同變體 ∧ 整頁板名不與緩衝矛盾`（`_listContradicts`；換了清單同編號是別的看板，後面緊接 Enter／←）。要不要同步看 `_serverCursorAt(sel)`：本 session 的 `brd-*` 命令還在線上時 `_serverNum` 是舊值（onDone 才更新）⇒ 一律同步 |
| 進看板 `brd-open-board` | `\r` | **任何 settle**；onDone → 落點是另一份清單／選單（`brdlist`／`brdlist-other`／`menu`）才 `_reset()`，其餘（進板畫面／文章列表／未知）`_suspend()`（緩衝留著）|
| 回上層 `brd-leave` | `\x1b[D` | 同上 |
| passthrough `brd-native-key/paste/input` | 原鍵／Big5 bytes ＋ `\f` | 同上（畫面已是原生鏡像）|
| A 類鍵 `brd-native-inplace` | `t`／`v`／`V` ＋ `\f`（必要時先 `brd-inplace-sync-jump`）| `brd.parked ∧ cursorNum≠null ∧ 同變體` → `_resumeInPlace`（採用落點、**錨不動**）；落點不在緩衝 → `rebuild` |

「進看板／回上層一律 `expect: () => true` + onDone 收攤」是刻意的：落點有三種
（文章列表／另一份看板列表／主功能表·分類根），在 expect 裡窮舉遠比「收攤後讓
**同一個 settle** 的 reducer 依內容重新決定」脆弱。收攤後 state 回 `idle`，
`_settleEvent` 讀到的 `inFlightKind` 已是 null ⇒ 是看板列表就當場重新 seed，
是文章列表就由 ListSession 接手（它的 handler 在同一輪已經跑過）。開板那條的
「收攤」是 `_suspend()`（緩衝留著）而不是 `_reset()`，其餘不變。

**已知缺口（未做）**：`suspended` 只涵蓋「進板 → 退板」。**進資料夾／群組看板再退回
上一層清單**仍會重新 `seed` ⇒ 上一層的視野被 server 那一頁重新釘住。要修得存一疊
上層清單的緩衝與錨（父子同變體、編號空間形狀相同，所有權與別名守門都要重寫），
本期刻意不做。

### 4.5 鍵盤白名單（枚舉即合約）

同義鍵照 `board.c:1751-1840`，**與 read.c 有兩處不同**：PgUp 多一個 `b`、`0` 是 Home；
離開是 `←`/`q`/`e`（`e` 在 board.c 新舊版都是離開；2026-09-25 前誤分成 passthrough）。開是 `Enter`/`→`/`r`/`l`。`1-9` 走本地浮層收集跳號。
**A 類鍵（原地重繪，2026-09-03）＝`t`／`v`／`V`**：`t` 是 `fav_tag`/admtag 後 fall through 到
`KEY_DOWN`（游標下移一列），`v`/`V` 是 `brc_toggle_all_read` → `show_brdlist(head,0,newflag)` 原地重畫
（board.c:1802/1871）。三者都不開 prompt、不換編號空間 ⇒ 走**凍結交易**（`native-inplace`），
全程看不到原生。**`*`（tag all）刻意不在此組**：它一次翻掉整份清單的 tag 標記，緩衝裡其他頁會殘留
舊標記 ⇒ 歸 passthrough（切原生，回來整份重建）。
Ctrl 組合、Alt 重映射鍵（Alt+R/T/W/V ＝ `^R/^T/^W/^V`）與其餘一切 → passthrough（**有序號選取且真游標
落後時先 `native-sync-jump`**，再切原生鏡像＋代送）。等游標時接著按的鍵不掉，見 `docs/easy-reading-list.md` 不變量 12a-1。Ctrl/Alt 這兩類 2026-09-13 前被擋在序列之外因而跳過
同步腿，而 board.c 有一整組吃真游標的鍵（`:1890 Ctrl-S`、`:2044 Ctrl-T`、`:1731 Ctrl-W`）——根因與守則見
`docs/easy-reading-list.md` 不變量 12。操作完成、畫面靜下來 250ms 後由**靜置探針**
自動重新 engage（pref `enableListNativeAutoResume`，預設開；關掉＝停在原生，進板／回上層才恢復）。
探針的三個條件與時鐘來源與文章列表完全相同，見 `docs/easy-reading-list.md`「靜置探針」節。
送不出 byte 的鍵（F1/CapsLock…）→ `ignore`，判準是 `keyEventToBytes(e) == null` 本身。

---

## 5. 不變量

- **I1 所有權**：畫面／佇列／收攤三層都要 owner-aware（§4.1）。新增分派點一律走
  `App.activeListSession()`，不要自己讀 `buf.listRenderMode` 再猜是誰。
- **I2 單一線上鍵**：共用 `App.commandQueue`，禁止自建；命令一律 `brd-` 前綴。
- **I3 wrap-aware**：本地游標夾住 ≠ 不用管 wrap。**若日後改回用 PgUp/PgDn 抓頁**，
  邊界判定必須重寫（§2.1）：落點朝反方向大幅位移 ⇒ 判 edge 且**丟棄該落點**。
- **I4 newflag**：兩道防線缺一不可 —— 指紋層看 row2 是「編號」還是「總數」；
  `c` 鍵本來就在 passthrough 名單裡（切原生後緩衝作廢）。
- **I5 零回應的 Enter**：分隔線（`NBRD_LINE`）與禁入／隱板列，PTT 一個 byte 都不回
  ⇒ **必須在本地擋掉**（`isBoardListSeparatorRow` / `isBoardListBlockedRow`），
  送出去只會凍畫面到逾時。
- **I5b hold 分兩種**（同 `docs/easy-reading-list.md` N1）：`beginExternalNavigation()`（AID 跳文／
  長推文）寫 `'external'`，**永不自動解除**；非白名單鍵／自癒降級寫 `'passthrough'`，才吃靜置探針。
- **I5c A 類凍結交易不得動捲動錨**（同 N6）：`_resumeInPlace` 只採用落點＋reveal，
  不走 `_adoptLanding`（那會把 `_topNum` 重設成原生畫面頂列 ⇒ 視野瞬間跳走）。
- **I6 離開範圍即退回原生**：每個 settle 都重跑指紋，一旦不是 `fav`/`class`
  就切原生鏡像／收攤，**不可沿用舊緩衝繼續畫**（編號空間已換）。
- **I7 golden 快照**：改 `render/screen.js` 或列輸出必跑 `render_dom_equivalence.test.js`。
- **I8 `view.conn`**：送資料一律走 queue／`view._send()`，禁止 `this.view.conn.send(...)`。

---

## 6. 測試

| 層 | 檔 | 蓋什麼 |
|---|---|---|
| unit（純函式） | `tests/unit/board_list_parse.test.js` | 指紋三變體／CLASSROOT・文章列表・主功能表必須不命中／newflag 不 engage／逐列編號（含禁入列數字後接 `X`）／抓頁目標與 edge 判定 |
| unit（session） | `tests/unit/board_list_session.test.js` | reducer 轉移表、鍵盤白名單、游標夾住（三條 wrap 回歸）、抓頁與探邊、Enter 的本地守門、離開、佇列所有權 |
| unit（累積） | `tests/unit/board_list_accumulate.test.js` | 編號 key／整列覆蓋／`>` 要被 `%7d` 蓋回／跨頁零重疊／header・footer 快取不被 prompt 污染／視窗組裝與補列 |
| unit（渲染） | `tests/unit/board_list_render.test.js` | `bodyStart:3`、header・footer 不進視口、**pageState 必須 pin 成 1**（附對照組） |
| unit（所有權） | `tests/unit/list_render_owner.test.js`、`command_queue.test.js` | 兩個 listener 誰先跑結果相同；`flushKind` 只清自己的 |
| offline e2e | `tests/e2e/offline/board_list.offline.spec.js`（素材 `scn-boardlist-class`：分類看板子清單，guest 可錄、不含個人最愛） | 真瀏覽器＋真 PTT 錄的往返：接管、視口建得起來、捲動只動 body、End/Home 真的移動選取、`/` 切原生鏡像後自動回來。`←` 收攤不重放（自動回復的重新 seed 次數依計時而異，bytes 對不上），由 unit 守 |

錄 scenario 卷（`record:scenarios`）時的兩條硬規則：
1. 主功能表的字母鍵只是**移動游標**，要 `F` 之後再 `Enter` 才進得去（menu.c 的 hotkey 語意）。
2. 導覽類斷言前一定要等 `commandQueue.idle`：抓頁在飛時 `_requestEnd`/`_requestHome` 是**前景優先**
   （丟未送出的 prefetch、`expedite` 縮短在飛的那筆，見 easy-reading-list.md 不變量 18）；只有
   `hasKind('brd-jump-')`（連按去重）會真的不排 ⇒ 要等的是「上一個跳號落地」，不等就可能在「什麼都沒發生」上綠掉。

**offline 素材只錄「分類看板子分類」**：guest 沒有我的最愛（§1），而我的最愛是個人偏好清單，不可入 repo。
分類子分類是站台公開內容、guest 可達，footer 變體與我的最愛只差一句文案 ⇒ 渲染／捲動路徑覆蓋度等價。
細節見 `docs/offline-replay-testing.md`。

---

## 7. 未做（明確的 out of scope）

- 「全部看板」：上萬列，`MAX_LIST_ROWS=300` 的 evict 體感未驗。「熱門看板」舊版不 engage、新版因無法與分類子分類區分而會 engage（§1）。
- 跨清單 resume：只有「進板→退板」走 `suspended` 沿用緩衝；`y`/`c`/`/`／進出分類都會換掉整個編號空間、重新 seed。
  要做的話指紋要能分辨「同一份清單」（footer 變體 ＋ row1 ＋ brdnum 推估）。
- 背景 prefetch 的頁數上限目前寫死 3 頁（`FILL_MAX_PAGES`），與文章列表共用
  `easyReadingListPrefetchCount` 當目標列數。
