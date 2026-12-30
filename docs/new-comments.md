# 新推文標記（`new_comments.js`）

動 `new_comments.js`、`screen_annotations.applyNewCommentsMark`、`.newCommentsStart` 的 CSS 前先讀。

## 是什麼

重開讀過的文章時，上次讀完之後才出現的第一則推文上緣畫一條中性灰細線，右邊一行小字「以下是新推文」；浮動工具面板（右下「⋯」）多一顆「跳到新推文」，點了只捲好讀的視口。開關 `markNewComments`（預設開；一個 byte 都不送 ⇒ 不在安全模式名單內）。

## 規則

- **一個 byte 都不送**：推文數取自好讀累積頁（`buf.pageLines`）；文章身分＝看板＋AID（`aid_navigation.findLocalPostAid`，只讀文末的網址列，不按 `Q`）。紀錄在 localStorage `pttchrome.newComments.v1`（`{ "<板小寫>/<AID>": [推文數, 時間] }`，最多 `NEW_COMMENTS_LIMIT` 篇，超過丟最久的），不寫 prefs、不上雲。
- **只在好讀讀到文末才記**（`easyReadingReachedPageEnd`、非 functionMode、非反向讀取）：沒讀完不算看過。記下的是這一刻的推文數；一則都沒有也記 0（剛發的文章幾乎都是，不記的話之後的第一則標不出來），但網址列後面有認不得的字、或以前數到過 ⇒ 不記；這一次閱讀的標線照舊標在開文時讀到的位置（`_seen` 整段閱讀期間不變）。
- **推文的數法＝樓層的數法**：`CommentScanner` 用 `comment_parse.FloorCounter`（BePTT 演算法），只算過了「※ 發信站／文章網址」那一列（列首就是「※ 」；留言內容裡貼的不算）之後的推文 ⇒ 內文裡的假推文不算，記的與找的對得上。新留言系統（issue 578，CONFIG_NEST）的留言自帶樓號（`comment_parse.parseModernCommentHeader`）：數法改成 meta 列之後**看過的最大樓號**、第 k 樓＝樓號 k 的標頭列（續行不算；那一樓的標頭沒認出來就往後找第一個看得到的）。經典醒目主題的原PO 標頭列沒有 id，掃描時帶原PO（`view._articleAuthor`）才認得。
- **反向讀取（End）**：新頁插在中間、列號會位移 ⇒ 掃描作廢、不標不記，接合完成後從頭重掃。
- **標註層**：term_view 只在畫好讀累積頁（`stableRows` 且 `lines === buf.pageLines`）時呼叫 `newComments.rowFor(lines)`，結果放 `enhance.newCommentsRow`（進 `annotationsKey`，一篇文章從 null 翻成某一列最多一次 ⇒ 那一幀全量重算）。`applyNewCommentsMark` 只寫 `result[row]`：被合併進同作者推文塊的列標在塊的第一列；黑名單藏起來的列往後找第一則看得到的。之後前沿快路徑沿用的前綴是已經標好的物件，前沿之後每幀重標 ⇒ `annotationFrontier`／`annotationsAreRowIndependent` 不必改。
- **渲染**：`row.js`／`comment_card.js` 在那一列加 class `newCommentsStart` 與 `data-new-comments`（小字，i18n `new_comments_divider`）；CSS 用列的 `margin-top` 留空、`::before` 畫線＋小字（不會被選取／複製）。golden 快照不受影響（沒有標的列輸出不變）。
- **設計**：中性灰，不用彩色（推文區已經有原PO藍、自己綠、樓層黃，L 要求推文區不要花花綠綠）。小字要看得清：字級 ≥ 列字的 0.7、淺灰對黑底對比 ≥7:1、整行落在列的 `margin-top` 留白裡。推文間距（`.commentSpacing`）的 `margin-top` 選擇器比較具體，`.newCommentsStart` 要有一條同等具體的選擇器壓過它，否則留白被蓋回 0.55em、小字疊到上一列（offline e2e 守）。

## 列表的 +N（pref `listNewPushCount`，預設開）

