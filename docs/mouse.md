# 滑鼠（總體設計）

2026-08 整套重新設計。動 `mouse_regions.js`／`mouse_geometry.js` 或任何滑鼠入口
（`term_buf.onMouse_move`、`pttchrome.mouse_click/middleMouse_down/mouse_scroll`、
`term_view.onListMouseMove`、`list_session.onMouseClick`）前先讀這份。

## 分層

| 層 | 檔案 | 職責 |
|---|---|---|
| 決策（純函式） | `src/js/mouse_regions.js` | 這一格是什麼動作、指標長什麼樣、可點區起始欄、各 pref gate |
| 幾何（純函式） | `src/js/mouse_geometry.js` | client x ↔ col、提示帶矩形 |
| 命中排除 | `src/js/preview_targets.js` | 「點在預覽媒體上」的選擇器 |
| 原生畫面套用 | `term_buf.onMouse_move` | 寫 `mouseAction`／`nowHighlight`／指標／提示帶 |
| 列表好讀套用 | `term_view.onListMouseMove` + `list_session.onMouseClick` | 虛擬視窗自己一套 |
| 事件入口 | `pttchrome.jsx` | `mouse_click` / `middleMouse_down` / `mouse_scroll` |
| 標示 | `cursor_highlight.js` + `term_view.applyCursorHighlight` | 滑鼠與鍵盤共用，**唯一真相源**；來源／樣式分兩層見下方「游標列標示」，仲裁見「底色仲裁」 |

## pref schema（`pref_storage.js`）

| key | 預設 | 值域 | 說明 |
|---|---|---|---|
| `useMouseBrowsing` | `true` | bool | 總開關，管得住底下全部 |
| `mouseBrowsingHighlight` | `true` | bool | **來源層**：滑鼠停留的那一列要不要標示 |
| `keyboardCursorHighlight` | `true` | bool | **來源層**：鍵盤游標列要不要標示（UI 在「一般」分頁） |
| `cursorRowBrighten` | `true` | bool | **樣式層**：整列提亮、背景不動（UI 在「一般」分頁） |
| `cursorRowBackground` | `false` | bool | **樣式層**：整列上底色（UI 在「一般」分頁） |
| `mouseBrowsingHighlightColor` | `2` | 1..15 | 底色樣式的顏色，滑鼠與鍵盤共用（UI 在「一般」分頁） |
| `mouseLeftClick` | `true` | bool | 列表點標題開文＋文章左側退出＋自訂指標 |
| `mouseListClickStart` | `'author'` | push / date / author / title | 文章列表從哪一欄起可點（＝底色起始欄），見下方「點擊範圍」 |
| `mousePushClickStart` | `'content'` | author / content | 推文列可點區（點了高亮同一推文者）的起點 |
| `mousePushClickEnd` | `'content'` | content / date / time | 同上終點（time＝整列到底） |
| `mouseFunctionKeys` | `true` | bool | 畫面上的功能鍵提示變成按鈕（見下方「功能鍵按鈕」） |
| `mouseEdgePaging` | `true` | bool | 邊緣點擊翻頁：頂列 Home／底列 End／右緣上下半翻頁（文章內是整片上下半），見下方「邊緣翻頁區」 |
| `mouseMiddleClick` | `2` | 0 關閉 / 1 貼上 / 2 左方向鍵 | 預設 2（＝回上一層）：BBS 的「返回」是最高頻操作，中鍵貼上在這個 client 幾乎用不到（2026-09-16 從 `0` 翻） |
| `mouseWheel` | `1` | 0 關閉 / 1 上下頁 | |
| `mouseBackNav` | `1` | 0 關閉 / 1 左方向鍵 | 攔截瀏覽器的「返回」→ `←`。**一個 key 涵蓋所有來源**（觸控板左滑手勢／側鍵／`Alt+←`／`⌘[`／工具列），它們是同一條實作（見「手勢與瀏覽器返回」） |
| `mouseWheelSmoothScroll` | `true` | bool | 開＝列表好讀的 body 視口走 `overflow-y:auto`，**捲動整個交給瀏覽器**（與文章好讀同一套引擎）；關＝視口改 `overflow:hidden`，滾輪退回一次一頁（手機版面例外：手指捲動一律交給瀏覽器）。**只作用於文章列表好讀模式**（其餘畫面沒有這個選擇，見下方 render 分支表） |

| `mouseServerReport` | `false` | bool | 把點擊與滾輪回報給 PTT server（XTerm SGR）。開啟後我們自己那套滑鼠語意整組讓位，見「PTT server 端的滑鼠回報」。**預設關**：PTT 的 `UF_MOUSE` 預設關，開了等於把滑鼠交給 server |

### 舊 → 新 key 對照（**刻意不做遷移**）

| 舊 key | 舊值域 | 去向 |
|---|---|---|
| `mouseLeftFunction` | 0 無 / 1 Enter / 2 右方向鍵 | 刪除 → `mouseLeftClick`（行為導向，不再是按鍵層級） |
| `mouseMiddleFunction` | 0 無 / 1 Enter / 2 左方向鍵 / 3 貼上 | 刪除 → `mouseMiddleClick`（**值域不同**，1 從 Enter 變貼上） |
| `mouseWheelFunction1/2/3` | 0 無 / 1 上下行 / 2 上下頁 / 3 同標題前後篇 | 刪除 → 單一 `mouseWheel`；按住左／右鍵的兩組設定整個移除 |
| `mouseSwipeHorizontal` | 0 關 / 1 左右方向鍵 | 刪除 → `mouseBackNav`（2026-09 兩者合併成同一條實作，永遠一起開關；右滑「進文」一併移除） |
| `mouseBackButton` | 0 關 / 1 左方向鍵 | 刪除 → `mouseBackNav` |
| `mouseMisclickGuard` | bool | 刪除 → `mouseListClickStart`／`mousePushClickStart`／`mousePushClickEnd`（2026-10，issue #56；開關變三個範圍選項，殘留的 `false` 不再有作用） |

不遷移的理由：語意不是一對一（左鍵從「送哪個鍵」變成「開文／退出」、滾輪從三組
變一組），寫一份遷移只會把舊值硬塞進意義不同的新格子。`readValuesWithDefault` 是
`{...DEFAULT_PREFS, ...localStorage}` 的淺層合併，殘留的舊 key 不會污染新 key，
代價只是「改過那幾項設定的人要重設一次」。守護：`tests/unit/pref_schema_mouse.test.js`。

`useMouseBrowsing` 預設從 `false` 改成 `true`：它現在也管中鍵與滾輪，維持預設關等於
把「滾輪翻頁」這個本來預設就會動的功能關掉。

## 區域決策表（`resolveMouseRegion`）

座標一律是**格子空間**（`clientToPos` 的輸出）。

`S` ＝ `clickableColStart(pageState, clickRange, listClickStart)`：列表＝使用者選的起點欄
（推文數 8／日期 11／作者 17／標題 30，預設作者）、選單 8，其餘 0；`clickRange` 為假
（總開關關／server 回報／換行版面）一律 0。**可點區與底色區共用它**。

**第一條早退是 `serverMouse`**（排在 `dismiss` 與 `inputPrompt` 之前）：滑鼠已交給
PTT server 時整張表都不作數，一律回 `NONE`。一條早退同時關掉四件事 —— `action` 恆
`ACT_NONE`、`cursor` 恆 `CUR_AUTO`、`highlightRow` 恆 `-1`（`setHighlight` 因此不宣告
滑鼠優先權 ⇒ hover 底色自動消失、鍵盤游標列照常，`cursor_highlight.js` 一行都不用改）、
左側退出提示帶不畫（`_applyMousePointer` 用 `cursor === CUR_BACK` 判）。

| pageState | 條件 | action | cursor | 底色範圍 |
|---|---|---|---|---|
| 2（文章列表） | `2 < row < rows-1` 且該列非空 且 `col < 7` | `exit` | `back`（PNG） | 不上色 |
| 2 | `2 < row < rows-1` 且該列非空 | `col >= S` → `enter(row)`，否則 `none` | 可點區 `pointer` | `[S, 行尾)` |
| 4（LIST 變體） | `1 < row < rows-2`，其餘同上兩列 | 同上 | 同上 | 同上 |
| 1（MENU／看板列表） | `0 < row < rows-1` 且 `col < 7` | `exit` | `back`（PNG） | 不上色 |
| 1 | `0 < row < rows-1` | `col >= S` → `enter(row)`，否則 `none` | 可點區 `pointer` | `[S, 行尾)` |
| 1（信件列表） | 欄位標題列以上、或該列是空的 | `none`（read.c 的 ↓ 夾在最後一封、第一封 ↑ 繞到最後一封 ⇒ 點了會打開最後一封） | `auto` | 不上色 |
| 1（精華區列表、分類看板根目錄） | `col >= 7` 且該列不是項目（空列、說明列、ANSI 圖） | `none`（游標會繞回頭 ⇒ 點了會打開不相干的項目） | `auto` | 不上色 |
| 3（READING） | 指標在推文列且 `col ∈ pusherRange` | `none`（點擊由推文高亮分支接手） | `pointer` | 不上色 |
| 3（READING） | `col < 7` | `exitArticle` | `back`（PNG） | 不上色 |
| 3 | 其餘 | `none` | `auto` | 不上色 |
| 0 / 5 / 6 | — | `none` | `auto` | 不上色 |
| 1（限看板列表）/ 2 / 4 | `row === 0` | `home` | `home`（PNG） | 不上色 |
| 同上 | `row === rows-1` | `end` | `end`（PNG） | 不上色 |
| 同上 | 其餘非內文列（pageState 2 的 row 1-2） | `pageUp` | `pageUp`（PNG） | 不上色 |
| 同上 | 內文列且 `col >= cols-16` | `row > split ? pageDown : pageUp` | 同名 PNG | 不上色 |
| 3 | `col >= 7` 且 `row === rows-1` | `end` | `end`（PNG） | 不上色 |
| 3 | `col >= 7` 其餘 | `row <= split ? pageUp : pageDown` | 同名 PNG | 不上色 |

最後五列是 **`mouseEdgePaging` 開著時**才成立（見下方「邊緣翻頁區」）；關掉時整張表
逐格等同 2026-09 之前，回歸鎖在 `tests/unit/mouse_regions.test.js`。
| **任何 pageState** | `dismiss`（框開著：pressanykey／vmsg 橫幅／vgetstring 輸入欄） | `none`（送鍵不走這條，見下） | `pointer` | 不上色 |
| **任何 pageState** | `inputPrompt`（PTT 開著輸入框、推文型別選單、評分選單或水球名單） | `none` | `auto` | 不上色 |

**`inputPrompt` ＝ `term_buf.isPromptPending()`**：`isCursorOnInputField()`，或底列是推文型別選單
（`push_screen.classifyPushScreen` 的 `typeMenu`；`bbs.c` 的 `vkey`，數字以外的鍵一律當「推」
前進到內容列，所以點列送的方向鍵＋⏎ 會變成選了推）或評分選單（同函式的 `ratingMenu`；按 `%` 的
`bbs.c#vote_post_prompt`，⏎／空白＝推，方向鍵只收掉選單 ⇒ 點列送的 ↑×N＋⏎ 第一個 ↑ 被吃掉，剩下的從列表
真正的游標走、開錯文章），或 chat.c 的聊天畫面（`isChatWindowNow()`，下一段），或舊版一對一水球名單
（`waterball_reply.isOfoReplyScreen`，row 0「丟<id>:」＋row 1「↑反擊對象↓」；`wmsg.c#ofo_my_write` 的 `vkey`：
↑↓ 換人、← 離開，其他鍵一律開始寫訊息給目前那位），或底列指令列 `footerSelect`（`screen_captions.footerSelectCaption`：Ctrl-Z
「快速切換」、新留言系統的 Q「文章資訊」；`psb.c#cmd_footer_select` 只等一個鍵，沒綁的鍵＝取消並丟掉），或站外信的「確定要寄出嗎? (Y/N) [Y]」
`anyKeyAgrees`（`screen_dismiss.isAnyKeyAgreesScreen`；N 以外任何鍵都寄出，見 `docs/pttbbs-screen-protocol.md`「任何鍵＝同意」）。
**`isChatWindowNow()`**（`waterball_reply.isChatWindowScreen`）：水球訊息視窗（^R、「和對方聊天」）與聊天室的輸入欄是
`VGET_TRANSPARENT`，沒有反白 ⇒ 下面那條顏色判準認不出來，`pageState` 又從前一個畫面黏著。點列送的 ↑ 是叫回輸入歷史
（一對一選人時是換人）、⏎ 是送出 ⇒ 會把以前打過的字送給對方。認 row 0 標題＋row 1（分頁列／分隔線）＋輸入列上方的
分隔線；底列不當要素（別人來訊會用 `outmsg` 蓋掉 footer）。成立時整幀不可點，中鍵 ← 不送，底列的
`(PgUp/PgDn)` 等也不畫成按鈕；滾輪照送 PgUp／PgDn（`chat.c#chat_ui_vgetcb_peek` 只捲歷史訊息）。守護：`ptt_src_screens.test.js`、`waterball_reply.test.js`，
突變在 `parse_failure_degrade.test.js`。
**`isCursorOnInputField()`**（游標所在格是**白底黑字**，且該列不是從 col 0 就反白的狀態列）：PTT 的輸入框
一律由 `mbbsd/vtuikit.c#vgetstring` 以 `VCLR_INPUT_FIELD`（`ESC[0;7m`）畫成反白欄，
並把游標 `move` 進欄內（見 `docs/pttbbs-screen-protocol.md` §5）。這種畫面只重畫最上面
一兩列，下方的列表／選單整片殘留 ⇒ `pageState` 黏著、看起來還可以點，但那一點送出的
Enter 會被輸入框吃掉（等於替使用者送出搜尋／進錯看板），左側退出帶的左方向鍵同理。
底色端由 `cursor_highlight.resolveHighlightRow` 用**同一個事實**關掉，兩邊一起動才守得住
「可點區＝底色區」。守護：`tests/unit/mouse_regions.test.js`、`cursor_highlight.test.js`、
`cursor_highlight_arbitration.test.js`、`term_buf_input_field.test.js`。
例外：**編輯器**（底列是「編輯文章」／「編輯 Markdown」狀態列）裡游標在倒數兩列以上 ⇒ 不是輸入欄。內文本身可以是白底黑字
（Ctrl-V 彩色預覽、水平捲動時的區塊選取），誤認就會點空白處送 `^C`，在編輯器是「插入色碼」、改到草稿；
編輯器的 prompt 只在 `b_lines`／`b_lines - 1`（彩色模式的色碼 prompt）。守護：`ptt_src_screens.test.js`。

**左 7 欄（`EXIT_COL_END`）的退出帶三種畫面共用**，且**不看點擊範圍設定**
（使用者 2026-08 定案）：它是一個固定手勢，不是「哪一欄算內容」的欄位判定。
**手機版面沒有退出帶**（`touch`）：沒有指標也看不到提示帶，點列表的編號或文章行首就離開是意外；離開走按鍵列的「←」與系統返回。

`exit`（列表／選單）與 `exitArticle`（文章）**刻意是兩個常數**，雖然兩者都送
`\x1b[D`：列表好讀底下必須走 `ListSession.onMouseExitClick` → `_beginLeave`
（先 `getkeep` 同步真游標再送鍵，v5 封閉互動），文章則是 `App.onMouse_click` 直送。
分成兩個常數才逐處檢查得出來誰漏改。

