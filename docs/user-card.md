# 看名片（文章裡）

右鍵（手機長按）留言的帳號 ⇒「看名片」，在原地開框，做完還在同一篇。程式：`src/js/user_card.js`
（畫面判讀＋送鍵）、`src/components/ContextMenu/UserCardModal.jsx`（框）。

## 畫面序列（upstream `mbbsd/talk.c`）

| 送 | 等到 | 出處 |
|---|---|---|
| `^U` | 使用者名單（底列 caption「休閒聊天」） | `talk_key_hook`：全站熱鍵，自己存、還原畫面 ⇒ 不離開文章、不重新進看板 |
| `Q` | 「請輸入使用者代號:」 | `userlist_cmd_query_input` → `t_query` |
| 帳號 `⏎` | 名片＋底列「請按任意鍵繼續」；**沒有這個帳號 ⇒ 不畫名片，直接回使用者名單** | `my_query` |
| 空白 | 使用者名單 | 兩次查詢隔不到一秒，PTT 會在這裡多等 2 秒 |
| `←` | 原本的文章 | |

名片讀到就先顯示，退回文章在後面跑；使用者這時按關閉，等退完才真的關（先關的話下一個鍵會打進使用者名單）。

好讀的長頁：整趟停在鏡像（functionMode），使用者名單雖然是列表畫面也**不算離開文章**
（`easy_reading.awayFromArticle`），回來照 'resume' 接回原來的長頁，再照「第幾列」還原捲動位置（重畫後列高要重量，照像素會偏）。當成離開的話，回來只剩
PTT 停著的那一頁。

## 規則

- **按了才查，一次一個人**：查詢算進 PTT 的限速（`ACTIVITY_NAV_QUERY_USER`），不自動查畫面上的人，也不存任何人的資料。
- 每一步都看到預期的畫面才送下一個鍵；不對就說一聲、照原路退回文章，退不回去就停在 PTT 原本的畫面。
- 「使用限制 限速中」那一頁不替使用者按掉（`activity_alert.js`）；被拒的把理由寫在框裡。
- 戰績那一列上面是固定欄位、下面是使用者自己寫的名片檔（什麼字都可能有）⇒ 只從上面拆欄位。
- 只在文章裡有這一項。列表上的作者、文章標頭的作者還沒做。從列表查要走 `command_queue`／`beginExternalNavigation`：
  直接 `conn.send` 會繞過列表好讀的出口守門，列表會蓋在使用者名單上。
- 使用者名單的 `pageState` 是 2（跟列表一樣），點一列等於 Enter＝邀請聊天（PTT 會再問一次）。

測試：`tests/unit/user_card.test.js`；測試站真的查一次在 `tests/e2e/test-site/my_comments.spec.js`。
