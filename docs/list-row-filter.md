# 文章列表的黑名單判準（`list_row_filter.js`）

從文章列表挑文章、或把文章列給人／agent 看的功能，判斷「這一列使用者看不看得到」一律呼叫 `src/js/list_row_filter.js`，不准自己比對 `blacklist`／`titleBlacklist`。原因：每個功能各寫一份比對，漏寫一份就會把列表上已經藏起來的文章又拿出來（「下一篇」卡片就出過這個錯：只跳過刪除文，沒套黑名單）。

## 兩層

| 函式 | 判什麼 | 用在 |
|---|---|---|
| `blacklistHit(text, set, keywords)` | 作者 id 完全相同（不分大小寫）→ `{by:'author'}`；標題含關鍵字（子字串）→ `{by:'title', keyword}`；作者先比 | 原生列表的「（本文已被黑名單）」提示列（`screen_annotations`）、雙欄閱讀左欄、agent 列文章 |
| `isHiddenListText(text, set, keywords)` | 列表形的列，而且是刪除文／站方隱藏的文章（開不了），或命中 `blacklistHit` | 列表好讀藏列（`list_session#visibleListIndices`）、下一篇卡片、跳到第一篇未讀 |
| `hiddenReason(...)` | 同上，回傳原因 `deleted`／`locked`／`author`／`title` | 錄製檔 log |

- 輸入是一整列的純文字（`rowToText`／`getRowText`）。快照類資料（`split_reader#listPageOf` 的條目、`agent_parse#listEntriesFromScreen`）都帶 `text` 欄位；黑名單本身不存，用到的時候才讀 `listFilterOf(view)`，因為使用者隨時可能改名單。
- **開不了的列只有兩種**（`comment_parse#isUnopenableListRow`，按 ⏎ 是 `read_post` → READ_SKIP，畫面不動）：刪除文（作者欄 `-`），與站方隱藏的文章（^E，`isLockedListRow`，原因仍叫 `locked`）。隱藏文的推文欄固定 `--`，記號是「隱」＋標題「[已隱藏]」（pttbbs d299e1e 起）或「鎖」＋原標題（之前），連署文是 `ˇ`；新舊都認。
- **長得像、但開得了，不藏**：板主鎖定（m+L，不能推文）在列表上只有標記欄是 `!`，記號與推文數照常；使用者在 PTT 封鎖的作者推文欄也是 `--`，標題換成「[已封鎖]」，記號空白（58307d9～d299e1e 之間是「鎖」），用標題分辨。同一篇又被封鎖又被隱藏時畫面跟單純封鎖一樣 ⇒ 當開得了（寧可開文逾時一次，也不藏掉開得了的文章）。
- 「[已封鎖]」「[已隱藏]」不是真標題 ⇒ 不拿來比同主題（`isMaskedListSubject`：同主題上下篇、最後讀過的主題標色）。
- 不是列表形的列（表頭、說明列、從列表叫出的整頁畫面）一律看得到，見 `comment_parse#isListShapedRow`。

## 各功能被擋住的列怎麼處理

| 功能 | 處理 |
|---|---|
| 列表好讀 | 不顯示（刪除文、站方隱藏的文章一起） |
| 原生列表 | 換成「（本文已被黑名單）」提示列；刪除文照 PTT 原樣顯示 |
| 下一篇卡片 | 跳過，繼續看下一號；後面還沒看過的列 ⇒ 卡片不出現 |
| 雙欄閱讀左欄 | 不列；正在讀的那篇就算命中也留著；刪除文照舊列出但不能點 |
| 跳到第一篇未讀 | 當作中性（不算未讀，也不算進「連續已讀」的篇數），所以不會跳到看不到的那篇 |
| agent `ptt_list_articles` | 不回傳；置底文的 `index` 與 `nextBefore` 照畫面算（`ptt_read_article` 照畫面位置找文章） |

## 加入黑名單、加入或取消關注後的「復原」

右鍵／長按（或名片上的鈕）加入作者或標題的黑名單、關注名單（`ContextMenu#quickAddBlacklist`）、取消關注（`quickRemoveFollow`）之後跳一張小卡（`js/blacklist_undo.js`、`components/BlacklistUndo`，外殼 `components/UndoCard` 與清空水球收件匣共用），10 秒內可以復原。

- 復原在**目前**的名單上增減那一行（`comment_parse#removeBlacklistEntry`；取消關注是反方向，`restoreBlacklistEntry` 放回原本的鄰居旁邊）再走同一條存檔管線，不寫回先前的舊名單：這 10 秒內設定頁、別的分頁、雲端同步的改動要留著。
- 連續加好幾筆時卡片換成最新那筆。從名片加關注時畫面上沒有別的東西會變，這張卡是唯一的回應。只改本機顯示，不送鍵。
- 讀文章時名單變了，上面的推文會整則消失或回來 ⇒ `term_view.setBlacklist` 讓視窗頂端那一列留在原位（那一列自己被藏就往後找）。

## 關注名單（反向黑名單）

pref `followList`（作者 id，一行一個）／`followTitleList`（標題關鍵字）／`enableFollowList`（總開關，預設開，名單預設空）。判準是 `followHit`，跟 `blacklistHit` 同一套。**只改顯示，不送任何鍵、不影響任何挑文章的功能**。