退出帶的判斷**排在列範圍檢查之後**，所以 header／footer 那幾列
（現在有功能鍵按鈕）不會同時是退出區 —— 「提示帶亮＝點得下去」的合約靠這個成立。

**列表不滿一頁時下面的空列**（同標題列表、搜尋結果、我的最愛、信件列表）：不可點、不上底色，但左 7 欄照樣退出。
原生要 `term_buf.isEmptyRowExitScreen` 確認這一幀真的是文章／看板／信件列表（標題列＋欄位表頭＋底列 caption、
游標在表頭以下）：`pageState` 2 會黏在列表叫出的別種畫面上，只看它會在那裡誤送 `←`。
列表好讀看螢幕列號是否落在 body 區（`term_view.onListMouseMove`）。

**依據**（不臆測，出處在 `3rd_script/pttbbs`）：

- 列表欄位＝`mbbsd/bbs.c#readdoent` 的 printf 序列：序號 `%7d` 佔 0-6（置底文的
  `★` 版型也剛好 7 格）、空格 7、type 8、推文數 9-10、日期 `%-6.5s` 11-16、
  作者 `%-13.12s` 17-29、mark 30-31、標題 33-。常數在 `comment_parse.js`
  （`LIST_TITLE_COL_START = 30`），判斷用 `listColRegion(col)`。
- **看板列表刻意不套欄位限制**：`mbbsd/board.c#show_brdlist` 每列至少四種版型
  （`NBRD_LINE` 分隔線、`NBRD_FOLDER` 目錄、`IN_CLASSROOT()` 的 10 空格前綴、
  一般看板列），沒有共用的標題欄起點可校準。維持整列 `col > 7`。
- **`realignListColumns` 絕不可套在滑鼠 col 上**：那是文字空間的 DBCS 折疊補償
  （`rowToText` 把兩格併一個字元），格子空間沒有位移。

## 點擊範圍（2026-10 取代「防誤觸模式」開關，issue #56）

**合約：可點區＝底色區**（使用者 2026-08 定案）；**指標＝點下去會發生的事**。
生效與否 ＝ `resolveMouseGates().clickRange`（`useMouseBrowsing && !serverReport && !reflow`），
不生效＝整列。值由使用者選：

| 畫面 | pref | 選項 → 欄（格子空間） | 預設 | 純函式 |
|---|---|---|---|---|
| 文章列表（含列表好讀、看板列表平滑捲動） | `mouseListClickStart` | push 8／date 11／author 17／title 30（readdoent 欄位，見上「依據」） | author | `clickableColStart`／`listClickColStart`（未知值退回預設） |
| 選單（pageState 1） | 無 | 固定 `MENU_COL_START` 8 | — | `clickableColStart` |
| 推文列起點 | `mousePushClickStart` | author＝該列的 `idCol`（新格式推文，經 `data-pusher-id-col`；一則多行時第二行以後（`data-pusher-cont`）用標頭列的），沒有＝`COMMENT_USERID_COL` 3／content＝`contentCol` | content | `pusherClickRange` |
| 推文列終點 | `mousePushClickEnd` | content＝`contentEnd`／date＝`dateEnd`／time＝∞ | content | `pusherClickRange` |

預設推文「內容起 → 內容止」：左 0-6 欄留給退出帶、右側（IP／日期／時間）留給邊緣翻頁的上下頁。

- **推文列的欄位不是全畫面共用**：`contentCol`／`contentEnd`／`dateEnd` 由
  `comment_parse.annotateComment` 逐列算（`commentTailCols`：去尾空白、排除 IP 欄、
  全形字 2 格），經 `Row` 輸出成 `data-pusher-col`／`-end`／`-date-end`。
  **合併推文塊照位置比照**：懸掛縮排讓每則（一行一個 bbsline）的欄位與原生逐列相同 ⇒
  `-end` 是逐行清單 `"a,b,c"`（`comment_merge.buildMergedCommentChars` 的 `lineEnds`，
  只算有內容的則，與 bbsline 一一對應），`-date-end` 全塊共用（末則的日期欄）。
  **行號用指標 y 找**（`getBoundingClientRect`），不用事件目標：非末行內容後面沒有補空白
  字元，點在內容右側空白處時目標是外層容器。y 不在任何一行上（行間預覽插槽）⇒ null。
  每行的範圍是**行盒**（rect 上下補半個 leading），塊內行距不會變成翻頁帶。
  推文卡片（換行版面，範圍不生效）不帶後兩者。
- **新留言系統的留言同一套**（`comment_parse.modernHeaderCols`）：標頭列的內容是「帳號: 」之後到時間之前；第二行以後從
  內容欄到那一列的字尾，日期欄沿用標頭列的；中間的空行只留一格。內容從退出帶裡面開始的（帳號短、原PO 不印帳號的主題），
  起點讓到帶子右緣（`EXIT_COL_END`），整段都在帶子裡的短留言除外。已刪除的、內容不在標頭列上的舊版面算不出範圍 ⇒ 整列可點。
- **推文之間的行距空隙歸最近那一列**（`App._pusherAt`）：`.commentSpacing` 的 margin-top 不屬於任何推文
  元素，指標在那裡時目標是 `#mainContainer` 本身 ⇒ 用 `elementFromPoint` 往下找 margin 的主人、
  比上下距離，近的是推文就算推文、是內文就照內文（null）。不在 margin 裡（容器 padding）⇒ null。
- **點擊與指標共用 `App.pusherHitOf(target, clientX, clientY)`**（`pusherClickRangeOf` 只取 range）：`mouse_click` 的推文高亮分支用它判
  落點；`onMouse_move` 把它傳進 `buf.onMouse_move` → `resolveMouseRegion({ pusherRange })`，
  pageState 3 落在區間內＝pointer、無退出帶／翻頁提示（排在退出帶與上下頁之前，與點擊優先權同序）。
  起點選 author 時區間會蓋到退出帶的 col 3-6：使用者明確選的，推文高亮贏、退出帶提示不亮。
  `serverReport` 時回 null（整條推文分支跳過）。文章頁**不上 hover 底色**，所以那裡只有可點區。
- 舊 key 不遷移（同「舊 → 新 key 對照」政策）：關過防誤觸的人回到預設範圍。
- **底色不分 `lastMover`**：鍵盤游標與滑鼠 hover 共用同一個寬度。兩種光棒不一樣長
  只會讓人以為畫面壞了。
- 底色與可點區不可分開設計：不一致時使用者無從得知邊界在哪；那條底色本身就是「這裡點得下去」的提示。
- **部分寬度底色的 DOM**：`highlightClass` 掛在 block 級的 `bbsline` span 上就是滿版，
  所以 `S > 0` 時改掛在一個「從第 S 欄包到行尾」的 span 上（`LinkSegmentBuilder`
  的 `_flushHighlightWrap`，比照 `.commentByAuthor` 的欄位範圍包裝）。三種範圍都是
  「到行尾」⇒ **只有開邊界、沒有關邊界**。那個 span 另帶一個無樣式的識別 class
  `.cursorHighlight`：`b1..b15` 同時也是 ANSI 背景色 class，光看顏色分不出光棒與
  「這格本來就有底色」（狀態列就有 b6，`easy-reading-list.offline.spec.js` 踩過）。
- **切點可能落在 DBCS 的 trail cell 上，`LinkSegmentBuilder` 自己往後推一格**。
  真的列表／選單／推文列邊界欄確實都在 ASCII 欄（列表 col 30 是 mark 欄、選單 col 8、
  推文 `contentCol` 緊接 `": "`），但 `S` 是**與內容無關的固定欄號**：列表上叫出的
  prompt（`s` 搜尋看板）畫面 pageState 黏在 2，col 30 剛好是「請輸入看板名稱(按空白鍵
  自動搜**尋**)」那個字的 trail ⇒ 切下去 `ColorSegmentBuilder` 待配對的 lead byte 被丟掉、
  trail byte 被當 ASCII 畫成 `M`，該字從 2 格縮成 1 格、整段左移、游標錯位。
  規則：切點若落在 trail 上就 `+1`（整個字留在底色外）。
  守護 `tests/unit/highlight_col_dbcs.test.js`。
- `blacklistNotice` 列（原生列表的「(本文已被黑名單)」通知）**維持整列上色**：那是
  我們自己合成的文字、本來就開不了，套欄位範圍沒有意義。

### 刻意不做的舊動作

`[`／`]`／`=` 同標題前後篇、重新整理、同標題末篇（舊 `mouseCursor` 8/9/10/12/13/14），
以及 pageState 3 的 row 0/1/2 那幾列的左右兩欄特例（右緣翻頁／頂列 Home／底列 End 見下方「邊緣翻頁區」）。
理由：沒有提示的動作區誤觸率高。左緣 `exit` 能留著，是因為有提示帶（`#exitHintBand`）＋ back 指標，
而且只佔固定的左 7 欄。`mouseAction` 刻意不沿用舊 `mouseCursor`（0..14 同時兼任外觀與動作）的名字：
漏改的地方會變 `undefined` 而不是靜默走進錯的 case。`none` 一定什麼都不做（文章裡隨手點一下不可以跳出去）。

## 邊緣翻頁區（`mouseEdgePaging`，預設開）

term.ptt.cc 原版把畫面切成六個區域；本 client 除了中間的 `enter` 與左緣 `exit`，另有**頂列 Home／底列 End／右緣上下半
翻頁**，文章內沒有右緣帶、改成**整片上半／下半**翻頁＋底列 End。

當初移除的理由是「誤觸率高又完全沒有提示」，兩半都處理掉才加回來：

| 當初的問題 | 現在 |
|---|---|
| 沒有提示 | 自訂指標（四顆 PNG）＋ Home／End 的 hover 提示帶 `#edgeHintBand`（矩形＝可點範圍，逐格對齊）；PgUp／PgDn 只有指標，見下「PgUp／PgDn 不畫提示帶」 |
| 關不掉 | 一顆 pref，關掉時**逐格**等同找回之前 |
| 15 種動作滿畫面 | 只有四種，且中間那一大片（開文區）一格都沒被吃掉 |

### 邊界

`S = cols - 16`（80 欄畫面＝第 64 欄起，沿用 fork 以來的數字）、
`split = floor(rows / 2)`（24 列＝12，`row > 12` 才是下半 —— 與改版前硬寫的
`trow > 12` 逐格相同）。常數與純函式都在 `mouse_regions.js`
（`pageBandColStart` / `pageSplitRow`）。

### 三條紅線

1. **送鍵一律走 `App.sendNavKeyAsUser`**（合成 keydown 走既有分派鏈），**絕不直送
   byte**。同一顆 PageUp 在三條 render 分支的語意不同，而那三套早就寫在鍵盤路徑上：

   | 分支 | 誰處理 | 行為 |
   |---|---|---|
   | 原生 24 列 | `term_keyboard` 的 KeyMap | `\x1b[5~` / `[6~` / `[1~` / `[4~` |
   | 文章好讀 | `easy_reading.js` 的 PageUp/PageDown/Home/End case | `_scrollBy(±_turnPageLines)` / `_scrollTop()` / `_scrollBottom()`（＝捲動語意） |
   | 列表好讀 | `list_session._classifyKey` 的 nav op | `_moveSelection('pgup'/'pgdn'/'home'/'end')`（封閉互動） |

   裸送 byte 在列表好讀底下＝交易中途插隊（v5 禁止）。守護
   `tests/unit/mouse_edge_send.test.js`。

2. **主功能表不給**（pageState 1 只在看板列表成立）：選單只有一頁，沒有東西可翻；右緣翻頁區還會吃掉選單項
   右半邊的可點範圍。鍵的語意也不可靠：現行 `menu.c#menu_nav_cmds` 的 `KEY_HOME`／`KEY_PGUP` 是第一項、
   `KEY_END`／`KEY_PGDN` 是最後一項，舊版伺服器卻是下一項／上一項。看板列表（`board.c#board_cmd_home`／
   `board_cmd_end`）、文章列表（`read.c`）、文章內（`pmore.c#pmore_cmd_home`／`pmore_cmd_end`）
   則是真的跳第一／最後。判準是標題列的 `【看板列表】`（走 `screen_titles.js#rowHasTitle`，兼容去括號形狀）
   （`term_buf.isBoardListScreen`，與 `board_list_parse.classifyBoardListScreen`
   的第一條判斷同一個指紋）。
   選單（主功能表與 domenu 子選單）另有一條：**只有選單項列可點／上底色**，上半的 ANSI 圖／心情點播／
   分隔線整列 NONE（含左側退出帶）。判定 `menu_items.isMenuScreen`＋`parseMenuItemRow`（列文字形狀，不寫死列號：
   header_lines 是 12 或 13），`term_buf._resolveMouseRegionAt` 傳 `menuScreen`／`menuItemRow`。
   精華區列表與分類看板根目錄（`gem.c`／`board.c` 都是 psb `wrap`）：不是項目的列中段不可點，左側退出帶照舊。
   精華區有標記項目時底列 caption 換成「標記項目」（舊版「【已標記(複製) N 項】」），滑鼠用較寬的 `isEssenceMouseFooter`；手機卡片仍用 `isEssenceListFooter`（標記中刻意照舊格線）。
   其餘 `pageState` 黏在 1 的 psb 畫面（從選單或信件列表進去、`setPageState` 認不出）不逐一認，用 psb 共通的兩件事擋：
   **空列不是項目**；**游標以上、第 0 欄有字或有底色的列不是項目**（每項的第 0 欄都留給游標記號，`_isRowAboveItems`）。
   現行 pttbbs 會落在這裡的（讀碼 @ 0c331dc）：偏好設定（`user.c#Customize`，⏎ 直接切換設定）、信箱資源回收筒
   （`psb.c#psb_mail_trash`），以及站務用的系統檔案（`psb_admin_edit`）、站規檢舉（`psb_site_reports`）、搜尋驗證資料庫（`verify.c`）。
   從文章列表／看板列表開的（看板設定、編輯歷史、資源回收筒、評分明細、留言管理、檢舉、文章類別範本）黏在 2，
   那一格本來就擋掉空列與第 1～2 列；網友名單走 `vs_header`，判成 2。
   文章裡按 `E` 的「我的留言」（新留言系統）從 3 進來、項目從第 2 列開始 ⇒ `setPageState` 認出來定成 1
   （`screen_captions.isCommentListScreen`），點留言＝⏎ 開始改。守護 `tests/unit/comment_list_mouse.test.js`、測試站 `my_comments.spec.js`。
   判定 `term_buf._isNonItemRow`：有字的列形狀認不出 ⇒ 照原生可點。守護 `tests/unit/psb_non_item_row_mouse.test.js`、 `tests/unit/non_item_row_mouse.test.js`、`essence_marked_items_mouse.test.js`。

3. **左側退出帶優先於底列 End**（與改版前的 row 23 特例相反，刻意的）：
   `#exitHintBand` 是整片高度的一條帶子，讓 End 吃掉它最底下那一格的話，帶子會在
   那裡亮著卻送出別的鍵。所以文章的 End 帶從第 7 欄才開始。

### 底列是水球時（`waterball_row.js`）

