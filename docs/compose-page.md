# 「寫文章」頁

動 `src/js/compose_page.js`、`src/js/compose_drafts.js`、`src/js/compose_post.js`、`src/components/ComposePage/` 前先讀。

在自己的頁面把看板、種類、標題、內文寫好，邊寫邊存成草稿：不必先進 PTT 的編輯器，沒連線也能寫，寫到一半
關掉網頁字還在。寫好按「發到〇〇板」，確認之後替使用者走一次 PTT 的發文流程；也可以「複製內文」自己貼。

## 檔案地圖

| 檔案 | 責任 |
|---|---|
| `compose_drafts.js` | 草稿的讀寫與上限、`bodyStats`（幾行、哪幾行會折行） |
| `compose_page.js` | 控制器：開著哪一篇、存了沒、清單、復原刪除 |
| `compose_post.js` | 發到看板：送鍵序列、發文途中的畫面分類 `classifyPostScreen`、送之前的整理 `preparePost` |
| `components/ComposePage` | 全螢幕頁（portal 到 body，恆為暗色，規則同選取文字頁） |
| pref | `enableComposePage`（預設開，設定 → 一般） |

入口：右鍵選單、手機「更多」、指令面板、斷線提示框（`ConnectionAlert` 的 `onCompose`）。有草稿時先列清單，沒有就直接開新的一篇。

## 規則

1. **寫的時候一個 byte 都不送**：開頁、寫、存、複製都不碰連線，所以斷線時照樣能用；只有在確認框按「發出去」之後才送鍵。
2. **畫面說存了就要真的存了**：停手 `SAVE_DELAY_MS` 存一次；換一篇、回清單、關頁、分頁切走或關掉（`visibilitychange`／`pagehide`）
   當下先存。存不進去（容量滿、隱私模式）或草稿滿了 ⇒ 畫面寫明還沒存；那一篇留在記憶體，清單照樣列出，刪掉別篇騰出位子就自動補存。
3. **滿了不丟還沒發的**：草稿不是可以重抓的快取，滿 `COMPOSE_DRAFTS_LIMIT` 篇就不能再存新的，由使用者刪。發出去的那篇
   標「已發出」留在清單當底稿，滿了先丟最舊的已發出；再改它一個字就變回一般草稿。
4. **只動自己那一篇**：每次寫之前重讀整份、只換同 id 的那一筆，別的分頁同時寫另一篇不會被蓋掉；沒有等著存的就不寫，
   別的分頁剛刪的不會被寫回來。
5. 看板名稱只從畫面第一列帶入（文章列表），認不出就留白。
6. 只填看板、種類不算草稿；標題和內文都刪光 ⇒ 從清單拿掉。
7. 圖片走既有的上傳（`image_upload_controller`，按鈕、拖放、貼上截圖都可以）：網址插在內文游標處、一張一行。
   插入目標帶 `key`（哪一篇）：上傳到一半換篇或關頁就只複製網址，不會插進別篇、也不會打進終端機。
8. 預覽（`ComposePreview.jsx`）畫的是 `preparePost` 的結果，跟真的送出去的字同一份；80 格寬折行，圖片網址下面放圖。
   內文欄只藏起來不卸載，切回來游標還在原位。
9. 草稿只存這台：不上雲、不進設定備份（要不要同步另外提案，`docs/user-data.md`）。

## 發到看板（`compose_post.js`）

`aid_navigation.startBoard` 到目標板的列表 → `^P` → 種類 → 標題 → 編輯器貼內文 → `^X` → `s` → 簽名檔 → 「順利貼出佈告」。
畫面字樣出自 `mbbsd/bbs.c#do_post_article`、`edit.c#write_file`／`addsignature`。

| 送出 | 等到 | 其他結果 |
|---|---|---|
| `^P` | 種類題（`prompt_choices.parsePostTypes`） | vmsg「無法發文／未達看板發文限制…」⇒ 按掉、把那句話給使用者 |
| 種類編號（沒選或清單裡沒有＝只按 Enter） | 標題欄；選了種類要等「[心得] 」畫出來 | 又回到種類題（公告保留給板主）⇒ 停手 |
| 標題 | 欄裡真的是完整的標題 | 不一樣（被截掉）⇒ 停手，不按 Enter |
| Enter | 空白的編輯器 | 裡面已經有字＝這個種類有範本 ⇒ 停手 |
| 內文 | 編輯器狀態列的行號＝內文行數 | 對不上 ⇒ 停手，不存檔 |
| `^X` → `s` | 「檔案處理」→ 簽名檔題或「順利貼出佈告」 | 「內容檢查 未送出」⇒ 把理由給使用者，內文還在 PTT 的編輯器裡 |
| Enter（簽名檔用使用者在 PTT 的預設） | 「順利貼出佈告」 | |

- **認不出就停，不猜**：不在表上的提問（匿名板問 ID…）停在原地，說明 PTT 問了什麼，使用者關掉這一頁自己接手。
- **成功只認「順利貼出佈告」**，bbs.c 只有真的寫進看板才印。按了 `s` 之後斷線或逾時 ⇒ 說「不確定」，請使用者先去看板看，
  不可以說沒發出去（會讓人重發）。
- 「使用限制」那張是站方要使用者本人看到的 ⇒ 不替他按掉。
- 送的字先經 `preparePost`：濾掉 PTT 畫不出來的字、Tab 換成空白、超過編輯器一行上限的長行先斷開（不然行號對不上）。
- 線路：到看板那段由 `aidNavigation` 佔著，之後由 `composePost`（`wire_lease.SESSION_WIRE_RANK`）；兩種列表好讀停泊成原生鏡像，
  收尾經 `recordFor(core).releaseExternal()` 交回。逾時不送 `\f` 探路：途中多半是一鍵就生效的提問。
- 不做：顏色碼、範本、回文、寄信、選簽名檔。

## 測試

- unit：`compose_drafts.test.js`（存取、上限、別的分頁）、`compose_page.test.js`（控制器：什麼時候存、存不進去、復原）、
  `compose_page_ui.test.jsx`（畫面）、`compose_post.test.js`（照原始碼的畫面走完整段發文、每一種停手）。
- offline e2e：`compose_page.offline.spec.js`（指令面板開頁、真鍵盤打字不漏給 PTT、重新整理後草稿還在、斷線提示框開頁）。
- 測試站：`tests/e2e/test-site/compose_post.spec.js` 真的發一篇、重開看到內文（`docs/ptt-test-site.md`）。
