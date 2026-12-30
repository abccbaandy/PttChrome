# 看名片

右鍵（手機長按）留言者、文章檔頭的作者、文章列表上的作者 ⇒「看名片」，在原地開框，做完還在同一篇／同一列。程式：`src/js/user_card.js`
（畫面判讀＋送鍵）、`src/components/ContextMenu/UserCardModal.jsx`（框）。

## 畫面序列（upstream `mbbsd/talk.c`）

| 送 | 等到 | 出處 |
|---|---|---|
| `^U` | 使用者名單（底列 caption「休閒聊天」） | `talk_key_hook`：全站熱鍵，自己存、還原畫面 ⇒ 不離開文章、不重新進看板 |
| `Q` | 「請輸入使用者代號:」 | `userlist_cmd_query_input` → `t_query` |
| 帳號 `⏎` | 名片＋底列「請按任意鍵繼續」；**沒有這個帳號 ⇒ 不畫名片，直接回使用者名單** | `my_query` |
| 空白 | 使用者名單 | 兩次查詢隔不到一秒，PTT 會在這裡多等 2 秒 |
| `←` | 原本的文章或列表 | `scr_restore`：整個畫面連游標一起還原 |

名片讀到就先顯示，退回去在後面跑；使用者這時按關閉，等退完才真的關（先關的話下一個鍵會打進使用者名單）。

好讀的長頁：整趟停在鏡像（functionMode），使用者名單雖然是列表畫面也**不算離開文章**
（`easy_reading.awayFromArticle`），回來照 'resume' 接回原來的長頁，再照「第幾列」還原捲動位置（重畫後列高要重量，照像素會偏）。當成離開的話，回來只剩
PTT 停著的那一頁。

## 從文章列表查

- 選單的對象：`data-list-author`（桌機看滑鼠在不在作者欄，手機整張卡片）。作者欄讀不到帳號（刪除的 `-`、`[系統]`）就沒有這一項。
- **列表好讀**：`list_session.beginOverlayTrip` 凍住畫面，回來 `endOverlayTrip` 只解凍，選取與捲動位置都不動
  （`docs/easy-reading-list.md`「蓋在列表上的來回」）。直接 `conn.send` 會繞過出口守門，列表會蓋在使用者名單上。
- **原生列表**（列表好讀關著、或正停在原生畫面）：列表 session 用 `beginExternalNavigation` 停泊，畫面照 PTT 的走。
- 搜尋結果、文摘、封存列表都算列表；信箱、看板列表不算（`isArticleListLanding`）。

## 文章檔頭的作者

`context_menu_items.headerAuthorTarget`：「作者  帳號 (暱稱)」那一段（看板欄不算；手機的檔頭卡片整列都算），而且帳號要跟這篇的原 PO 一樣
（轉錄的內文裡也有別篇的檔頭）。加黑名單、關注、寄信跟著一起出現：選單的對象是同一個。App 長按這一列開選單，不選字（`native_select.js`）。

## 框裡的鈕

看到名片才有；還沒退回原本的畫面（`state.busy`）不能按，按了先關框。寄信、關注、加黑名單跟右鍵選單同一組處理（`index.jsx#userCardActions`），自己的名片只留文章那一顆。

**他在這個板的文章**（`src/js/author_posts.js`）：PTT 自己的搜尋作者，停在搜尋結果，按 ← 回完整列表。

- 走法：文章先 ← 回列表；那份列表是搜尋結果或文摘就再 ← 一次；在完整列表按 `a`、送帳號（`article_search.submitSearch`，搜尋狀態列照樣記條件）。在搜尋結果上按 `a` 是「增加條件」（`read.c#ask_filter_predicate`），只會在結果裡再篩，所以要先退出來。
- 每一步看到預期的列表才送下一個鍵。站內信、精華區的文章退出去不是看板列表 ⇒ 沒有這顆鈕。
- 封存那一年的列表上搜的就是那一年。
- 列表好讀在背景補頁時，PTT 的底列可能正開著「跳至第幾項」⇒ 有沒有這顆鈕在出發查名片前就決定（`state.posts`），是不是搜尋結果問列表 session，都不看當下的底列。

## 規則

- **按了才查，一次一個人**：查詢算進 PTT 的限速（`ACTIVITY_NAV_QUERY_USER`），不自動查畫面上的人，也不存任何人的資料。
- 每一步都看到預期的畫面才送下一個鍵；不對就說一聲、照原路退回去，退不回去就停在 PTT 原本的畫面。
- 「使用限制 限速中」那一頁不替使用者按掉（`activity_alert.js`）；被拒的把理由寫在框裡。
- 戰績那一列上面是固定欄位、下面是使用者自己寫的名片檔（什麼字都可能有）⇒ 只從上面拆欄位。
- 使用者名單的 `pageState` 是 2（跟列表一樣），點一列等於 Enter＝邀請聊天（PTT 會再問一次）。

測試：`tests/unit/user_card.test.js`、`author_posts.test.js`；測試站真的查（留言者、檔頭、列表好讀、搜尋結果、原生列表），「他在這個板的文章」也真的搜，在 `tests/e2e/test-site/my_comments.spec.js`。