PTT 秀出水球後會等一個鍵並丟掉，關掉後 ★ 還留在底列、游標也還停在那裡，看畫面分不出還在不在等
（依據見 `docs/pttbbs-screen-protocol.md` §9）。更糟的是底下可能正開著輸入提示（`/` 搜尋標題、`s` 選看板）：列表與 `>` 都還在畫面上，
提示卻被蓋掉或游標被帶走，看起來就是一般列表。點列送的是一串 ↑↓＋⏎：少一個就開到別篇，打進輸入欄就是送出 ⇒

- **游標還停在底列（系統廣播也是）就先把它叫回來**（`needsCursorSync` → `row_enter_sync.js`）：只送兩個 F12，等畫面靜下來，看到游標真的停在
  列首的 `>`／`●` 上（`cursorOnMark`）才送 ↑↓⏎。看到輸入提示、那一列的字變了、或 1.5 秒內游標沒回來 ⇒ 停手、提示，不送。
  要兩個：還在等水球時第一個被吃掉，外層沒收到鍵、游標不動，第二個才會讓列表（或輸入欄）把游標放回自己的位置。
  記號找不到或不只一個 ⇒ 連 F12 都不送。
- **★ 還留著、但游標已經在項目上**：照平常送，前面墊一個 F12（還在等就被吃掉，沒在等就沒有作用）。只有底列認得出是水球
  （★＋寄件人＋兩段底色，`isWaterballRow`）才墊。
- **主功能表的 `s<板名>⏎`**（`aid_navigation._enqueueBoardJump`）與登出的 `G⏎` 前面墊兩個 F12，第二個關掉可能被蓋住的「快速切換」（不關的話 s 被它吃掉、
  板名逐字變成選單快捷鍵）。不必等游標：第 0 列還是【主功能表】時底下可能開著的輸入提示只有離站確認（`xyz.c#Goodbye`，
  只收一個字、要 y 才離開），`s…⏎` 會被當成不離開；`s` 選看板會改寫第 0 列，不會走到這裡。
- **退回主功能表的第一個 `←`**（跳看板、點 AID、一鍵登出）前面墊一個 F12，否則那個 ← 只關掉水球、畫面沒變就報「退不回主功能表」。
  底下若是輸入欄，← 只移動游標，不會送出。
- **說明選單例外**：沒綁的鍵在那裡是「離開」⇒ 只送 Home（關掉水球或把游標放回第一項），再點一次才執行。
- **區域判定放行底列**（`term_buf._footerOk`）：精華區、分類根、信件列表改靠標題列、欄位標題列與項目形狀認；子選單改認【標題】＋選單項（`isMenuUnderWaterball`）。
  只給滑鼠區域用，手機卡片與 `pageState` 照舊要看得到底列。
- 單一個鍵的動作（左側退出帶、邊緣翻頁、功能鍵按鈕）不墊：被吃掉只是這一下用來關水球，不會送錯。

守護 `tests/unit/waterball_row_mouse.test.js`、`waterball_escape.test.js`，突變在 `parse_failure_degrade.test.js`。

### PgUp／PgDn 不畫提示帶

使用者回報：PgUp／PgDn 區面積太大（列表右緣 16 欄的上下半、文章內整片上下半），
半透明帶子一亮就蓋住大片內文、影響閱讀 ⇒ 這兩區**只靠自訂指標**（pageup/pagedown.png）
提示，Home／End 的細帶照畫。

「畫不畫」與「是不是邊緣區」刻意分開：`resolveMouseRegion` 的 `hintBand` 照舊回傳
（它是 `term_view.listEdgeRegion` 的判別式，也是幾何合約；清成 null 會讓列表好讀的
翻頁區整個消失），只在交給 `setEdgeHintBand` 的兩個消費端（`term_buf.onMouse_move`、
`term_view.onListMouseMove`）過一次 `mouse_regions.visibleHintBand`。守護
`tests/unit/mouse_regions.test.js`「PgUp／PgDn 不畫提示帶」與
`mouse.offline.spec.js`「右緣 PgUp／PgDn 區：動作照舊，但不畫提示帶」。

### 列表好讀底下吃的是**螢幕列號**

`App.clientToPos` 在 body 區回的是**整段序列的 index**（可以到幾千），拿它算上下半
分界會永遠是上半。所以 `App.onMouse_move` / `mouse_click` 另外用
`mouse_geometry.rowFromClientY` 算螢幕列號，交給 `term_view.listEdgeRegion`
（hover 與 click **共用這一支**，不要再像左側退出帶那樣兩邊各寫一份）。
那個視窗的版面與原生 24 列逐列對齊（header 3 列／body／footer），所以它直接借用
pageState 2 的那張表。

### 元素層贏，提示帶就得讓位

`<a>`（連結／AID 連結／功能鍵按鈕）與我們自己的浮動按鈕（開燈／圖文並排／AI 校正／
debug 錄製，`render/merge_buttons.js` 的純 `button`）在點擊優先權表上都贏過滑鼠瀏覽
⇒ hover 到它們身上時 `#edgeHintBand` 一律收掉（`App.onMouse_move` 的 `overAnchor`），
否則帶子說「這裡是翻頁」、點下去卻送出那顆鍵。

**浮動按鈕那條是回歸修復**：它們沒有 class（`checkClass` 認不出來）、不是 `<a>`、也
不是預覽 ⇒ 找回翻頁區之前文章區沒有動作所以沒事，之後每按一次就會順便送一個翻頁鍵
給 PTT（實錄：`lights_on.offline.spec.js` 量到送出的 bytes 從 `\` 變成 `\` ＋ End）。
守門是 `isOwnControlTarget`（**用標籤名＋`[data-own-control]`，不逐一列舉 id**；後者涵蓋
「⋯」浮動工具展開面板裡按鈕之間的間隙），回歸鎖在
`tests/unit/mouse_edge_send.test.js`。

### 寫測試時會踩的兩個坑

1. **連續點擊之間要等超過 350ms**：`App.mouse_down` 在 `dblclickTimer` 還活著時會立
   `SkipMouseClick`（雙擊選詞不可以順便翻兩頁）⇒ 間隔太短時第二下之後**全部被吞掉**，
   看起來像功能壞了。實錄：第一版 e2e 的四個區域只有第一個送得出鍵。
2. **列表好讀的 Home/End 不是本地瞬移**：`ListSession._moveSelection` 的 `home`／`end`
   一律走 server 交易（`_requestHome`／`_requestEnd`，2026-09-05 定案），離線重放沒有
   對應素材 ⇒ 落點不會動。那裡要斷言的是「這一下變成 session 的 `jump-home` 交易」
   （走 CommandQueue），不是游標位置。`pgup`／`pgdn` 才是本地的。
   順帶：位置一律用 `getListView().cursorPos`，**不要用 `_selectedNum`** —— 選到置底文
   時它是 `null`，拿它比較會退化成 `null` vs `null` 的假斷言。

### 明確不做

- **底色的關邊界**：右緣帶上一律不上底色（與左側退出帶同處理）就足以避免誤點 ——
  指標就在帶子上。要讓中間那條底色在第 64 欄**收掉**得動
  `render/link_segment.js` 的開關 span 舞步 ＋ `row.js` ＋ `screen.js` ＋整份 golden，
  屬核心渲染鏈；而且「總開關關掉時底色蓋到左側退出帶」這個同型的不精確現況已經接受。
- **`[`／`]`／`=`／重新整理／同標題末篇**：使用者這次沒有要（它們佔極左 2 欄／極右
  4 欄，會把新的頂／底列帶切碎）。
- **功能鍵按鈕列不特別讓開**：底列同時是 End 區與按鈕列，按鈕自己贏（元素層 listener
  先跑），按鈕之間的空白（含括號）落在 End 區 —— 這是刻意的，
  `function_keys.offline.spec.js` 的括號那條因此關掉本 pref 才量得到它要量的東西。

## Gating 表（`resolveMouseGates`）

| 入口 | 條件 |
|---|---|
| 底色 | `useMouseBrowsing && mouseBrowsingHighlight`（在 `resolveHighlightRow` 的 `mouseEnabled`，**不要再加第二層**）；滑鼠與鍵盤誰贏另見「底色仲裁」 |
| 指標圖示 | `useMouseBrowsing && mouseLeftClick` |
| 左鍵動作 | `useMouseBrowsing && mouseLeftClick` |
| 左側提示帶 | `useMouseBrowsing && mouseLeftClick && region.cursor === CUR_BACK`（＝ pageState 1/2/3/4 的左 7 欄；**用 cursor 判、不逐一列舉 action**，日後新增退出動作不會漏列舉） |
| 功能鍵按鈕 | `useMouseBrowsing && mouseFunctionKeys`（`term_view._renderScreenLines` 與 `_mirrorStatusRowToFooter` 兩處各 gate 一次） |
| 邊緣翻頁區（含指標與提示帶） | `useMouseBrowsing && mouseEdgePaging`（`edgePaging`）—— **刻意不跟 `mouseLeftClick`**：關掉「點標題開文」不該換來一個點得下去卻沒有提示的翻頁區 |
| 點空白處關框 | `useMouseBrowsing && mouseLeftClick`（`resolveMouseGates().leftClick`，**沿用左鍵那顆 pref，沒有新 key**）＋ `buf.listRenderMode === 'native'` |
| 點擊範圍（可點區＝底色區的起始欄、推文可點區起訖） | `useMouseBrowsing`（`clickRange`）—— **跟著總開關走**，總開關關掉時沒有東西要分區；設定頁那三個下拉因此與其他子項一樣 `disabled` |
| 中鍵 | `useMouseBrowsing && mouseMiddleClick !== 0` |
| 滾輪 | `useMouseBrowsing && mouseWheel !== 0` |
| 滾輪平滑捲動 | `useMouseBrowsing && mouseWheel !== 0 && mouseWheelSmoothScroll`（`resolveMouseGates` 的 `wheelSmoothScroll`；只有列表好讀分支會問這一格，經 `listViewportScrollable`）。**手機版面不看這一格**：捲的是手指，視口一律可捲（設定跨裝置同步，電腦版關掉滾輪不能害手機捲不動） |
| 瀏覽器返回（含觸控板左滑手勢） | `useMouseBrowsing && mouseBackNav !== 0`（`backNav`）—— **刻意不經過 `mouseWheel`**，見下節 |
| 回報給 PTT server | `useMouseBrowsing && mouseServerReport && buf.mouseReport.isActive()`（`serverReport`）—— 為真時**強制關掉** `leftClick`／`cursorIcon`／`clickRange`／`wheel`／`wheelSmoothScroll`，見下方「PTT server 端的滑鼠回報」 |
| 手機換行版面（`reflow`，`term_view.reflow`） | 為真時 `clickRange`／`edgePaging` 關掉，`resolveMouseRegion` 對 pageState 3 早退 NONE（格子座標不對應折行後的字，見 `docs/mobile.md`「Phase 3」） |
| 連結／圖片／`copyOnSelect`／右鍵選單 | **不受任何滑鼠 pref 影響** |
| `[data-pusher]` 推文者高亮 | 不受滑鼠 pref 影響，**但 `serverReport` 為真時整條分支跳過**（理由見下節） |

改版前 `middleMouse_down` 與 `mouse_scroll` 完全不看 `useMouseBrowsing`，「關掉滑鼠
瀏覽」只關得掉一半。守護：`tests/unit/mouse_gating.test.js`、
`tests/e2e/offline/mouse.offline.spec.js`。

滾輪關閉時 `mouse_scroll` **直接 return，不 preventDefault**（語意＝我們完全不碰）。

原生畫面的滾輪翻頁（PgUp／PgDn）與中鍵「左方向鍵」在 `inputPrompt`（`isPromptPending()`）時**不送**：
推文型別選單的 `vkey` 收到它們一樣當成「推」（同點列），評分選單會被收掉，水球名單的 PgUp／PgDn 會開始回覆，輸入欄則白送。事件照樣吞掉（翻頁沒有意義）。
例外：聊天畫面（`isChatWindowNow()`）的滾輪照送，那裡只捲歷史訊息。
守護：`tests/unit/ptt_src_screens.test.js`（upstream 推文畫面、聊天訊息視窗）。

### 重畫之後的重算（`term_buf.refreshMouseAction`）

`notify()` 的每個 `changed` 幀都 `clearHighlight()`，把 `mouseAction` 清成 `none`。重算原本
**只由真實 `mousemove` 觸發**（`resetMousePos()` 只有三個 pref handler 會叫，不在 notify 路徑上）
⇒ server 重畫後、指標停在原地不動時，下一次點擊在 `App.onMouse_click` 讀到 `none`，
落進 `default: //do nothing`。最容易撞到的情境就是**點空白處關掉「請按任意鍵繼續」之後**
（那條路徑刻意繞開 `buf.mouseAction`，關框本身沒事，但關完的下一次點擊會沒反應）。

修法：`notify()` **尾端**呼叫 `buf.refreshMouseAction()`，用快取的 `tempMouseCol/tempMouseRow`
重跑 `resolveMouseRegion`。掛在尾端的理由與 `refreshCursorVisibility()` 相同——`changed` 與
`posChanged` 兩個分支各有早退，那裡是唯一的共同匯流點，而且排在 `setPageState()` 之後
（讀得到本幀的新 `pageState`），也涵蓋只有游標 park escape 的幀（`inputPrompt`／`dismiss`
兩個輸入都看游標）。

**不變量：它只套用「點下去做什麼」那一半（`mouseAction` / `mouseActionRow` / 指標圖示 /
左側提示帶），絕對不碰 `nowHighlight`。** `nowHighlight` 的 setter 在 `row >= 0` 時會以
`'mouse'` 為來源呼叫 `applyCursorHighlight` ＝宣告滑鼠取得底色優先權；每個重畫幀都宣告
一次的話 `_highlightMover` 會永遠是 `'mouse'`，鍵盤再也搶不回光棒（＝「底色仲裁」那節
修掉的 bug）。底色維持原本行為：重畫幀由 `clearHighlight()` 讓出，交回鍵盤游標列。
列表好讀（`listRenderMode` buffer/frozen）與 `onMouse_move` 一樣早退，座標系不同。

守護：`tests/unit/term_buf_mouse_refresh.test.js`、`tests/unit/cursor_highlight_arbitration.test.js`。

**列表好讀的滾輪＝完全不碰**（2026-08-30 起，與文章好讀同一條路）：`mouse_scroll`
在 `gates.wheelSmoothScroll` 時 **early return，不 preventDefault、不 stopPropagation**，
body 視口（`.listBodyView`，`overflow-y:auto`，內容＝整段序列）由瀏覽器自己捲。
自己刻的那一層（`wheel_scroll.js` 的 deltaMode 換算 ＋ `smooth_scroll.js` 的 rAF
緩動器 ＋ `_stepScroll` 的次列位移）**整組刪掉**。

**放行之前先問一句「到邊了沒」**（`ListSession.onWheelAtEdge`）：demand 是 scroll 事件
驅動的，而捲不動就沒有 scroll 事件 ⇒ buffer 只有一頁時往上滾會看起來卡住。到邊的滾輪
本身就是「請給我更多」，這條把它接回既有的 demand（零 byte 判斷）。