讀完過的文章，在文章列表上推文數旁多一個小框「+N」。一樣一個 byte 都不送，不在安全模式名單內。

- **新留言系統**（issue 578）：列表的數字有兩種，看表頭「編號」後面那一欄的名字（`bbs.c#readtitle`，`modernListNumber`）：空白＝**留言數**（沒開評分的看板，或使用者自己切成留言數列表），寫「推」＝評分（推－噓，跟留言無關）⇒ 不畫，認不出表頭也不畫。留言數就是最後一樓的樓號（刪掉的也算）⇒ N＝列表的數字 − 讀完時記的樓號，換系統前記的紀錄（第一個欄位本來就是樓數）照樣能用；併進上一則的留言不加樓號，不算新的一則。新系統的文章讀完時推噓分記 `null`，舊系統的列表不會拿它比。是不是新系統看底列：「(X)留言」／「(X)推文」（`modernListFooter`），舊系統的表頭也是空白所以不能只看表頭；底列被提問蓋住時沿用上一次的判斷，這次執行看過新留言系統的文章也算新系統。

- **列表的推文數不是推文則數**：pttbbs `post.c` 改 `.DIR` 的 recommend 是推 +1、噓 -1、→ 不變（上下限 ±100）；`bbs.c#readdoent` 只在 1～99 畫數字，100 以上「爆」，0 與 -1～-10 畫空白，更低是「X…」。所以讀完時另外記下這篇的**推噓分**（`CommentScanner.score`，跟樓層同一個數法，只算 meta 列之後的），N＝列表的數字 − 讀完時的分數，> 0 才顯示。列表上是爆／空白／X／鎖文 ⇒ 不顯示（不精確）。
- **列表沒有 AID**：紀錄多存作者（檔頭，小寫）＋主題（`long_push_anchor.subjectKey`，去掉 Re:／Fw:），列表那一列用 `listRowIdentity` 比（標題被截成 … 也認），同一板裡對到**剛好一筆**才算；同作者同主題讀過好幾篇、轉錄文（檔頭是原作者）、改過標題的文章都對不上 ⇒ 不顯示。舊格式紀錄（只有推文數）不參與。
- **發文日期當第二要素**：作者＋主題（剝掉 Re:）在同一人同一串的原文／回文之間一樣，只讀過其中一篇時，另一篇會被當成讀過那篇、冒出假的 +N。紀錄另存發文日期（`postDateOfAid`：AID 的時間戳＝`.DIR` date 欄的來源，`fhdr_stamp.c` 取檔名與 `fhdr_set_date` 用同一個 dtime；格式 `cmbbs.h#fhdr_set_date_tm` 的 `%2d/%02d`、台灣時間），列表日期欄不同 ⇒ 不是同一篇。同一天同一串的兩篇仍分不出（逐列獨立，看不到同頁別列）。沒有日期的舊紀錄照舊只比身分，重讀一次就補上。
- **紀錄共用**：`markNewComments` 或 `listNewPushCount` 任一個開著就在讀完時記。
- **已知誤差**：板主刪推文、作者編輯掉推文時，文章裡數到的分數比 `.DIR` 少，那篇會一直多出幾分。只會多標、不會送鍵。
- **首頁共用**：`pageNewPushesOf(看板, 作者)` 給首頁「我發過的文章」在 settle 時問一整頁（`my-posts.md`「有新推文 +N」），比對與數字都跟這裡同一套，回傳帶紀錄的 key。
- **標註層**：term_view 在文章列表（pageState 2）問 `newComments.listBadge(看板)`，得到 `{ key, fn }`：`listNewPushKey` 進 `annotationsKey`（紀錄原文或看板一變就換，列表好讀走 `rowIdentityStable`，不進 key 的話讀完回列表節點會被原封沿用），`listNewPushFor` 逐列查表放進 `listNewPush`（只看該列自己的文字 ⇒ 逐列獨立）。
- **渲染**：原生／桌機列（`row.js`）80 欄格線沒有空位 ⇒ 只在最後 5 格是空白時，把徽章掛在 bbsline 的最後、`position: absolute` 用 static position（第 80 格之後）再往左平移自己的寬，不佔格線、不撐寬；那一列要是定位的（`.listNewPushLine`），不然捲動過的列表上徽章不跟著捲、跑到畫面外；標題寫到最後幾格就不畫。手機卡片（`list_card.js`）放在標題行最前面。字一律在 `data-new-push`＋`::after`，不會被選取／複製；沒有 +N 的列輸出不變（golden 不受影響）。

