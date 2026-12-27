# 段落接合（`article_paragraphs.js`、`comment_paragraphs.js`）

動 `src/js/article_paragraphs.js`、`src/js/comment_paragraphs.js`、`.articleParagraph`、或想在別處用「這兩列是不是同一段」之前先讀。

PTT 一列最多顯示 78 格，長段落在畫面上被切成好幾列。手機換行版面每列又折成一長一短，像被剪碎。開關
`mobileJoinParagraphs`（預設開）把同一段的列接起來，照螢幕寬度排。電腦版畫面不接（80 欄本來就排得滿），
只有複製時接（見「複製」）。

**原則：拿不準就不接。** 接錯會毀掉表格和圖，沒接只是跟原本一樣。

## 什麼時候接

`rowsJoin(上一列, 下一列)`：上一列的寬度＋下一列第一個字（英文算整個單字）超過 77 格 ⇒ 是放不下才換行的。

列會斷在這裡有兩種來源：檔案裡一行太長，pmore 逐字元硬折（`pmore.c#mf_display`）；Markdown 文章由
`service/mdansi/mdansi.go` 事先照字折成 78 格。編輯器自己的上限是 511（`WRAPMARGIN`），無關。

作者剛好寫滿才按 Enter 的分不出來，會被接起來。

## 不接

- 檔頭 4 列、簽名檔分隔 `--` 之後、空列。
- 推文（新格式的長留言另有規則，見「留言」）、`※` 系統列、引言（`:`、`>`，含 pmore 折下來沒有 `: ` 的續行）。
- 上一列像表格：兩處以上的連續空白或數字欄。
- 上一列以網址結尾、下一列以網址開頭；上一列裡有任何連結（預覽圖要放在那一列下面）。
- 分隔線（`=-_─━` 連續 8 個）、框線、方塊字、有底色（含反白）、閃爍。
- 下一列行首有空白（半形或全形），或是條列（`2.`、`2)`、`(2)`、`二、`、`•‧◦*●○■◆◇-+` 加空白）。
- 上一列列尾是 pmore 亮白的 `>`（使用者切成「截斷」，後面的字沒顯示）。
- 圖文並排用掉的列、收起的引言、反向讀取（End）接合完成之前。

字有顏色照接，顏色保留。

## 接合處的空白

`paragraphKeeps` 決定每一列畫幾格。列尾補滿 80 欄的空白不畫；中文直接相連；兩邊都是英文／數字時：

- 上一列不到 78 格 ⇒ 折在空白的地方，留一格。
- 剛好 78 格 ⇒ pmore 硬切在單字中間，不留。例外：同一段有任何一列不到 77 格，就是照字折的（硬折的列一定寫到
  77 格以上），留一格。
- pmore 的折行符號（列尾亮白的 `\`，`MFDISP_WRAP_INDICATOR`）不是文章的字，接起來時不畫。

## 畫法

- 標註（`screen_annotations.computeAnnotations` 最後一步）：段落第一列 `paragraph`＝每列畫幾格，其餘列
  `mergedIntoParagraph`。跨列 ⇒ 前沿由 `paragraphFrontier` 退到段首；`scanRows` 每頁只算新的列。
- `render/screen.js` 一段一個 `div.articleParagraph`（一段不會被長頁分塊切開），裡面**每一列照舊是自己的 bbsrow**，
  `srow`／`data-row` 與欄位都不變，由 CSS 排成行內。閱讀位置、跳到某列、選取反查照列找節點，所以不必改。
  `ScreenController.rowNode` 對段落中間的列回 null（同合併推文），導覽軸取段落的頂端。
- 手機找字（`article_find.scanMatches`）把一段當一個字串，跨過接合處也找得到。
- 出錯 ⇒ 那一幀一列一列照原樣畫（`runIsolated('articleParagraphs')`）。

## 留言（`comment_paragraphs.js`）

新留言系統一則最多 15 行，伺服器每 60 格切一次（`bof/service/nest/model/commenttext.go#WrapComment`，不看單字、不丟字）。
同一個開關，只在新格式留言排成卡片時（`mobileModernCommentCards`）有作用。四種留言樣式同一套規則。

`commentRowsJoin(上一列, 下一列)`，兩列要是同一則、下一列認得出是續行：

- 上一列＋下一列第一個字超過 60 格 ⇒ 接。
- 剛好 60 格、接縫有一邊是半形字 ⇒ 接，補一格空白（切在空白上，那一格在畫面上看不到）。
- 下一列是條列、`>>樓號`、全形空白開頭，或其中一列有分隔線 ⇒ 不接。