**「吞掉捲動」不能靠 `preventDefault`**：wheel listener 掛在 `window` 且沒指定
`passive`（`pttchrome.jsx:197`），Chrome 73+ 一律視為 passive ⇒ `preventDefault()` 是
no-op（改版前沒被發現，是因為那時列表根本沒有可捲距離）。frozen（交易中）與 pref
關掉一律改用 CSS：視口切 `overflow:hidden`——hidden 的元素**仍是 scroll container**，
`scrollTop`／`scrollTo()` 照常有效，只是使用者輸入捲不動它。
另一半：`overflow:hidden` **不會取消已排定的 `scrollTo({smooth})`**，所以交易凍結時
還要主動停掉動畫（`ListSession._cancelScroll`：把 scrollTop 原值同步寫回去），否則
frozen 之後畫面會自己再捲幾像素。

**座標契約**：`App.clientToPos` 對 body 區的列號 ＝
`floor((y - bodyTop + scrollTop × scaleY) / rowH)`，`row = 3 + 該值`。scrollTop 是
**內容像素**、`y` 是**螢幕像素** ⇒ 乘 `scaleY`（視窗較矮時整個終端機被
`term_view.setTermFontSize` 縮放過）。footer 的列號 ＝ 這一幀 lines 的最後一個 index
（全序列渲染後它不再固定是 23）。`onListMouseMove`／`ListSession.onMouseClick` 都用
`3 + 序列位置` 反查，「可點範圍＝標示範圍」照舊成立。
守護：`tests/unit/list_scroll.test.js`（捲動數學）、`tests/unit/render_list_scroll.test.js`
（視口結構與 overflow 開關）、`tests/unit/list_session.test.js`（捲動語意／錨定還原／
動畫期間的錨）。
原生模式沒有可捲距離（`#BBSWindow` 是 `fixed; overflow:hidden`，`.main` 的高度就是
內容高），所以放行不會造成怪異捲動。

## 手勢與瀏覽器返回（2026-09，native-first）

觸控板兩指左滑、滑鼠側鍵、`Alt+←`／`⌘[`、工具列上一頁在本站的語意都應該是
「退出文章／回上一層」＝送 `←`，而不是離開 PTT。

**多個來源、一種攔法、一個出口**：全部走 `history_back_guard.js` 的 sentinel
（疊一層自己的 history entry，導航真的發生時把它吃掉並送 `←`）。

### 為什麼手勢不可以自己模擬（2026-09 移除 `SwipeXDetector` 的原因）

初版用 CSS `overscroll-behavior-x: none` 擋掉原生導航，再用 wheel 的 `deltaX`
自己辨識。Mac 實機體感不對，而且**不是調參數能解的**：

| 使用者要的 | 為什麼模擬做不到 |
|---|---|
| 原生的返回箭頭指示 | 那是**瀏覽器 chrome** 畫的，Chrome/Edge/Firefox/Safari 各自不同。`overscroll-behavior-x: none` 把整組原生 overscroll 導航（含指示）一起關掉，頁面畫不出來；自己畫一個只會變成第五種樣式 |
| **放開手指**才退出 | DOM 的 `WheelEvent` **不含** macOS `NSEvent` 的 `phase`／`momentumPhase` ⇒ 頁面分不出「手指還在」「放開了」「這是慣性尾巴」。退而求其次的「靜止 N ms 才送」＝延遲 300–800ms，體感更差 |
| 半途放手要取消 | 同上，沒有 phase 就沒有「放手」這個時間點 |
| 尊重系統的手勢設定 | 使用者若把「在頁面間滑動」設成三指，兩指滑動不該有返回語意——但 wheel 照樣有 `deltaX` ⇒ 模擬版會做出使用者在系統層已經關掉的行為 |

實測（macOS 26.4.1 + Chrome 151，真觸控板）：舊版的 100px 閾值落在整段手勢的
**5–13%**（第 7–12 個事件／全部 120–165 個）⇒「一滑就退出」。門檻拉高只會變成
「要滑很多才退」，仍然不是「放手才退」。

⇒ **原生手勢跑、sentinel 接**：頁面只要不擋，其餘交給瀏覽器。實測此組合是完全的
原生體感——箭頭有、跟手、半途可取消、**沒有截圖式全頁動畫**（頁面 rAF 全程照跑，
最差 frame 間隔 9–10ms）、結束無閃爍。（舊版文件說「走 history 會先播完整段返回
動畫」，那句**只適用跨文件導航**，same-document sentinel 沒有這回事。）

副作用：原生手勢一旦啟動，頁面**只收得到 1–3 個 wheel 事件**就被瀏覽器接管
（被 CSS 擋掉時是 40–200 個）。這也是 offline e2e 的合成 wheel 測不到本功能的原因。

### CSS：不可以擋掉 overscroll 導航（**拆軸**）

| 位置 | 現在 | 為什麼 |
|---|---|---|
| `html, body` | **沒有** `overscroll-behavior-x` | 有 `none` 就等於關掉整組原生導航含視覺指示 |
| `.main`（文章好讀捲動視口）、`.listBodyView`（列表好讀 body 視口） | `overscroll-behavior-y: contain` ＋ `overscroll-behavior-x: auto` | 只刪 `html, body` 那條**不夠**：這兩個畫面下游標幾乎一定落在捲動視口上，而兩軸簡寫 `contain`／`none` 會**連瀏覽器導航一起停用**（MDN 明載 `contain` "disables native browser navigation, including ... horizontal swipe navigation"）⇒ 手勢在最需要它的畫面完全沒反應。`-y` 保留原本目的（捲到底不 rubber-band／不外傳） |

守護：`tests/unit/native_gesture_css.test.js`（靜態掃描，含「不得出現兩軸簡寫」）
＋ `tests/e2e/offline/swipe_back.offline.spec.js` 的 computed style 斷言。
**這是最容易被下一個人順手改回去的一行。**

### 出口

`App.sendNavKeyAsUser(key)` → `navKeyAllowed()` 守門 → `view.sendKeyAsUser(key)`
→ **合成 keydown 走既有的 `onKeyDown` 分派鏈**。

**絕對不可以直送 `view._send('[D')`**：`←` 在三種 render 分支下語意不同（原生
直送／文章好讀要先收狀態機／列表好讀必須走 `ListSession` 的 `{class:'leave'}` 序列化
交易），那套分派已經存在於鍵盤路徑。裸送 byte 在列表好讀底下＝在交易中途插隊
（v5 封閉互動禁止）。

合成事件的三條硬規則（守護 `tests/unit/term_view_send_key_as_user.test.js`）：
1. **`cancelable: true` 絕不可省** —— 整條鏈靠 `defaultPrevented` 判斷「上游接手了」，
   省掉它 `preventDefault()` 變 no-op ⇒ 上游接手後 `TermKeyboard` 還會再送一次。
   （已實測：對從未 dispatch 的合成事件呼叫 `preventDefault()`，Chromium／Firefox／
   jsdom 的 `defaultPrevented` 都會變 true，這是 DOM 標準行為。**WebKit 未實測**。）
2. 合成事件的 `e.code` 是空字串、`isTrusted:false`、`target:null`。目前只有
   `term_keyboard` 的 `altRemapCharCode` 與 `isAltRemapEvent` 讀 `e.code`（都經過 `e.code || ''`）；**日後在鏈上
   新增讀 `e.code`／`e.target`／`e.isTrusted` 的邏輯就會靜默壞掉**。
3. 用 `this.onKeyDown(ev)` 直接呼叫，**不 dispatch**（`#t` 上已掛 keydown listener，
   dispatch 會讓同一個事件跑兩次分派）。

聊天畫面（`isChatWindowNow()`）的「往外退」送的是 `^C` 不是 ←：← 在那裡只移輸入欄的游標，返回手勢按了出不去。

送鍵守門 `nav_key_gate.navKeyAllowed(core)`：`modalShown` 關、未連線關、`pageState`
只允許 1/2/3/4（0/5/6 不送，與 `resolveMouseRegion` 的動作集合一致）、
`buf.isCursorOnInputField()` 為真時不送。
**例外：`pageState` 5 且 `buf.isPassScreenNow()` 為假 ⇒ 送**——`setPageState` 沒有 reset 分支，
pressanykey 之後落在判不出的畫面會黏在 5（症狀：左滑有原生動畫、沒送 `←`、閃離站提示，
進一篇文章才恢復）；本幀已不是 pass 畫面就是殘留。擋下的原因由 `navKeyBlockReason` 回傳，
guard 寫進 debug 錄製檔（`backGuard.blocked {reason,pageState,cur_x,cur_y,modals}`／`backGuard.sent`），
下次「有時失效」先看它的 reason 再追。**刻意不含 `serializedOpHint`**：那道在
`view.onKeyDown` 開頭就有且會自己 `flashListHint`，重複擋只會讓提示閃兩次。

`←` 之外**沒有前進方向**：右滑 →「開文章」在 native-first 下拿不到（sentinel 被吃掉
後我們立刻補回，forward entry 被截斷）。

### APK 的返回鍵（`window.pttHostBack`）

APK 的系統返回鍵由原生 `MainActivity` 接：`canGoBack()` ⇒ `goBack()`（走下面的 sentinel）；
否則呼叫網頁 `pttHostBack()`（只在 `__PTT_ANDROID__` 存在時掛），回 `true`＝吃下，其餘
（含舊版網頁沒有它）⇒ `moveTaskToBack`。理由＝坑 2：從外部連結開 App、自動登入＋跳文全程
沒碰畫面 ⇒ 沒有 sentinel ⇒ 修之前左滑直接退回 LINE。`pttHostBack` 與 popstate 共用
`handleBack()`（sheet／送 ←／逃生計數），**不補疊 sentinel**（原生返回不是 user activation）。
守護 `tests/unit/history_back_guard.test.js`「APK 原生返回鍵」。

### history sentinel 的七個坑（`history_back_guard.js`）

1. **順序**：必須排在 `installDeepLink()` 的 `consume()`（`replaceState` 清 hash）之後，
   否則帶著 `#Board/AID` 的網址留在 stack 裡，按 back 回到它 → `hashchange` → 又跳一次文。
   安裝點在 `main.jsx` 的 `bootstrap()`，緊接在 `installDeepLink(app)` 之後。
2. **user activation**：Chrome 的 History Manipulation Intervention 會把「該 document
   從未取得 user activation 時 `pushState` 出來的 entry」在 back 時**跳過且不發
   `popstate`** ⇒ 直接離站。所以第一層 sentinel 等第一次 `pointerdown`／`keydown` 才疊
   （listener 常駐，pref 後來才開也補得上）。
3. **補回 sentinel 只能用 traversal，不可以 `pushState`**（本次改版的核心）：
   **觸控板返回手勢本身不是 user activation**（只有 click／pointerdown／keydown 等才
   是）⇒ 在 `popstate` handler 裡 `pushState` 出來的那一層同樣被 intervention 標成可
   跳過 ⇒ **下一次手勢完全 no-op**（沒導航、沒 popstate、也沒離站）。實機症狀：
   **滑一次就失效，要點一下畫面才能再滑一次**。改用 `history.forward()` 走回既有的
   entry：traversal 不建立 entry，不受 intervention 影響。stack 全程維持
   `[E0, S1]`，我們平常站在 `S1`。
   - `restoring` 旗標吞掉 `forward()` 自己造成的那一次 `popstate`。
   - 保險：`forward()` 之後 `RESTORE_CHECK_MS`(120ms) 檢查 `history.state` 是不是
     sentinel，不是就 `pushState` 補一層（否則下一次 back 直接離站）。
   - 有 Navigation API 時先看 `navigation.canGoForward`。
   - **不要用「一次疊 N 層」當 workaround**：實測 20 層用到一半就失效——同一次
     activation 只讓第一層免疫。
4. **sentinel 要帶唯一 id**（`{ pttchromeBackGuard: <seq> }`）：`popstate` 時只有
   `state.pttchromeBackGuard === myId` 才算「落回自己站著的那一層」。用布林的話，退到
   stack 裡**舊的**殘骸 sentinel（deep link 的 `replaceState`／使用者手動操作都可能留下）
   會被誤判成「沒有往外退」而靜默失效（實測撞到過，症狀是「有時不能滑」）。
5. **離站逃生門＝什麼都不做**：放行時停在 `E0`（不補 sentinel），下一次 back 自然離站。
   **不是 `history.go(-1)`** —— 開新分頁直接進站時 `E0` 前面根本沒有 entry，`go(-1)` 是
   靜默無效。
   觸發條件是**「我們用不到的 back」連兩次**（`DOUBLE_BACK_MS` 800ms 內）：
   - `sendNavKeyAsUser()` 回 true（真的送出去了）⇒ **重置計數**，不算逃生門的一次。
     原生手勢下「文章 → 列表 → 看板列表」連退兩層很容易落在 800ms 內，舊版會把使用者
     丟出站。
   - 只有送不出去（未連線／modal／PTT 開著輸入框／`pageState` 0/5/6）才計數，並
     `flashListHint(ESCAPE_HINT)`；同狀態下第二次才放行。語意＝「我們用不到的 back 就
     還給瀏覽器」。

6. **自己造成的 traversal 不可以被 deep link 消費**（否則按側鍵／`Alt+←`／觸控板左滑
   都會**被導回剛剛那篇文章**）。兩個功能各自都沒錯，交會處才壞：
   - 「網址列跟著現在在讀哪一篇走」（`deep_link_controller._syncAddressBar`）用
     `replaceState` 改的是**當前 entry**，而我們平常站著的那一層正是 sentinel
     ⇒ **S1 這一格帶著 `#Board/AID`**（E0 仍是站台根）。
   - 坑 3 的 `history.forward()` 走回 S1 ⇒ fragment 變動 ⇒ 派發 **hashchange** ⇒
     `deep_link_entry` 把它當成「使用者又貼了一條連結」⇒ aid-search + aid-open。

   修法：`self_navigation.js` 的靜音窗口——guard 在自己的 traversal 期間標記，
   `deep_link_entry.consume()` 期間內直接 return。窗口用**時間**（＝
   `RESTORE_CHECK_MS`）而不是 begin/end 配對：same-document traversal 會派發
   popstate **與** hashchange，規範沒保證我們讀得到的順序，在其中一個 handler 裡關
   旗標就會漏掉另一個。
   連帶：**`_replaceState` 必須把 `history.state` 原封帶過去**（原本傳 `null`）。
   洗掉 state ＝ sentinel 的身分沒了 ⇒ 坑 4 的「落回自己那一層」判不出來，使用者按
   「下一頁」回到它會被當成一次往外退而多送一個 `←`。

   **順序決定重不重現**：sentinel 要在開文章「之前」疊起來（＝使用者先點過畫面才進
   文章），E0 與 S1 的網址才會分歧；反過來兩層網址相同，traversal 根本不發
   hashchange。寫測試時搞錯順序會得到一個「永遠綠」的假鎖。
   守護：`tests/unit/back_guard_deep_link.test.js`（兩模組交會處）、
   `tests/unit/deep_link_controller.test.js` 的 `_replaceState` 那條、
   `tests/e2e/offline/swipe_back.offline.spec.js`。
   **e2e 的觀測點必須是 `deepLinkController.request`**，不可以改成斷言送出去的
   bytes：offline 重放停在文章畫面時 AID 跳轉會先被排隊而不立刻送 `#<aid>`
   ⇒ 那種斷言在有 bug 的 code 上照樣綠（實測過）。