## 點「+N」跳到新推文（P48）

點徽章＝開這篇並捲到「以下是新推文」那一列；點列的其他地方照舊從開頭讀。一樣一個 byte 都不送，開關就是 `listNewPushCount`（徽章不畫就點不到）。

- **開文不另寫**：`App._noteListOpenClick` 在列表好讀**會收下這一下**（文章列表 session、state active、renderMode buffer）時才呼叫 `newComments.noteListClick(target)`：target 在 `.listNewPush` 裡 ⇒ `armJumpOnOpen`，否則取消上一次還沒用掉的。交易中被吞掉的那一下一律取消（不然會跳到交易自己開的那篇）。原生列表（列表好讀關）點徽章只開文、不跳。
- **何時捲**（`nextJumpStep`，在 `screenSettled` 推進）：下一篇文章出現（`_articleInstanceId` 換了、在好讀文章畫面）才綁定，10 秒內沒開成就作廢；綁定後掃描找到第一則新推文那一列就 `easyReading.scrollToArticleRow`（那一列還沒畫進 DOM ⇒ 下一次 settle 再試），讀到文末還沒有就作廢。綁定與跳在同一次 settle 裡接著判（好讀可能一口氣載完）。
- **不搶視口**：綁定後使用者自己捲了（超過兩列）、按了任何非修飾鍵（`term_view.onKeyDown`）、換了文章、離開文章 ⇒ 作廢。
- **點得到**：桌機列的徽章原本 `pointer-events: none`，現在要收點擊（以 click 的 target 認）；它只疊在列尾的留白上，不擋任何字。手機卡片的標題行會裁切 overflow，可點範圍擴不出列高（徽章本身已是整個列高）。

## 從首頁「我發過的文章」打開

`recent_articles.open(entry, { fromNew: true })`：跟「接著讀」一樣先等跳文落地、確認是這一篇，才呼叫 `startFromNew`（這時已經在那篇裡，直接綁定），之後跟點徽章走同一條 `_advanceJump`，作廢條件也一樣。

- 開關是 `markNewComments`（關掉就沒有那條線可停）；沒讀完過的不接手。
- **有幾則**＝文末的推文數 − 開文時讀到的「上次看到幾則」。長文常常先看到第一則新的、還沒載到文末，所以先捲過去，讀到文末再補數字（`_advanceCount`）。
- 沒有新的（讀到文末才知道）才套用「接著讀」；使用者先動了就兩個都不做。

## 測試

新留言系統的「+N」另有測試站的 `list_new_comments.spec.js`（真的 mbbsd 的表頭與留言數）。unit：`list_new_push.test.js`（推噓分、列表數字的精確值、比對規則、紀錄格式、listBadge 的 key 與 pref）、`list_new_push_render.test.js`（真瀏覽器：列尾疊放不撐寬、放不下不畫、卡片位置）、`new_comments.test.js`（數法、紀錄存讀與上限、讀完才記、重開找列、換文章、反向讀取、functionMode、pref 關、`applyNewCommentsMark` 的標法、`annotationsKey`）。offline e2e：`new_comments.offline.spec.js`（stock-huang：第一次不標且讀完記下 49；預存 40 ⇒ 第 41 則上緣有線且不蓋上一列、跳到新推文只捲視口不送鍵；從列表點 +N 開文 ⇒ 自己捲過去；沒有新推文不標）、`mobile_list_cards`（真 tap 徽章 ⇒ 開那一篇並記下要跳）。點徽章的決策表在 `new_comments_jump.test.js`，點得到在 `list_new_push_render.test.js`。
