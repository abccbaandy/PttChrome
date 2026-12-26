# 段落接合（`article_paragraphs.js`）

動 `src/js/article_paragraphs.js`、`.articleParagraph`、或想在別處用「這兩列是不是同一段」之前先讀。

PTT 一列最多顯示 78 格，長段落在畫面上被切成好幾列。手機換行版面每列又折成一長一短，像被剪碎。開關
`mobileJoinParagraphs`（預設開）把同一段的列接起來，照螢幕寬度排。電腦版不接（80 欄本來就排得滿）。

**原則：拿不準就不接。** 接錯會毀掉表格和圖，沒接只是跟原本一樣。

## 什麼時候接

`rowsJoin(上一列, 下一列)`：上一列的寬度＋下一列第一個字（英文算整個單字）超過 77 格 ⇒ 是放不下才換行的。

列會斷在這裡有兩種來源：檔案裡一行太長，pmore 逐字元硬折（`pmore.c#mf_display`）；Markdown 文章由
`service/mdansi/mdansi.go` 事先照字折成 78 格。編輯器自己的上限是 511（`WRAPMARGIN`），無關。

作者剛好寫滿才按 Enter 的分不出來，會被接起來。

## 不接

- 檔頭 4 列、簽名檔分隔 `--` 之後、空列。
- 推文、`※` 系統列、引言（`:`、`>`，含 pmore 折下來沒有 `: ` 的續行）。
- 上一列像表格：兩處以上的連續空白或數字欄。
- 上一列以網址結尾、下一列以網址開頭；上一列裡有任何連結（預覽圖要放在那一列下面）。
- 分隔線（`=-_─━` 連續 8 個）、框線、方塊字、有底色（含反白）、閃爍。
- 下一列行首有空白（半形或全形），或是條列（`2.`、`2)`、`(2)`、`二、`、`•‧◦*●○■◆◇-+` 加空白）。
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

「選取文字」頁列的是原本的每一列，不接。

守護：unit `article_paragraphs.test.js`（規則、逐頁累積）、`article_paragraphs_render.test.js`（真版面）、
offline e2e `mobile_hang_indent`「段落接回一段」。