7. **換 fragment 也會派發 `popstate`**（state 為 null，HTML 規範的「navigate to a fragment」），
   而 App 開著時從外面點 PTT 連結正是 `location.replace('#…')`（`docs/deep-link.md`「APK」）。
   - 那不是返回：用 Navigation API 的 `navigate` 分辨（`navigationType` 不是 `traverse`），不送 `←`。
     旗標只活到同一個 task 結束，不可以留著吃掉之後真的返回。
   - 站著的那一筆 state 變成 null ⇒ 要就地 `replaceState` 補標記，否則 `forward()` 回來認不出
     自己，走回坑 3 的 `pushState`。**順序**：`consume()` 看到標記會當成本站自己的回音而不收，
     所以要等它收完連結再補——guard 的 `hashchange` 掛在它後面。同一篇再點一次沒有
     `hashchange`，就在 `popstate` 補。
   守護：`tests/unit/back_guard_external_link.test.js`、`tests/e2e/offline/swipe_back.offline.spec.js`。

另外：**長按上一頁的下拉選單可以一次跳好幾層**，單看 `popstate` 分不出退幾層。有
Navigation API 時（Chrome/Edge/Firefox 都有）在 `navigate` 事件用
`destination.index - navigation.currentEntry.index` 算 delta，`delta < -1` ⇒ 放行不接管、
不補 sentinel。沒有這個 API 的引擎照吃一層。

守護：`tests/unit/history_back_guard.test.js`（含連續 10 次返回、唯一 id、逃生門重設計、
多階返回四組回歸鎖）、`tests/unit/back_guard_deep_link.test.js`（與 deep link 的交會）、
`tests/e2e/offline/swipe_back.offline.spec.js`。

### 已實測的事實（2026-09-03，macOS 26.4.1 + Chrome 151/152、Edge 150、Firefox 153）

真觸控板人工操作 ＋ Playwright（`channel: chrome`）。**勿再重量。**

| 事實 | 值 |
|---|---|
| `popstate` 何時來 | **放手之後**（距最後一個 wheel 113ms–2.5s，中間是使用者還按著） |
| 原生手勢下頁面收到幾個 wheel | 1–3（被 CSS 擋掉時 40–200） |
| Navigation API 能不能取代 sentinel | **不能**：連續取消 traverse 到第三次，事件變成 `cancelable=false` ⇒ `preventDefault()` 無效 ⇒ 放行離站（history-action activation 會被消耗） |
| `⌘[` | 送出 `keydown ArrowLeft{metaKey:true}`，`preventDefault()` **有效**。鍵盤路徑其實不需要 sentinel，但側鍵需要 ⇒ **一條路涵蓋兩者，不拆兩套** |
| 端到端 | Chrome 151 真觸控板連續 **25 次**左滑每次都退一層、history 全程 2 筆、快速連退兩層不離站、頂層出提示、第二次才放行；全程游標都在捲動區內 |

**未驗**：Safari／Firefox 的端到端、Safari 的合成 `KeyboardEvent.defaultPrevented`
（若為 false，Safari 下 `sendKeyAsUser` 會重複送鍵，屆時才改用 `App` 顯式三分支）、
PWA standalone 下手勢是否還在、滑鼠側鍵（無硬體）。

### Safari 的已知取捨

Safari **不理 `overscroll-behavior`**（CSSWG issue #7878）—— 它本來就是「原生手勢 +
sentinel 兜底」，改版後只會更一致。若它的整頁 snapshot 動畫太差，可單獨為 Safari 加回
`overscroll-behavior-x: none`（＝退回舊行為），但**不要為此把 window 的 wheel listener
改成 `{passive:false}`**：那會讓 Chrome 的 wheel 變成 main-thread blocking，文章好讀
捲動掉幀（正是 2026-08 把捲動交還瀏覽器的原因）。

### 水平主導的 wheel 不可落進翻頁分支

`mouse_scroll` 的方向判斷是 `up = e.deltaY < 0 || e.wheelDelta > 0`，純水平滑動 `deltaY === 0` ⇒ `up === false`
⇒ 會被當成往下翻頁（左滑偷送 PageDown）。水平主導的事件在進入翻頁分支前就 return
（`isHorizontalWheel`，`swipe_gesture.js`）。回歸鎖 `tests/unit/wheel_horizontal.test.js`。

## 游標列標示：來源層 × 樣式層

兩層**正交**，`applyCursorHighlight` 各問一次：

| 層 | 問題 | 函式 | pref |
|---|---|---|---|
| 來源 | 哪一列 | `resolveHighlightRow` | `mouseBrowsingHighlight` / `keyboardCursorHighlight`（＋ `lastMover` 仲裁） |
| 樣式 | 畫什麼 | `cursorHighlightClasses` | `cursorRowBrighten` / `cursorRowBackground` |
| 寬度 | 從第幾欄畫起 | `highlightColStart` | `mouseListClickStart`（＝可點區，見上） |

樣式層回一個 **class 字串**，可能是多個 class（`"cursorBrighten b2"`）：

- 兩種樣式**可以同時開**，不是二選一。
- 兩種都關 ⇒ 回 `""`，`applyCursorHighlight` 直接送 `NO_CURSOR_HIGHLIGHT`
  （不是送一個沒有樣式的 class，否則 Screen 會為看不見的變化重畫）。
- 多 class 表示 `Screen._toggleRowClass` **必須拆 token**：`classList.add("a b")`
  會噴 `InvalidCharacterError`，整條標示鏈就地掛掉。守護
  `tests/unit/cursor_highlight_fastpath.test.js`。

### 提亮樣式（`cursorRowBrighten`，預設開）

還原 pttbbs `e18a7182` 的 `grayout(row,row+1,GRAYOUT_COLORBOLD)`＝整列 `FTATTR_BOLD`
/ `ESC[1m`（前景提亮一階、**背景不變**）。考證與官方中文名見
`docs/pttbbs-screen-protocol.md` §11.4 —— 簡單說：官方詞彙的「光棒」專指**有底色**的
`UF_CURSOR_STANDOUT`，圓點 `●` 是另一個 flag `UF_CURSOR_LEGACY`（只換符號、無高亮），
無底色提亮那個實驗品已於 `814adde3` 移除。

實作全在 CSS（`css/color.css` 的 `.cursorBrighten`）：

- 「提亮一階」＝把 `q0..q7` 換成 `q8..q15` 的色值 —— 與 `TermChar.getFg()` 的
  `bright ? fg+8 : fg` 同語意，不必動渲染鏈。
- **絕對不可以用 `font-weight`**：等寬格線字重一變整列位移、`.wpadding` 的寬度契約
  （`term_view.fixedResize` 直接掃 DOM 改它）跟著壞。同 `main.css` 的 `.fnKey` 禁令。
  demo／原始碼直覺都會想加，守護在 `tests/unit/cursor_row_brighten.test.js`。
- 已經是 `q8..q15` 的字沒有更亮的一階（原始碼是再疊 `FTATTR_BLINK`＝閃爍，太吵不採用）
  ⇒ 改用整列 `text-shadow` 微發光（完全不參與 layout）。
- 上班模式（`.work-mode-active`）**必須有自己一組**：與 `.cursorBrighten .qN` 同
  specificity (0,2,0)，靜音調色盤在檔案後面 ⇒ 不寫就整個蓋掉。

### 底色樣式預設為什麼開新 key，而不是把 `keyboardCursorHighlight` 翻成 `false`

`readValuesWithDefault` 是 `{...DEFAULT_PREFS, ...localStorage}` 淺層合併，而
`PrefModal.onCloseClick` 每次關閉**整包 `writeValues`** ⇒ 任何開過一次設定頁的人
localStorage 裡已經有舊 key 的舊值，翻預設對他們**完全無效**。開新 key 是唯一能讓既有
使用者也拿到新預設的做法（本 repo 刻意沒有 pref 遷移機制，見上方「舊 → 新 key 對照」）。
守護：`tests/unit/pref_schema_cursor_row.test.js`。

## 底色仲裁（誰最後動誰贏）

`resolveHighlightRow` 收一個 `lastMover`（`'mouse'` | `'keyboard'`），狀態由
`term_view`（`_highlightMover` / `_highlightMode` / `_lastCursorRow`）維護：

| 事件 | 怎麼判 |
|---|---|
| 滑鼠移動 | 明講：`applyCursorHighlight('mouse')`。來源只有兩處 —— `term_view.onListMouseMove`、`term_buf.setHighlight`（**且 row >= 0**） |
| 鍵盤游標移動 | 沒有事件可掛（游標是 server 畫的）⇒ 以「鍵盤游標列變了」推導：`mode` 相同且 `kbRow !== _lastCursorRow` |

規則：`lastMover === 'keyboard'` **且該畫面真的有鍵盤游標列**時鍵盤贏，其餘沿用「滑鼠優先」。
後半段的守門是刻意的 —— 鍵盤底色關掉、或文章頁（native pageState 3）本來就沒有游標列，
不能因為「剛剛按過鍵」就讓 hover 底色整個消失。

三個坑，改這段前先看：

- **`row < 0`（`clearHighlight`）不算滑鼠移動**：`term_buf.notify` 每個重畫幀都呼叫它，
  當成滑鼠移動的話鍵盤永遠搶不到底色。
- **比對 `mode` 是必要的**：native 的 `buf.cur_y` 與 listBuffer 的虛擬游標列是兩套列號，
  模式切換造成的列號變動不是使用者移動游標。
- **`onListMouseMove` 的同列早退只在滑鼠本來就持有底色時成立**（`wasMouse`）：
  鍵盤剛搶走時，即使 hover 列沒變也要重新套用，否則在同一列內晃滑鼠拿不回來。

歷史坑：改成仲裁之前是「滑鼠恆勝」（`mouseEnabled && mouseRow >= 0` 就回 hover 列），
而滑鼠列是**黏著狀態** —— 列表好讀的 `_listHoverRow` 沒有任何一處會在鍵盤操作時清掉
⇒ 滑鼠停過一次之後底色就釘死在那一列（原生只因 `notify` 順手 `clearHighlight` 而在
「有重畫的幀」看起來正常，純游標移動的幀一樣卡住）。

`term_buf.notify` 的 `if (this.changed) clearHighlight()` **刻意保留**：它同時清
`mouseAction`/`mouseActionRow`，點擊正確性依賴它。

## 三種 render 分支各由誰處理

| 分支 | 移動 | 點擊 | 滾輪 |
|---|---|---|---|
| 原生 24 列 | `term_buf.onMouse_move` | `App.onMouse_click`（依 `buf.mouseAction`；邊緣區走 `sendNavKeyAsUser`） | `setBBSCmd('doPageUp'/'doPageDown')` |
| 好讀文章長頁 | 同上（`clientToPos` 把 row clamp 進 0..rows-1） | 同上 + `easyReading._onMouseClick` 先收狀態機 | **early return，交給瀏覽器捲動** |
| 列表好讀（buffer/frozen） | `term_view.onListMouseMove(row, col)` | 左 7 欄 → `list_session.onMouseExitClick()`；其餘 → `list_session.onMouseClick(row, col)` | 預設 **early return，交給瀏覽器捲動**（body 視口 `overflow-y:auto`）；`mouseWheelSmoothScroll` 關 → 視口 `overflow:hidden` ＋ `listSession.onWheel('pgup'/'pgdn')` |

列表好讀分支在 `App.mouse_click` 的 `preventDefault()` 是**無條件**的（即使滑鼠功能
整組關掉）：那個畫面是我們自己組的，不能讓瀏覽器預設行為對它動作。pref gate 只包住
「要不要真的開文」。**滾輪相反**：預設路徑就是要讓瀏覽器的預設行為發生（那正是捲動
本身），所以那條分支既不 `preventDefault` 也不 `stopPropagation`。

## 點擊優先權（`App.mouse_click` 左鍵分支，由上而下）

**先決條件（這張表描述不到的一層）：元素層的 listener 永遠比 window handler 早跑。**
`App.mouse_click` 掛在 `window` 上，而 `a.aidLink` / `a.fnKey` 的 click listener 掛在
元素自己身上 ⇒ **下面第 1、2 條守門攔不到它們**。這兩種連結因此必須各自守：
`aid_navigation.js` 靠 `if (this.active) return;`，功能鍵靠 `App.onFunctionKey` 開頭的
`modalShown` / `aidNavigation.active` / `commandQueue.inFlightKind` 三道（見下方
「功能鍵按鈕」）。新增任何元素層 listener 時同理。

1. `modalShown`
2. `aidNavigation.active`
3. 讀清 `SkipMouseClick`
4. **`closest('a')`** —— 連結、AID 連結、**功能鍵按鈕**（`a.fnKey`）
5. **`closest(PREVIEW_CLICK_SELECTOR)`** —— 內嵌預覽（命中範圍＝**媒體盒本身**，不含圖片左右的置中留白，見下）
6. `getSelection().isCollapsed`
7. `pusherHitOf`（`closest('[data-pusher]')`＋行距空隙探測）—— 推文者高亮（`col` 要落在 `pusherClickRangeOf` 的區間內；**區間外不 return**，讓下面的左側退出帶／邊緣翻頁接手）。**`serverReport` 為真時整條跳過**（`pusherClickRangeOf` 回 null）：它是純裝飾，不該吃掉一整片的回報；而且 `serverReport` 會關掉 `clickRange` ⇒ 區間退回整列 ⇒ 不跳過的話整個推文區永遠回報不出去
8. **點空白處關框**（`listRenderMode === 'native'` ＋ `mouseGates().leftClick` ＋ `buf.dismissTarget()` 非 null）—— 見下方「點空白處關框」
9. `listRenderMode` buffer/frozen 分支
9.5. **回報給 PTT server**（`gates.serverReport && App._serverMouseReportable()`）—— 送 SGR press+release、`preventDefault`、return
10. `useMouseBrowsing` gate
11. `mouseLeftClick` gate
12. `checkClass` / `menuitem` / `skipMouseClick`
13. `onMouse_click(e)`

**功能鍵用 `<a>` 是刻意的**：第 4 條的早退讓它自動贏過所有滑鼠瀏覽分支
（含左 7 欄的退出帶）⇒ 加這個功能時 `App.mouse_click` 一行都不用改。守護在
`tests/unit/screen_fnkeys_render.test.js`（標籤名一旦被改成 `span`，功能鍵會靜默
變成「點了就退出文章／開錯文」）。

第 4、5 條是「文章裡的可點擊物件優先」的實作，順序不可調換：文章模式的第 0-6 欄
現在是退出手勢，而連結與內嵌預覽圖都可能落在那幾欄（預覽走的是 `Screen` 的事件
委派 `onClick`，不是 `<a>` 的子孫 ⇒ 第 4 條攔不到）。

**第 5 條的命中範圍＝媒體盒本身，不含左右留白**：`.inlinePreviewSlot`
是**整列寬**的區塊，圖片卻是 `max-width: 39em` ＋ `margin: 0.5em auto` 置中 ⇒ 直式圖／小圖左右各留下
數十欄空白（單側可達 15 欄，退出帶才 7 欄）。hover 路徑（`resolveMouseRegion`）**純看格子座標、完全不看 DOM**，
留白若算預覽，提示帶照亮、指標照樣是 back，點下去卻 0 byte —— **affordance 在說謊**。

