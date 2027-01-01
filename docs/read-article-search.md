# 搜尋讀過的文章（`read_articles.js`）

動 `read_articles.js`、`read_articles_store.js`、`read_article_match.js` 前先讀。

## 是什麼

好讀看過的文章把**文字**（內文＋推文）自動記在這台裝置（pref `enableReadArticleSearch`，預設開），指令面板打字就找得到，
顯示符合的那一行與哪天讀的，點了開回 PTT 上那一篇。PTT 本身不能搜內文，「最近讀過」只留 30 篇而且只有標題。

| 階段 | 做法 |
|---|---|
| 身分 | 文末網址列（`aid_navigation.findLocalPostAid`，跟最近讀過同一條）。讀不到（站內信、還沒讀到文末）就不記 |
| 取文字 | 好讀累積頁 `buf.pageLines`。列物件不原地改 ⇒ 比參考，只把新的列轉成文字（每次 settle 幾十列） |
| 寫入 | 內容停止變多 `WRITE_IDLE_MS` 才寫；離開文章、分頁切到背景時馬上寫 |
| 儲存 | IndexedDB `pttchrome-read-articles`，一篇一筆 `{ key, board, aid, title, at, text, lines, owners }`，索引 `at`；`owners`＝哪個帳號什麼時候讀的 |
| 搜尋 | 面板停手 200 ms 後逐篇比對（新讀的在前，湊滿 `READ_SEARCH_LIMIT` 篇就停）；又打了字 ⇒ 前一次提早停手 |
| 開啟 | 指令面板 kind `article`、source `read` ⇒ `recentArticles.open`（deep link，接著上次讀到的地方） |

入口：指令面板（F4／右鍵／手機「更多」）；首頁「最近讀過」標題旁的「搜尋讀過的文章」開的是同一個面板（面板關掉時不出現）。

## 離線打開（`read_article_rows.js`）

連不上時的清單頁（`docs/saved-articles.md`「連不上時的入口」）點看過的文章 ⇒ 跟離線文章同一個唯讀頁，網址是 `?read=<key>`。

- 紀錄只有文字 ⇒ `rowsFromText` 把每一列餵給跟文章一樣高的 `TermBuf`，全形字、網址照平常的規則認，樓層與推文卡片照樣有。
- **顏色**：作者自己上的顏色沒有記，找不回來；PTT 固定的（檔頭、分隔線、引言、系統列、推文）照列的樣子補上（`colorizeLine`）。
  要連作者的顏色都留著，用「存成離線文章」。
- 「✓」這類字佔一格還是兩格看記的時候 PTT 是哪種寬度，整篇先看過再決定（`unicode_cells.js` 檔頭「格寬」）。
- 超過 `READ_TEXT_MAX` 的長文只看得到前面。

## 規則

- **一個 byte 都不送給 PTT**，記的時候也不顯示任何提示。
- **滿了丟最舊的**（`READ_ARTICLES_LIMIT` 500 篇，L 選定），跟離線文章相反：這是自動累積的紀錄。沒空間（Quota）時先丟 50 篇最舊的再試一次，仍失敗就放棄。
- 同一篇再讀一次只更新時間；這次讀到的列數比較少（只看一半）⇒ 內文留上次那份。單篇超過 `READ_TEXT_MAX` 字只記前面。
- **各帳號分開**（同最近讀過）：搜尋、離線清單只給現在登入的帳號讀過的，時間也是自己的；還沒登入算上一個登入的帳號。內文只存一份，500 篇是所有帳號合計。
  以前存的沒有 `owners` ⇒ 算更新後第一個登入的帳號的（`_claim` 只記那個帳號名，不重寫每一筆）。設定頁的篇數與清空是整台裝置的。
- **不上雲、不進設定備份**。設定頁的開關下面有「已記 N 篇｜清空」（按兩下，馬上生效）。關掉開關＝不再記也搜不到，已記的不刪。
- 關鍵字以空白隔開、全部都要有（標題或內文），不分大小寫；單一個英數字不搜，中文一個字可以。PTT 把一句話折成兩行時，跨行的詞找不到。
- 內容是別人寫的字 ⇒ 一律當文字節點放。結果排在面板**最後面**：晚一步才有，不能把正要按的那一項往下推；標題就符合、上面已經列出的不重複列。
- IndexedDB 不能用（私密視窗、被封鎖）⇒ 面板照舊只比標題。

## 測試

unit：`read_article_match.test.js`（比對、那一行、日期）、`read_articles.test.js`（什麼時候記、只轉新的列、離開就寫、關掉不記）、
`read_articles_store.test.js`（真 IndexedDB：上限、同一篇、只看一半、搜尋順序、清空、不能用時）、`read_articles_ui.test.jsx`（面板、首頁入口、設定頁清空）。
offline e2e：`read_article_search.offline.spec.js`。真 PTT／手機空間不足 `unknown`。
