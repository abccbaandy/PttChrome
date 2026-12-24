# 「寫文章」頁

動 `src/js/compose_page.js`、`src/js/compose_drafts.js`、`src/components/ComposePage/` 前先讀。

在自己的頁面把看板、種類、標題、內文寫好，邊寫邊存成草稿：不必先進 PTT 的編輯器，沒連線也能寫，寫到一半
關掉網頁字還在。目前寫好之後按「複製內文」，自己到 PTT 貼上。

## 檔案地圖

| 檔案 | 責任 |
|---|---|
| `compose_drafts.js` | 草稿的讀寫與上限、`bodyStats`（幾行、哪幾行會折行） |
| `compose_page.js` | 控制器：開著哪一篇、存了沒、清單、復原刪除 |
| `components/ComposePage` | 全螢幕頁（portal 到 body，恆為暗色，規則同選取文字頁） |
| pref | `enableComposePage`（預設開，設定 → 一般） |

入口：右鍵選單、手機「更多」、指令面板、斷線提示框（`ConnectionAlert` 的 `onCompose`）。有草稿時先列清單，沒有就直接開新的一篇。

## 規則

1. **一個 byte 都不送**：開頁、寫、存、複製都不碰連線，所以斷線時照樣能用。
2. **畫面說存了就要真的存了**：停手 `SAVE_DELAY_MS` 存一次；換一篇、回清單、關頁、分頁切走或關掉（`visibilitychange`／`pagehide`）
   當下先存。存不進去（容量滿、隱私模式）或草稿滿了 ⇒ 畫面寫明還沒存；那一篇留在記憶體，清單照樣列出，刪掉別篇騰出位子就自動補存。
3. **滿了不丟舊的**：草稿不是可以重抓的快取，滿 `COMPOSE_DRAFTS_LIMIT` 篇就不能再存新的，由使用者刪。
4. **只動自己那一篇**：每次寫之前重讀整份、只換同 id 的那一筆，別的分頁同時寫另一篇不會被蓋掉；沒有等著存的就不寫，
   別的分頁剛刪的不會被寫回來。
5. 看板名稱只從畫面第一列帶入（文章列表），認不出就留白。
6. 只填看板、種類不算草稿；標題和內文都刪光 ⇒ 從清單拿掉。
7. 草稿只存這台：不上雲、不進設定備份（要不要同步另外提案，`docs/user-data.md`）。

## 測試

- unit：`compose_drafts.test.js`（存取、上限、別的分頁）、`compose_page.test.js`（控制器：什麼時候存、存不進去、復原）、
  `compose_page_ui.test.jsx`（畫面）。
- offline e2e：`compose_page.offline.spec.js`（指令面板開頁、真鍵盤打字不漏給 PTT、重新整理後草稿還在、斷線提示框開頁）。