規則在 CSS 而不是這張表：`.inlinePreviewSlot { pointer-events: none }` ＋ 可互動的
子孫（`img.easyReadingImg` / `video.easyReadingVideo` / `iframe` / `.previewLoading` /
`.previewError` / `.previewGrayBtn`）各自取回 `auto`。`pointer-events` **是繼承屬性**，
少取回任何一項那種媒體就連自己都點不到。順帶把 `.previewLoading`／`.previewError`
從 `inline-flex` 改成 `flex; width: fit-content`——inline-level 的 `margin: auto` 解析成
0，它們其實整片貼在第 0 欄。`pointer-events` 不影響 layout ⇒ 版面、佔位高度、
scroll anchoring、golden 快照全不動。

`PREVIEW_CLICK_SELECTOR` 仍**保留** `.inlinePreviewSlot` 當安全網（CSS 那條被拿掉時
至少還擋得住誤觸），所以 `dispatchEvent` 直接打在 slot 上仍會被第 5 條攔下——真實
hit-test 已經到不了那裡。守護：`tests/unit/preview_pointer_events_css.test.js`（宣告）、
`tests/e2e/offline/mouse.offline.spec.js`「圖片左右留白不算預覽」（真幾何）。

**寬圖仍是圖片優先**：達 `max-width: 39em` ≈ 78 欄的橫幅圖，左 7 欄確實有圖片像素，
點了切換放大是刻意保留的行為，不是漏網。

第 7 條的欄位條件：`data-pusher` 掛在**整列**的 `bbsrow` span 上，而這一條走在滑鼠瀏覽 gate 之前
⇒ 不看欄位的話推文列的 cols 0-6 一律被 pusher 高亮吃掉，**退出手勢在整個推文區失效**。
規則是「命中但欄位不合就繼續往下走」，不是把這條往後移（連結／預覽仍必須贏過它）。

**`closest('a')` 不可退回「只看 parentElement」**：連結內部最深可到
`a > span > span`（`LinkSegmentBuilder` 的 `TwoColorWord` / `ForceWidthWord`，
DBCS 雙色字），只找一層在那種字上會漏判。`components/ContextMenu/index.jsx` 同理
（否則雙色連結按右鍵時「複製連結網址」整組消失）。

### 右鍵：圖片上一律放行瀏覽器原生選單

`components/ContextMenu/index.jsx#onContextMenu` 掛在 `#BBSWindow` 的 **capture**
階段，原本第一行就無條件 `preventDefault()` ⇒ 圖片上的原生選單（另存圖片／複製
圖片／使用 Google 智慧鏡頭搜尋）整組叫不出來。智慧鏡頭**沒有任何網頁可呼叫的
API**，唯一入口就是原生選單 ⇒ 依 CLAUDE.md「系統／瀏覽器的原生行為不准模擬，一律
接入使用……接入時通常要同時拆掉自己擋原生的那道牆」，把那道牆拆掉。

處置收斂成純函式 `js/context_menu_items.js#contextMenuDisposition`，三態：

| disposition | 條件 | 行為 |
|---|---|---|
| `swallow` | `doDOMMouseScroll === '1'` | `stopPropagation` + `preventDefault` + 清旗標 + return |
| `native` | 壓在 `img.easyReadingImg` 上（`js/preview_targets.js#isNativeMenuTarget`） | **直接 return，一個 `preventDefault` 都不叫** |
| `menu` | 其餘 | 照舊開我們的選單 |

**順序不可調換：`doDOMMouseScroll` 必須先判。** 那顆旗標由
`pttchrome.jsx#mouse_scroll` 在「按住右鍵滾輪翻頁」時立起（瀏覽器放開右鍵仍會補發
一次 `contextmenu`），而 `onContextMenu` 是它**唯一的消費者**。把圖片判斷排在前面
⇒ 在圖片上做那個手勢會走 `native` 直接 return ⇒ 旗標留著 `'1'` ⇒ 下一次正常右鍵被
靜默吞掉一次（症狀「右鍵選單偶爾叫不出來」，極難回推）。守護
`tests/unit/context_menu_disposition.test.js`。

**判準與 `PREVIEW_CLICK_SELECTOR` 刻意分開**：那條含 `.inlinePreviewSlot`（整寬
區塊、含圖片左右留白），拿它放行等於圖片那一整列都沒有我們的選單；原生選單只在
指標真的壓在圖片像素上時才有意義。影片／iframe 不納入（`<video>` 自己有原生控制項
選單，iframe 是第三方頁面）。守護 `tests/unit/preview_targets.test.js`。

順帶確認過、不必改：`App.mouse_click` 對 `e.button == 2` 是空分支；`App.mouse_up`
的右鍵分支不 `preventDefault`（只有左鍵會），只呼叫 `setInputAreaFocus()`。
`#cmenuReact` / `#reactAlert` / Mantine portal 都在 `#BBSWindow` 外，本來就有原生
選單。代價（可接受）：圖片上按右鍵就沒有「設定」「複製本篇文章連結」等項目。

真瀏覽器守護：`tests/e2e/offline/image_gray.offline.spec.js`（圖片上
`defaultPrevented === false` 且我們的選單不開；文字上反之）。

### 順序陷阱：先取值再交給好讀

`App.onMouse_click` 必須在呼叫 `easyReading._onMouseClick(e)` **之前**把
`buf.mouseAction` / `mouseActionRow` 取下來：那條路徑會 `stopEasyReading()` →
`buf.notify()` → `clearHighlight()` 把 `mouseAction` 清成 `none`。改版前這個順序
沒事，只是因為舊的 `case 0`（＝被清掉的狀態）也送左方向鍵，剛好跟離開同義。

## 功能鍵按鈕（`mouseFunctionKeys`，預設開）

把畫面上的 `[←]離開 [→]閱讀 [Ctrl-P]發表文章 [d]刪除 …` 與
` 文章選讀  (y)回應(X)推文(^X)轉錄 …` 變成可點的 `<a class="fnKey">`，點一下＝送出
那個按鍵。

**複合鍵逐鍵可點。** `(=[]<>)`（同標題前後篇）、`(/?a)`（搜尋）、
`(v/V)`（已讀／未讀）、`(R/y)`、`[↑↓]`、`(X%)` 這種多鍵組拆成逐個 atom，
各自一顆按鈕，「指哪就觸發該鍵」。**絕不可以「取第一個鍵」**：`v` 標已讀 vs `V` 標
未讀、`d` 刪一封 vs `D` 刪範圍，語意完全相反。

拆解在 `footer_keys.tokenizeKeyGroup(inner)`，規則是**全有全無**——只要有一個字認不
出來，**整組**維持純文字。這是「PTT 邏輯不准猜」在這裡的落點：

| 規則（順序不可調換） | 例 |
|---|---|
| 1. 整組本來就是一個鍵 → 單一 atom | `Ctrl-P` `^X` `PgUp` `y`。**必須最前面**，否則 `Ctrl-P` 會被第 2 條當成「Ctrl 到 P」 |
| 2. 範圍寫法 → 整組 null | `(0-9)` `(1-9)` `(2 - 9)` `(0~255)` |
| 3. 含 `/` 且切完每段都非空 → 每段各自必須恰好是一個 atom | `(v/V)` `(X/%)` `(enter/→)`；`(^Z/F1)` 因為 `F1` 查不到 byte 而**整組**不可點 |
| 4. 串接裡含**數字** → 整組 null | pmore 狀態列的 `(100%)`（`pmore.c#mf_display_footer` 的 `(%3d%%)`，100 沒有前導空白）與舊版狀態列的 `(53%)`（`pmore.c#mf_display_footer` 的 `(%d%%)`）—— 不擋就會多出 `1` `0` `0` `%` 四顆**送得出去**的按鈕（`%` 在 pmore 是推文、數字是跳頁）。只管串接：`(1)` 走規則 1、`(0-9)` 走規則 2 |
| 5. 其餘 → 串接掃描（多字元具名鍵長的優先 → `Ctrl-X`／`^X` → 單一 ASCII 可見字元） | `[↑↓]` `(=[]<>)` `(/?a)`（第一段是空字串 ⇒ 落到這條）`(k↑j↓)` `(X%)` `(←q)` |
| 任何一步認不出來 → 整組 null | `(空白/PgDn)`（`空白` 不是鍵名，`NAMED_KEYS` 只有 `空白鍵`）、`(A, B, C...)`、`[正常白字黑底]`、`(1~30天)` |

具名鍵比對**大小寫不敏感**（原始碼裡 `enter`／`TAB`／`END`／`DEL` 都出現過：
`announce.c:271`／`talk.c:1355`／`psb.c:205,648`）。

**邊界（使用者 2026-09 定案 D3）：**

| 情況 | 可點範圍 |
|---|---|
| 單鍵組（`(y)` `[d]`） | **整組含括號**（維持現況：零回歸、hit area 大，且邊界必落在 ASCII 的括號上） |
| 複合組（`[↑↓]` `(v/V)`） | **只有 atom 本身**，`(` `)` `[` `]` `/` 維持純文字 |

`(v/V)` 的 `v` 因此只有一格寬（約 8px）——**這是刻意的**，「指哪就觸發該鍵」不容許
把 `/` 或 `)` 算進某一顆按鈕。**不要**為了放大 hit area 在 renderer／CSS 加 `padding`：
那會位移等寬格線、破壞 `.wpadding` 的寬度契約。日後真要加寬，只能改
`tokenizeKeyGroup` 的輸出範圍，一處決定。

`findFunctionKeyTokens` 的巢狀保護連帶放寬：**`(` 組允許 inner 含 `[` `]`**
（`(=[]<>)` 的方括號就是兩顆按鍵本身），仍禁止圓括號；`[` 組維持「不得含任何括號」。

**渲染端零改動**：`render/link_segment.js` 的「先 close 再 open」舞步本來就支援相鄰
段，複合組只是多產出幾筆 `fnKeys`。

| 層 | 檔案 | 職責 |
|---|---|---|
| 解析（純函式） | `src/js/footer_keys.js` | `parseFunctionKeys(chars)` → `[{startCol, endCol, keyBytes, label}]`；`functionKeyRows(pageState, rows, menuScreen, promptKind)` → 要掃哪幾列 |
| 標註 | `screen_annotations.js#applyFunctionKeys` | 把結果掛進 `result[row].fnKeys`（**只寫 `result`，不碰 `base`**） |
| 渲染 | `render/link_segment.js` | `a.fnKey` 分支，開/關邊界與 mention 同一套舞步 |
| 送鍵漏斗 | `App.onFunctionKey(bytes, label)` | 唯一入口，形狀比照 `onPasteDone` |
| 決策（純函式） | `src/js/function_key_plan.js` | `functionKeyClickPlan({bytes, mode})` |

**pttbbs 校準**（逐條查證，非畫面反推）：

- `mbbsd/bbs.c:663` `readtitle()`：`showtitle()` 佔 row 0，緊接 `outs("[←]離開 …")`
  ⇒ 提示列在 **row 1**
- `mbbsd/board.c:1330`：看板列表同樣在 row 1
- `mbbsd/vtuikit.c:722` `vs_footer()`：一律 `move(b_lines, 0)` ⇒ **最後一列**；
  `(` / `)` 有獨立配色，是「一個按鍵」的視覺約定
- `mbbsd/pmore.c#mf_display_footer`：文章 footer part3 ＝ `(h)按鍵說明 ` ＋ `←[q]離開 `
  （`←` 是裸的沒括號 ⇒ 依規則不可點；相鄰的 `[q]` 可點且同義，`pmore.c#pmore_cmds` 表兩者
  都是 `flExit = 1`）

⇒ `functionKeyRows`：pageState 1/2/4 → `[1, rows-1]`；3 → `[rows-1]`；其餘 → `null`。

### 幾個不可以踩的地方

- **解析吃 `TermChar[]`，不吃 `rowToText` 的產物**：`rowToText` 把 DBCS 的 lead+trail
  兩格折成一個字元 ⇒ 文字 index ≠ 格子 col，而 footer 一列有十幾個全形字、偏移是
  **累加**的。且 `]` = `0x5D` **落在 Big5 trail byte 範圍內**，對裸位元組跑 regex 會
  誤命中。走專案既有慣例：逐格走 `chars`、`isLeadByte` 就跳兩格。
  `realignListColumns` 同樣不可用（見上方「區域決策表」的依據）。
- **「掃哪幾列」由 `term_view` 交進 `enhance.functionKeyRows`，不由標註層推導**：
  好讀累積長頁的 `lines` 是 `buf.pageLines`（數千列），`lines.length - 1` 是內文最後
  一行而不是狀態列。`term_view._renderScreenLines` 只在 `!ov.stableRows` 時算它 ⇒
  累積長頁的兩條分支永不拿到這個欄位，增量快取零風險。
- **`annotationsKey` 一定要含 `functionKeyRows` 與 `onFunctionKey`**：列表好讀視窗走
  `rowIdentityStable`，`render/screen.js` 的節點重用條件是
  `rowIdentityStable || !changedRows.has(row)` ⇒ **`changedRows` 根本不參與判斷**。
  漏了它，切 pref 後 row 1／row 23 的節點會被無條件沿用（按鈕該出現不出現、該消失
  不消失），直到視窗捲動換掉那些列物件為止。回歸鎖：`screen_dirty_rows.test.js`
  的兩條 `REGRESSION`。
- **`onFunctionKey` 的引用必須穩定**（`pttchrome.jsx` 啟動時指派一次，與 `onAidClick`
  並排）：它同時是 `annotationsKey.refs` 的成員與 `render/screen.js` outerHTML 節點
  重用的前提。每幀新建箭頭函式會讓整份標註快取每幀失效，長文直接回到 O(n²)。
  同理 `onClick` 閉包**只能捕捉靜態資料**（`keyBytes` / `label`）—— 捕捉逐幀狀態的話
  重建出來的節點會因 outerHTML 相同而被丟棄、留下**舊閉包**（「按鈕點了送到上一幀
  的東西」，完全看不出來）。
- **`a.fnKey` 不得插入任何文字節點**（`title` 屬性不算）：`term_view.countCol` 遞迴
  累加 `textCellWidth(textContent)` 來反查選取的 col，多一個字就整列錯位。
- **`href="#"` 一定要 `preventDefault`**：本 app 用 URL hash 做 deep link
  （`docs/deep-link.md`），漏掉會塞垃圾 hash 甚至觸發跳文解析。
- **CSS 只能改 `background` / `text-decoration` / `outline`**：`font-weight` 或
  `padding` 一變就位移等寬格線，破壞 `.wpadding` 的寬度契約；且**不得宣告任何
  `user-select`**（`tests/unit/css_user_select.test.js`）。
- **`mergeCommentRun` 合併推文分支刻意不傳 `fnKeys`**：那條路的 chars 是
  `comment_merge.buildMergedCommentChars` 重組的新序列，原列 col 範圍全部失效
  （它對 `mentions`/`aids` 也改用 `m.*`）。功能鍵列永遠不是推文列。

### 送鍵漏斗 `App.onFunctionKey`

順序固定（漏一步都會壞）：