- 文章列表：命中的列帶 `data-list-followed`（格線列與手機卡片都帶），`main.css` 在左緣畫一條色條。**黑名單優先**：被黑名單擋掉的列在 `screen_annotations` 已經先 `continue`，不會被標成關注；刪除列不標。
- 推文：關注的人的 id 格包 `commentByFollow`（`comment_parse#markAuthorId`，`authorIdKind: 'follow'`）。優先序「我」＞原PO＞關注，跟黑名單同時中 ⇒ 照黑名單藏起來。
- 只看該列自己的文字 ⇒ 逐列獨立，`annotationsAreRowIndependent` 不用改；名單本身進 `annotationsKey`。開關關掉時 `term_view` 給 `null`。
- 右鍵「加入關注」跟「加入作者黑名單」同一個目標，走同一條存檔管線（`quickAddBlacklist(pttchrome, "followList", …)`）；已在名單 ⇒ 同一個位置改給「取消關注」。
- 右鍵「關注這個標題」跟「加入標題黑名單」同一個目標與小視窗（預填也去掉類型記號），存到 `followTitleList`；已因某個關鍵字被關注 ⇒ 改給「取消關注標題「X」」。X 由 `list_row_filter#titleKeywordHit` 算，跟上色是同一個比對，多個都中時是名單上先列的。
- 選單上的帳號與加進名單的那一行照畫面上的大小寫（`context_menu_items#displayUserId`；`data-pusher`／`data-list-author` 是比對用的小寫）。
- 守護：`tests/unit/follow_list.test.js`。

## 只看關注（P36）

列表好讀的文章列表右上角一顆切換鈕「★ 只看關注」（`follow_only.js`＋`components/FollowOnly`；手機在工具列「更多」）。開著時列表只留命中關注名單的列，其他列收起。

- **判準**：`list_row_filter#isFollowOnlyHidden`＝列表形的列、沒命中 `followHit` ⇒ 藏。表頭、說明列這類不是列表形的列一律留著。黑名單照擋（兩者是「或」）。
- **藏列跟黑名單同一條**（`docs/easy-reading-list.md` 不變量 10）：`list_session#visibleListIndices`／`isHiddenListRow` 與 `screen_annotations` 的 `listEasyReading` 分支都多吃一個 `followOnly`；evict 的 `isHidden` 回呼也帶。開關 `listFollowOnly` 進 `annotationsKey`。
- **只在列表好讀**：原生 24 列格線收不起列 ⇒ 鈕不出現、也不生效（原生鏡像那條 render 不帶 `listEasyReading`）。看板列表、文章裡都不出現。
- **切換本身不送鍵**；收起後不夠看時照列表好讀原本的規則補頁（藏掉的列不算進「補到夠看」的列數，有頁數上限，跟黑名單命中率高的板一樣）⇒ 只會有補頁腿，不會開文、跳號、游標同步。e2e 斷言的就是這點。
- 整段都被收起時鈕上寫「這一段沒有」（`visibleRowCount() === 0`），不會只剩一片空白卻不知道為什麼。
- 狀態只存本機（localStorage `pttchrome.followOnly`），不同步；功能開關 pref `enableFollowOnly`（預設開）。名單空的或 `enableFollowList` 關著 ⇒ 不出現。
- 守護：`tests/unit/follow_only.test.js`（判準、兩處藏列同一份、出現條件）、`tests/e2e/offline/follow_only.offline.spec.js`、`mobile_follow_only.offline.spec.js`。

## 一列都不剩（`list_hidden.js`）

列表好讀把黑名單的列整列收掉：抓到的這一段剛好全是他們的，就只剩一片空白 ⇒ 浮出「這一頁的文章都被黑名單藏起來了」與「看黑名單設定」（打開設定、停在作者黑名單）。

- 補頁途中常常只是還沒補到看得見的 ⇒ 空了 0.4 秒還是空的才說；只看已經抓到的列，不送鍵。
- 開著「只看關注」時由那一顆鈕寫「這一段沒有」；全是刪除的文章不算黑名單藏的，不說。

## 錄製檔

- `list.filter {authors, titleKeywords}`：錄製開始時記一筆，之後改黑名單設定再記一筆（`App.onPrefChange`）。作者 id 不遮蔽：錄製檔本來就含整個列表畫面上的作者 id；`meta.warning` 有註明這點。
- `nextArticle.pick {current, next, skipped:[{num, why}]}`：卡片挑了哪一篇、跳過哪些、為什麼跳過；同一次錄製裡結果沒變就不重記。

## 守護

- 一列都不剩的說明：`tests/unit/list_hidden.test.jsx`（什麼時候說），手機點得到在 `mobile_follow_only.offline.spec.js`。
- `tests/unit/list_row_filter.test.js`：各層判準，以及 `visibleListIndices` 用的是同一份。
- `tests/unit/list_row_filter_usage.test.js`（靜態掃描）：只有 `list_row_filter.js`／`comment_parse.js` 能拿東西比對黑名單；解析文章列表條目（`parseListEntry`／`listEntriesFromScreen`／`listPageOf`）的模組必須 import 本模組，否則要列進 `EXEMPT` 並寫理由（目前有 `aid_navigation`：它只用來辨認畫面；`home_dashboard`：只讀最新一篇的已讀標記來鏡像 PTT 的看板未讀旗標。兩者都不挑文章給人看）。
- 各功能的行為測試在 `next_article.test.js`、`split_reader.test.js`、`unread_jump.test.js`、`agent_tools.test.js`、`debug_recorder.test.js`。
