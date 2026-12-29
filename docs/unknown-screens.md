# 認不出的畫面會留一份

動 `src/js/unknown_screens.js`、`src/components/ContextMenu/UnknownScreensList.jsx` 前先讀。
pref `enableUnknownScreens`（預設開，設定 → 關於 → 除錯）。

PTT 改版後留言換了樣子，我們認不出來就照原樣顯示：不會送錯鍵，但樓號、黑名單、只看原PO 會安靜地沒作用，
使用者要自己發現、重現、存檔。這裡在當下就把那一頁記在這台裝置，之後從設定存成檔案附在回報裡。

## 什麼時候記

每次畫面停下來看一次 PTT 剛畫完的那一頁（`buf.lines`，好讀累積頁也是看這一頁），全部成立才記：

- 在文章裡，而且檔頭有看板名稱。信件沒有看板 ⇒ 不記；水球、登入畫面不是文章 ⇒ 不記。
- 有 `UNKNOWN_MIN_ROWS`（3）列以上「結尾像留言」，但 `parseComment`／`parseModernCommentHeader` 都不認得。
  結尾＝日期時間、時間、樓號（`[12]`、`#12`、`12樓`、`12F`、`B12`，含改過的 `~`），而且貼在畫面右邊（第 70 格以後）。
- 經典醒目的原PO 留言沒有字首，什麼內容都認 ⇒ 開頭像帳號的不算認得（別人的留言換了字首會混進來）。
- 引言（`:`、`>` 開頭）、`※`、`◆` 開頭的不算。看得到「※ 發信站／文章網址」就只看它下面的。
- 不知道原PO 是誰、別人的留言又都認得 ⇒ 不記：經典醒目的原PO 留言沒有帳號，要知道原PO 才認得出。

同一篇只記一次。同一種樣子（結尾的形狀，數字當成同一個）最多 `UNKNOWN_PER_SIGNATURE` 筆，全部最多
`UNKNOWN_SCREENS_LIMIT` 筆，滿了丟最舊的：改版那天每篇都認不出來，不能把別種擠掉。

**一個 byte 都不送、不上傳、不改畫面。** 記的時候不提示。

## 存出來的檔

跟 Debug 錄製同一種格式（`serializeRecording`，只有一筆整頁畫面），`debug:screens` 與重放工具直接開得起來。
`meta.unknownScreen` 寫了看板、幾列、結尾的形狀，`meta.build` 是記的當下的版本。自己的帳號遮掉，別人的帳號和留言留著。

## 抓不到的

- 留言右邊不再有時間和樓號。
- 解析器「認得但認錯」：例如時間前面多一段字，會被當成留言內容；別人的留言換了字首，知道原PO 時會被
  `comment_parse.js#parseOpBareCommentHeader` 當成原PO 的（樓號對、作者錯）。PTT 改字首後先看這裡。

改留言的解析時，`unknown_screens.test.js` 會用 upstream 產的每一幀對一次「認得的畫面一頁都不記」；
它紅了，通常是新樣式還沒解析完，不是這裡的門檻要放寬。

守護：unit `unknown_screens`、`unknown_screens_ui`；offline `debug_record.offline.spec.js`（餵一頁換了樣子的留言、從設定存檔）。