1. `modalShown` → return（元素層 listener 早跑，`mouse_click` 攔不到，見上方優先權表）
2. `serializedOpHint`（AID 跳文／長推文在途）→ 提示後 return。條件與提示文字是**送字入口共用**的述詞（`serialized_op_gate.js`：另三條是 `term_view.onKeyDown`／`onTextInput`、`App.onPasteDone`；滑鼠的左鍵動作（`onMouse_click`）、滾輪翻頁、中鍵 ←、回報給 server 也過同一道，`App._mouseSendBlocked`，守護 `tests/unit/mouse_serialized_gate.test.js`）
3. `listSession.onFunctionKey(bytes)` 回 true → 它接手了（v5 封閉互動，見下）
4. `functionKeyClickPlan` → 文章好讀時**先** `_enterFunctionMode()` 再送 byte
5. `commandQueue.inFlightKind` → 提示後 return
6. `view._send(bytes)`

第 4 步是關鍵：PTT 會開 prompt（`(y)回應` / `(X)推文` / `(h)說明`），但好讀的累積
長頁原封不動 ⇒ **使用者看不到輸入框**。`docs/easy-reading.md` 的「貼上驅動」與
「IME 驅動」補過同一個洞兩次，滑鼠點功能鍵是第三個入口。

`←`（`\x1b[D`）例外：走 `stopEasyReading()`，與鍵盤 ArrowLeft 同一條路
（`easy_reading._onKeyDownProcessUI` 的 `case 'ArrowLeft'`），否則離開文章時會先閃
一下原生 24 列。

**刻意不用 `easy_reading._send`**：它 `_wireBusy()` 時直接**丟棄**（那是給狀態機自己
送的鍵設計的，丟了只是少翻一頁）。使用者按下去的按鈕被靜默吞掉是 bug，所以漏斗
自己判那兩個條件並**給提示**。

送鍵一律 `view._send`（內含 `if (this.conn)`）：**不用 `_convSend`**（會做 u2b 轉碼，
對控制序列無意義）、**不用 `setBBSCmd`**（那是翻頁語意的分派器）、**絕不用
`this.view.conn.send`**（`view.conn` 只在 `App.onConnect` 被設）。

### 列表好讀的 `ListSession.onFunctionKey(bytes)`

回 `true` ＝我接手了。合約與 `onPaste` 同形：

| 狀態 | 行為 |
|---|---|
| `_renderMode === 'native'` | 回 `false`，交給一般路徑 |
| `opening` | 提示「開啟文章中，請稍候…」後回 `true` |
| `functionMode` + `frozen` | 提示「指令處理中，請稍候…」後回 `true` |
| 白名單（`←` leave／方向鍵 nav／`→`・Enter open） | 走 reducer 既有的 `_beginLeave` / `_moveSelection` / `_beginOpen` |
| 其餘 | `_beginPassthroughBytes(bytes)`：切原生 ＋ 經 CommandQueue 送出（**永不靜默**） |

`_classifyBytes` **刻意獨立於 `_classifyKey`，不要合併**：後者認 `q`/`e`/`j`/`k` 這些
**字元**為導覽鍵（那是使用者按下的按鍵），而 byte 層看到的 `'q'` 就只是 `'q'`。
合併會把「按鍵」與「送位元組」兩種語意攪在一起。

### 文章好讀的 footer overlay

`#easyReadingLastRow` 是**唯一不經 `computeAnnotations`** 的渲染路徑
（`term_view._mirrorStatusRowToFooter` → `term_ui.renderOverlayRow` 的第 4 參數），
所以它自己呼叫 `parseFunctionKeys`。它沒有 `pointer-events:none` ⇒ 點得到；每次都整個
`replaceChildren` 重建，listener 隨舊節點丟掉，無洩漏。

### PTT 在等使用者回答時，殘影上的按鈕**一顆都不准畫**（硬需求）

`[Y/n]`（`bbs.c:3060` 小天使匿名詢問）與 ` 確定[y/N]:`（`bbs.c:3098`）都畫在
**最後一列** ＝ `functionKeyRows` 會掃的那一列。複合鍵一放開它們立刻變成兩顆按鈕，
但 `vans`／`getdata` 走的是**整行輸入**（`vtuikit.c#vgets`）—— 點 `Y` 只會把字打進
欄位、**不會送出**，使用者會以為壞掉；更糟的是「要使用小天使匿名推文嗎？ [Y/n]」
的語意是「空 Enter ＝匿名 YES」。

推文型別選單（`bbs.c#recommend` 的 `vkey`）同理：它只重畫最後一列，row 1 的 `[→]閱讀 [Tab]文摘 …` 是列表
殘影，點了送出的鍵一律被當成「推」、前進到內容列。選單自己那一列的 `[1]` 是真的選項 ⇒ 留著。評分選單（`vote_post_prompt`）同樣處理。

⇒ `functionKeyRows` 吃 `buf.promptKind()`（`isPromptPending()` 的細分，各種 prompt 的條件只列在那裡）：
`typeMenu`／`ratingMenu`／`footerSelect` 只掃最後一列（那一列是真的選項），`input`／`chat`／`ofoReply`／`textArea`（多行文字區：留言、修改留言、檢舉理由、投票意見）／`anyKeyAgrees` 一列都不掃；`_mirrorStatusRowToFooter` 看 `isPromptPending()`
（底列是狀態列時不可能是這兩種選單）。**呼叫端不要自己列舉有哪幾種 prompt**。這與 `resolveMouseRegion` 的
`inputPrompt` 早退、`cursor_highlight` 的 `inputPrompt`、`nav_key_gate` 的同一條判斷
**是同一個事實**，四處一致才守得住。守護：`tests/unit/fnkeys_input_field_gate.test.js`
（靜態掃描）＋ `fnkeys_prompt_pending.test.js`（upstream 產的畫面）＋ `tests/e2e/offline/screen_dismiss.offline.spec.js`（行為）。

`fnRows` 已在 `annotationsKey` 裡，所以這個布林翻轉時節點會正確重建；
`_mirrorStatusRowToFooter` 每次整個 `replaceChildren`，也沒問題。

## 點空白處關框

PTT 停在「等一個按鍵」的畫面時，滑鼠原本**沒有任何出口**：`resolveMouseRegion` 對
pageState 5 走 `default`、對 `inputPrompt` 更是整幀早退，使用者只能去鍵盤敲一下。
點畫面空白處 → 送對應的收尾鍵。

| 類別 | 畫面指紋（只看**最後一列**） | 送什麼 | pttbbs 出處 |
|---|---|---|---|
| pressanykey | 含 `請按任意鍵繼續`（`VMSG_PAUSE`，左右是 `▄` padding） | **空白鍵** | `proto.h:657` `pressanykey()=vmsg(NULL)` → `vtuikit.c:328` |
| vmsg 橫幅 | ` ◆ <訊息>` ＋右靠 ` [按任意鍵繼續]`（`push_screen.parseVmsgText`） | **空白鍵** | `vtuikit.c:439-455`、`vtuikit.h:41-42` |
| 底列指令列 | 行首「快速切換」或「文章資訊」＋右端「(←)離開」（舊版「★快速切換: (b)文章列表」），`screen_captions.footerSelectCaption` | **空白鍵**（兩邊都沒綁；**不可以送 q**，「文章資訊」的 q＝Q＝切成價格列表） | `psb.c#cmd_footer_select` |
| vgetstring 輸入欄 | `buf.isCursorOnInputField()`（游標格白底黑字、該列非整列反白） | **`Ctrl-C`**（`\x03`），但**空答案會做事的不關**（`emptyAnswerCommits`） | `vtuikit.c:1346` `case Ctrl('C')` ⇒ abort ⇒ `getdata` 回 0、答案是空字串 |

判斷順序**輸入欄優先**：`vans`／`getdata` 的提示與訊息列長得像，但游標在不在反白欄
裡是確定的。

| 層 | 檔案 | 職責 |
|---|---|---|
| 判斷（純函式） | `src/js/screen_dismiss.js` | `resolveDismiss({lastRowText, cursorOnInputField})` → `{kind, bytes}`／`null`；`dismissClickAllowed({clickRow, cursorRow})`；`KEY_ABORT`／`KEY_DISMISS` 常數（與 `long_push_session` **共用同一份**） |
| 事實 | `term_buf.dismissTarget()` | 餵 `getRowText(rows-1)` 與 `isCursorOnInputField()`，**每次現算不快取** |
| 指標 | `mouse_regions.resolveMouseRegion` 的 `dismiss` 輸入 | 只換 `pointer`，**不上底色**（框在時下方整片是殘影，上底色會讓人以為那裡可以點）；**排在 `inputPrompt` 早退之前** |
| 送鍵 | `App.mouse_click`（優先權第 8 條） | 現算 `dismissTarget()`，`preventDefault` 後 `view._send` |

### 幾個不可以踩的地方

- **`^C` 不等於取消**：它是「清空並送出」，呼叫端拿空答案走預設值。`edit.c#write_file` 的
  「確定要儲存檔案嗎？」空答案＝第 1 列的 `[S]`（發文／發信／存檔）、`[Y/n]` 是 Y、暫存檔 `(0-9)[0]`
  是讀進 0 號 ⇒ 只有提示看得出預設是不做（`[y/N]`、`[Q]`、沒有 `[..]` 的自由輸入）才送 `^C`，
  其餘回 `null`、留給使用者自己按（`screen_dismiss.emptyAnswerCommits`，提示字取
  `term_buf.inputPromptText()`；一鍵登出的逃生同一個判斷）。
- **不可以「點空白就送一個安全鍵」**。**沒有安全鍵**：`Ctrl-C` 在文章列表是
  `ClearTagList()`（`read.c:950-955`，清掉標記清單）、空白鍵在文章裡是翻頁。
  `resolveDismiss` 回 `null` 就是什麼都不做。
- **不可以用 `\f`(Ctrl-L) 關框**：`io.c:228-247` 的 `system_key_hook` 回
  `KEY_INCOMPLETE`，`vkey()` 直接 `continue` ⇒ 它**不算按鍵**，用它關框會整串位移
  一格（`docs/pttbbs-screen-protocol.md` §6 有實錯記錄）。
- **不可以用 `pageState === 5` 當判準**：它有第二條完全不同的來源
  （`setPageState` 的 `isUnicolor(lastRow,28,53) && cur_y==lastRow && cur_x==cols-1`
  啟發式），那種畫面不保證在等按鍵；反過來 vmsg 橫幅根本不會讓 `setPageState` 轉 5。
- **送鍵刻意不走 `buf.mouseAction`**：`term_buf.notify()` 每個 `changed` 幀都
  `clearHighlight()` 把它清成 `none`，而框正是「畫面剛變出來」的東西 ⇒ 使用者不動
  滑鼠直接點時必定讀到 `none`，按鈕會像壞掉。所以在點擊當下現算。
- **游標所在那一列不算空白處**（D2）：輸入欄開著時那一列是使用者正在打的字，
  `pressanykey` 的 `▄` 橫幅也在那一列（`vshowmsg` 一律 `move(b_lines,0)`）。
  點它**不送鍵，但仍 `preventDefault`**——框開著時整個畫面都是我們的。
- **列表好讀的 buffer/frozen 不走這條**：那是 v5 封閉互動，直送 byte 會打亂
  CommandQueue。所有會開框的鍵在列表好讀底下都走 `_beginPassthroughBytes` →
  `_enterFunctionMode()` → 原生鏡像，所以框出現時 `listRenderMode` 已經是 `native`
  （實測確認）。若哪天驗出 frozen 也會出現框，改成呼叫 `ListSession.onDismissClick()`
  走 queue，不要繞過它。
- **一次點＝一步**：型別選單那種畫面送任何非數字都會前進到下一步而不是取消
  （`bbs.c:3000-3004`），所以「一次點不一定關得掉」是正常的 ——
  `long_push_session._enqueueAbort` 用的是同一個模型（重複送、每次重新分類畫面）。
- **`buf.getRowText` 只有在重畫之後才有意義**：`TermChar.isLeadByte` 是
  `term_buf.updateCharAttr` 設的，而那支只在 `notify`（30ms debounce）→ redraw 的路上
  跑 ⇒ 剛餵完資料時 `getRowText` 還吐原始 Big5 位元組。產品端不受影響（使用者的點擊
  永遠在重畫之後），但**寫測試時不可以拿它當「畫面就緒」的判準**
  （`screen_dismiss.offline.spec.js` 踩過，症狀是送出 0 byte）。

## 提示帶（`#exitHintBand` / `#edgeHintBand`）

兩條帶子同樣掛在 `#BBSWindow` 底下、同樣 `pointer-events: none`、同樣不得宣告
`user-select`。差別只有幾何：退出帶是固定的左 7 欄整片高（寬度由
`setTermFontSize` 寫、高度給 CSS），邊緣帶的四邊都由 `term_view.setEdgeHintBand`
依 `resolveMouseRegion` 回傳的 `hintBand`（格子空間的半開矩形）經
`mouse_geometry.edgeBandRect` 算出來。**幾何變了（字級／視窗大小）要重算**，
`updateExitHintBandGeometry` 尾端會把亮著的邊緣帶重下一次。

以下各條寫的是退出帶，除了幾何以外對邊緣帶一字不差地適用。

### 左側退出提示帶（`#exitHintBand`）

- 是 `term_view` 自有的獨立 div，掛在 `#BBSWindow` 底下、`.main` **之後**。不放
  `Screen`／`#mainContainer`：`.main` 是好讀長頁的捲動容器，放裡面會跟著內容捲走；
  三種 render 分支要行為一致；原生模式 Screen 每幀 re-render，hover 布林不該進
  renderer 的狀態。先例見 `term_ui.js` 的 `#easyReadingLastRow`。
- **座標契約：只能與 `App.clientToPos` 同源**。`clientToPos` 的欄位數學已抽到
  `mouse_geometry.colFromClientX`，帶子用同一份的 `exitBandRect`。專案裡另有
  `term_view.convertMN2XYEx` 一套原點公式（多了 `+10` 與 `bbsViewMargin`），用錯就
  差十幾個像素 ⇒ 帶子亮著卻點不到。往返守護在 `tests/unit/mouse_geometry.test.js`
  與 `mouse.offline.spec.js` 的「提示帶右緣＝可點區右緣」。
- **測試裡量座標一律走 `tests/e2e/helpers/layout.js`**（`waitPreviewsSettled` /
  `waitRectStable` / `assertElementUnder` / `stableCommentRow` / `plainLeftEdge`）。
  好讀長頁的行內預覽是延遲載入的佔位盒，`scrollIntoView` 本身就會觸發載入 ⇒ 捲完立刻量
  的 rect 之後還會位移，點下去落在別的元素上，斷言退化成沉默的 0。本機 fixture 圖秒回
  所以測不出來，要靠 `yarn test:e2e:offline:adverse` 逼出來。靜態守護
  `tests/unit/e2e_layout_settle.test.js`；細節見 `docs/offline-replay-testing.md`。
- 幾何在 `term_view.setTermFontSize` 尾巴寫（全專案唯一的幾何 sink）；高度由 CSS 給
  （`top:0; height:100%`，`#BBSWindow` 是 `position:fixed` 的定位容器）。帶子不參與
  `.main` 的 transform，所以寬度自己乘 `scaleX`（`cellWidth` 已處理）。
- **`pointer-events: none` 是硬需求不是保險**：少了它，左側 7 欄的連結與內嵌預覽圖
  全部點不到（`e.target` 變成帶子，`closest('a')` 一律落空）。