代價（分不出來的）：作者剛好寫滿 60 格（有半形字時 58～59 格也算）又自己換行，會被接起來；切在空白上而下一個字是全形時，
少一格空白。經典醒目的原 PO 第二行起跟內文長得一樣，認不出是留言 ⇒ 不接。

標註是第一列 `commentParagraph`＝幾列、其餘 `mergedIntoParagraph`、列尾補空白 `joinSpace`；最後一列可能再接下去，前沿由
`commentParagraphFrontier` 退回。畫法同上，外層多一個 `.commentParagraph`（分隔線、底色、色條畫在它上面）。
長按「複製推文」給整則，自己換行的地方照樣換行（`comment_card.modernCommentText`，關掉開關也是整則）。

End 往回讀接合的那一幀才一次接好：讀者停在文末時由 `bottom_stick` 貼底，捲到別處時由 `_restoreRowAnchor` 對回原列。
`requestAnimationFrame` 裡會量到離底幾百 px，那是貼底（ResizeObserver）之前、沒有畫出來的值，要用
`helpers/layout.js#installPaintedFrameProbe` 量。

### 同一個人連續幾則

pref `mergeSameAuthorComments`（跟舊格式同一顆）。`comment_merge.applyModernSameAuthor` 在標頭列標 `modernFollow`，卡片不再畫帳號那一行、
也沒有分隔線，改在內容第一行右邊寫「#樓號 時:分」（隔天寫日期；`mergedCommentEachTime` 關掉就只有樓號）。
每則仍是自己的列（`data-pusher-floor` 照舊），所以複製、回覆樓號、跳樓都以一則為單位；長按樓號那一塊等於長按標頭。
藏起來的黑名單當作不存在；推文篩選中不合併；「新推文」分隔線那一則照樣寫帳號。只有手機卡片，電腦版畫面照 PTT。
經典醒目的原 PO 留言有好幾行時，第二行起認不出是留言 ⇒ 跟他的下一則不算連續。

## 選取文字頁

`select_text_page.pageTextLines` 照上一幀的標註把一段併成一行（`row`＝第一列、`starts`＝每一列從第幾個字開始），
所以跟著 `mobileJoinParagraphs`。長按開頁捲到那一列在段落裡的位置，不是段首。

長留言用 `comment_paragraphs.commentParagraphSpans`：續行前面的縮排或帳號不放，第一列右邊的時間與樓號移到這一行最後
（夾在句子中間就選不出完整的一句）。複製同一套。

## 複製（`render/copy_paragraphs.js`）

pref `copyJoinParagraphs`（預設開）：畫面不變，複製出來的字同一段中間不帶換行。

- 兩個入口都經過 `joinCopiedParagraphs`，結果一樣：`screen_chunk.readSelectionText`（Ctrl+C、右鍵「複製」、選取即複製、
  手機工具列、快速搜尋）與 `quote_fold.systemCopyText`（瀏覽器選單與系統選字列的 `copy` 事件；電腦版沒有東西要接就照原生）。
- 把 `Selection.toString()` 的每一行對回畫面的列（`container.__copyRows` 給上一幀的 lines 與標註），連續兩行都對得上、
  而且標註說是同一段，才拿掉中間的換行。頭尾兩行可以只選到一部分。對不上、出錯 ⇒ 原樣。
- 長留言也接，電腦版的畫面沒接、標註是複製當下才算的（`markedRows`）。手機關掉 `mobileJoinParagraphs` 時留言是卡片，
  選到的字跟畫面的列對不上 ⇒ 一列一行；長按「複製推文」不受影響。
- 有作用的畫面：好讀長頁、存到本機的唯讀頁、原生 24 列的文章（認 pmore 狀態列；跨頁的段落只接得到這一頁）。
  列表、選單、編輯器不動。
- 「複製（包含 ANSI 顏色）」不接：那是要貼回 PTT 的。
- 手機好讀文章的段落在畫面上已經接好，這裡自然沒有東西可接；關掉 `mobileJoinParagraphs` 時才由這裡接。

守護：unit `article_paragraphs.test.js`（規則、逐頁累積）、`article_paragraphs_render.test.js`（真版面）、
offline e2e `mobile_hang_indent`「段落接回一段」「長留言接回一段」。留言：unit `comment_paragraphs.test.js`、
`article_paragraphs_render.test.js`「留言」（四種樣式），測試站 `comments_read.spec.js`（四種樣式，跟種子原文比）。複製：unit `copy_paragraphs.test.js`、offline e2e `selection`（含 Firefox）。