- **提示帶亮著卻點不到的情況，2026-09 起只剩一種**：圖片本身真的覆蓋到左 7 欄（寬圖）。
  以前圖片左右的置中留白也算「點在預覽上」，那是 bug，已由 `.inlinePreviewSlot` 的
  `pointer-events: none` 讓開（見「點擊優先權」第 5 條）。
- **不可宣告任何 `user-select`**（Firefox 上最外層的非 auto 值會沿 frame 鏈壓過子層，
  見 `#BBSWindow` 的註解與 `tests/unit/css_user_select.test.js`）。
- 關掉的時機（漏一個就會留殘影）：`term_buf.onMouse_move`／`clearHighlight`、
  `term_view.onListMouseMove`、`App.onPrefChange` 的兩個開關、`App.setModalOpen`、
  window `blur`。
- **列表好讀的 hover 也會亮它**（`term_view.onListMouseMove` 的退出帶分支，2026-08
  加回「列表左緣離開」時補上）。那條路**不走** `term_buf.onMouse_move`，兩邊各有一份
  判斷，改其中一邊要看另一邊。

## 自訂滑鼠指標

五顆：`back.png`（離開）＋ 2026-09 隨邊緣翻頁區一起找回來的 `pageup.png` /
`pagedown.png` / `home.png` / `end.png`（來源 `3rd_script/ptt-term`，同一套 Polar
Cursor Theme，GPL v2）。其餘 6 個 PNG 仍然不用。URL 對照表在
`js/mouse_cursors.js`（**一份**，兩條 hover 路徑共用），hotspot：back 是 `0 6`
（左指箭頭）、四顆邊緣指標是 `6 0`。

**歷史坑**：舊的 `mouseCursorMap` 每一筆都寫成 `` `url(${x} 0 6,auto` `` —— **少一個
右括號**。依 CSS Syntax，`url(` 之後出現空白且下一個字元不是 `)` 會產生
bad-url-token，整條 `cursor` declaration 直接被丟棄。也就是說那 11 顆自訂指標從
React 改寫以來**從未生效過**（只有 `pointer`/`default`/`auto` 有作用），「文章左側
可以退出」因此一直沒有任何提示。`cursorCss` 有一條括號平衡的回歸鎖
（`tests/unit/mouse_regions.test.js`）。

## PTT server 端的滑鼠回報（XTerm SGR）

PTT 會送 `ESC[?1003h` / `ESC[?1006h`（2026-10 起連線即要求 TRACK；之前是 1000）這類序列要求終端機回報滑鼠。
協定事實（server 端逐條可查）見 `docs/pttbbs-screen-protocol.md` §1.1「滑鼠回報協定」。
實作：純函式與狀態機在 `src/js/mouse_report.js`，接線在 `App.mouse_click` / `App.mouse_scroll`。

### 三條由 server 端事實推出的設計決定

1. **pref `mouseServerReport` 預設 false。** `UF_MOUSE` 在 PTT 預設是關的；pttbbs 已有消費者
   （`psb.c` 的指令列 hotspot、點列表列、滾輪捲列表、locator 反白），但開了就等於把滑鼠整組交給
   server 解讀、拿掉自家滑鼠瀏覽 ⇒ 讓使用者自己選，不翻預設。
2. **只實作 1000（click）+ 1006（SGR），不送 motion。** `mbbsd/io.c#system_key_hook` 在分派前就更新
   `currutmp->lastact`（motion 也算）⇒ 送 1003 的 hover motion 會讓使用者**永不 idle**。1002/1003 只記錄模式
   （server 的 locator 反白因此在本 client 不會動，hotspot 點擊照常）。
3. **`sgr` 初值必須是 false。** 主機只開 1000 沒開 1006 時不可以送 SGR
   （`vtkbd.c:305` 只在 `csi_prefix == '<'` 認滑鼠）。同理 `handleDECRST(1006)` 是
   **停止回報**而不是退回 X10 —— X10 送給 PTT 是廢的。

### 仲裁規則（只有一條）

**`serverReport` 為真時，「我們自己發明的滑鼠語意」整組讓位；「真的是另一個東西」的
目標仍然優先。** 只碰兩個既有純函式（`resolveMouseGates` 的 `serverReport` 輸出、
`resolveMouseRegion` 的 `serverMouse` 早退），不散落條件式。

| 類別 | 例子 | serverReport 時 |
|---|---|---|
| 我們發明的滑鼠語意 | 點標題開文、左側退出帶、自訂指標、點擊範圍、滾輪翻頁、hover 底色 | **讓位** |
| 真的是另一個東西 | 連結／AID 連結／功能鍵按鈕（`<a>`）、內嵌預覽、**已選取的文字** | **仍然優先**（優先權表第 4-6 條） |
| 瀏覽器語意 | 中鍵貼上、返回導航（`backNav`）、原生右鍵選單 | **不受影響** |
| 虛擬視窗 | 列表好讀 buffer/frozen、文章好讀長頁 | **不回報**（見下） |

### 只在原生 24 列畫面回報（`App._serverMouseReportable()`）

條件是 `listRenderMode === 'native'` 且**不是**文章好讀的長頁。另兩種 render 分支畫的
都是我們自己組的虛擬視窗：列表好讀的列號是 buffer 索引不是螢幕列，文章好讀是一整條
長頁、列號會被 clamp ⇒ `clientToPos` 的輸出與 server 的真實 24 列**對不起來**，送出去
就是點錯格。與「列表好讀左鍵永不落到原生分支」同一條理由。

座標**唯一來源是 `App.clientToPos()`**，不得另寫幾何（見上方「座標契約」）。
送出**一律走 `view._send()`**，不得直接碰 `view.conn`（連線成功前是 `undefined`）。

### 原生行為怎麼保住

- **文字選取**：優先權表第 6 條（`getSelection().isCollapsed`）先擋；而且這條路
  **沒有新增任何 mousedown/mouseup/auxclick listener、沒有新增 preventDefault**。
  這是本設計最重要的節制 —— 沒有第二條事件路徑，就沒有東西會跟選取／雙擊選詞打架。
- **原生右鍵選單**：右鍵**完全不回報**，`context_menu_items.js` 零改動。
- **一次點擊送 press+release 兩段**：`io.c:262` 直接把 release 丟成 `KEY_INCOMPLETE`，
  server 不區分先後；拆到 mousedown/mouseup 會讓「拖曳選字」也送出 press。

### 明確不做（要改的話先讀上面的理由）

motion / drag 回報、中鍵與右鍵回報、水平滾輪（xterm 66/67）、DECRQM（`ESC[?2026$p`）
回覆、focus in/out（1004）、bracketed paste（2004）、X10（9）/ UTF-8（1005）/ urxvt（1015）
編碼。

已知取捨：PTT 的滑鼠 UI（指令列 hotspot 等）在好讀模式底下用不到（不回報）。要用的話選項是
「tracking 期間自動停用好讀」，目前不做。

## 測試

| 檔案 | 鎖什麼 |
|---|---|
| `tests/unit/mouse_regions.test.js` | 區域決策表逐格 + `clickableColStart`／列表起點逐選項／`pusherClickRange`（含文章 hover pointer 優先）+ 範圍不生效時整列可點 + `cursorCss` 括號平衡（含四顆邊緣指標）+ **邊緣翻頁區逐格**（邊界 col 63/64、row 12/13、主功能表不給、`edgePaging:false` 時逐格零回歸） |
| `tests/unit/mouse_edge_send.test.js` | 邊緣區的出口：四種動作都走 `sendNavKeyAsUser`、`view._send` 零 byte、列表好讀分支吃螢幕列號、**自家浮動按鈕不得觸發翻頁** |
| `tests/unit/mouse_geometry.test.js` | 帶子右緣 ↔ 可點區右緣往返（三組幾何）＋ `edgeBandRect` 的四邊 ↔ `rowFromClientY`／`colFromClientX` 往返 |
| `tests/unit/mouse_gating.test.js` | 總開關關掉 ⇒ 中鍵與滾輪也關；`edgePaging` 跟總開關與 `serverReport` 走、與 `mouseLeftClick` 互不牽連 |
| `tests/unit/mouse_report_encode.test.js` | SGR 編碼：button code（含 wheel 64/65 與 modifier bits）、1-based 與 clamp、press/release 字串 |
| `tests/unit/mouse_report_modes.test.js` | 主機宣告的模式狀態機：`sgr` 初值 false、`?1006l` 後停止回報、不相符的 DECRST 不清模式、9/1001/1005/1015 完全不收 |
| `tests/unit/mouse_report_parser.test.js` | `AnsiParser` 的 DECSET/DECRST 分派：只轉發 1000/1002/1003/1006、2026 走 sync update、跨 feed 切割 |
| `tests/unit/mouse_report_click_path.test.js` | 接線：只在原生 24 列回報、連結／預覽／有選取／列表好讀皆零 byte、`[data-pusher]` 不吃掉回報、座標真走 `clientToPos`、**不得碰 `view.conn.send`** |
| `tests/e2e/offline/mouse_report.offline.spec.js` | 端到端：主機宣告→點一下**恰好一對** SGR、座標對得上真實格線、關閉四連後停止、**選字與右鍵選單仍正常** |
| `tests/unit/cursor_highlight.test.js` | 底色決策表 + `lastMover` 仲裁（含鍵盤底色關／文章頁的回退）+ `highlightColStart` |
| `tests/unit/cursor_row_brighten.test.js` | 樣式層四種組合 + `color.css` 契約（提亮＝q(n+8)、**無 font-weight**、無 background、上班模式有自己一組） |
| `tests/unit/pref_schema_cursor_row.test.js` | 兩個樣式 pref 的預設值 + 既有使用者也拿得到新預設 |
| `tests/unit/cursor_highlight_fastpath.test.js` | 快路徑：多 class 搬家、空 cls 不噴 `InvalidCharacterError` |
| `tests/e2e/offline/cursor_row_brighten.offline.spec.js` | 真 CSS：提亮列的實際顏色＝q(n+8)、背景仍透明；切樣式即時生效 |
| `tests/unit/row_render.test.js` | 部分寬度底色的 DOM（包裝 span 的範圍／`data-pusher-col`／`-end`／`-date-end`） |
| `tests/unit/pusher_click_range_dom.test.js` | `App.pusherClickRangeOf`：合併塊逐行取內容結尾（行號用 y、點在內容右側空白也對）、預覽插槽 ⇒ null、塊內行距＝該行、推文之間 margin 空隙歸最近那列 |
| `tests/unit/comment_parse.test.js` | `contentCol`（推文內容起始欄） |
| `tests/unit/cursor_highlight_arbitration.test.js` | `applyCursorHighlight` 的來源判定：鍵盤搶得走、滑鼠拿得回、模式切換不算移動 |
| `tests/unit/list_hover_gating.test.js` | 列表 hover 的三個 gate、底色 vs pointer 條件不同、**邊緣區吃螢幕列號**（同一個序列列在上半／下半給不同動作） |
| `tests/unit/list_click_open.test.js` | 列表點擊的標題欄限制 |
| `tests/unit/pref_modal_mouse_tab.test.jsx` | 設定分頁的欄位、預設值、子項 disabled、選項值域 |
| `tests/unit/pref_schema_mouse.test.js` | 新 key 齊備、舊 key 已移除、殘值不復活 |
| `tests/unit/i18n_parity.test.js` | 兩語系 key 集合一致 |
| `tests/unit/footer_keys.test.js` | 功能鍵解析：單鍵可點／**複合鍵拆 atom（`tokenizeKeyGroup` 的全有全無清單）**／具名鍵 byte／**DBCS 欄位換算**／`functionKeyRows` |
| `tests/unit/screen_fnkeys_render.test.js` | `a.fnKey` 的屬性、`onClick`、與部分底色共存、沒給 `fnKeys` 時 DOM 逐字不變 |
| `tests/unit/function_key_click_plan.test.js` | 文章好讀先進 functionMode／`←` 走 stopEasyReading |
| `tests/unit/list_function_key.test.js` | 列表好讀的 `onFunctionKey` / `onMouseExitClick`（白名單走 reducer、其餘 passthrough、忙碌時給提示） |
| `tests/unit/screen_dirty_rows.test.js` | 切 pref 後按鈕真的出現／消失（`annotationsKey` 的回歸鎖，兩條分支各一） |
| `tests/unit/mouse_dblclick_skip.test.js` | 第二次 mousedown 不得 `preventDefault`（雙擊選字） |
| `tests/unit/fixtures/screen_golden/list_native_fnkeys.html`／`article_footer_fnkeys.html` | 整列 DOM 快照（含複合組拆成的相鄰多顆 `a.fnKey`） |
| `tests/e2e/offline/mouse.offline.spec.js` | 提示帶／pointer-events／像素對齊／優先權／總開關／推文列可點區（預設內容起訖：左退出／右翻頁／內容 pointer＋高亮；推文者起＋時間止）／列表左側退出帶／**邊緣翻頁區**（原生送真按鍵、好讀是捲動且 0 byte、功能鍵按鈕仍贏、pref 關掉零回歸、拖捲軸不翻頁） |
| `tests/e2e/offline/function_keys.offline.spec.js` | 三條 render 分支各自都接上了、點了真的送鍵、切 pref 立即生效、**`(X%)` 逐鍵送不同鍵＋括號不可點（D3）** |
| `tests/unit/screen_dismiss.test.js` | 關框判斷：三種指紋／輸入欄優先／`pageState 5` 第二來源不得誤判／游標列不算空白處 |
| `tests/unit/screen_dismiss_click.test.js` | `App.mouse_click` 的接線：現算而非讀 `mouseAction`、gate、buffer/frozen 不直送、連結優先 |
| `tests/unit/fnkeys_input_field_gate.test.js` | 輸入欄開著時兩處 render 分支都不畫按鈕（靜態掃描） |
| `tests/e2e/offline/screen_dismiss.offline.spec.js` | 合成畫面：三種框各送對的 byte、沒有框時 0 byte、D2、pref gate、`[y/N]` 上不出現按鈕 |
| `tests/e2e/offline/selection.offline.spec.js` | 雙擊選詞／三擊選行（**必須跑 offline-firefox**） |
| `tests/unit/swipe_gesture.test.js` | 手勢辨識的六條不變量（對角線／閾值／慣性只一次／方向翻轉／`deltaMode`／`timeStamp` 0） |
| `tests/unit/nav_key_gate.test.js` | 送鍵守門：pageState 範圍／輸入框／modal／未連線 |
| `tests/unit/history_back_guard.test.js` | sentinel：先 activation 才疊、popstate 補回＋送鍵、pref 關閉不疊、連按兩次離站 |
| `tests/unit/term_view_send_key_as_user.test.js` | 合成事件三條硬規則（`cancelable`／上游接手不重送／列表好讀走 `ListSession`） |
| `tests/unit/wheel_horizontal.test.js` | **水平 wheel 不得翻頁**的回歸鎖 ＋ 手勢入口的 pref 獨立性 |
| `tests/e2e/offline/swipe_back.offline.spec.js` | 真 wheel 事件只送一次 `←`、真 History API 上 `goBack()` 被吃掉且沒離站 |
| `tests/e2e/offline/easy-reading-list.offline.spec.js` | 列表好讀的底色左緣＝列表起點（預設作者、改標題即時跟上） |
| `tests/e2e/offline/wheel_stuck_button.offline.spec.js` | 按鍵旗標卡死的三條路徑 |
