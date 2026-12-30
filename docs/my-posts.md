# 我發過的文章（`my_posts.js`）

動 `my_posts.js`、首頁的「我發過的文章」一區前先讀。

pref `enableMyPosts`，預設開。首頁列出自己發的文章（看板、發文日期、上次看到幾則），點了開回那篇。只是清單：不主動去看板查、不通知。

## 發文之後拿不到文章代碼

PTT 發完文不會告訴你那篇的代碼，也不把游標移過去（`mbbsd/bbs.c#do_post_article`、`read.c`）：

- 檔名在存檔後才由 `name_post` 決定；「順利貼出佈告」那一頁只印第幾篇、稿酬，不印代碼或網址。
- 函式結尾回 `FULLUPDATE`，`read.c#read_apply_mode` 對它只做重新載入＋重畫，不動 `ctx->curr`。游標停在按 `^P`（或 `y`）之前的那一列；只有第一次進板（`NEWDIRECT`）才會跳到最後一篇。
- 列表的列上沒有代碼（代碼來自檔名）。要問就得跳到新文章那一列 → 認出是自己的 → `Q` → 關框，至少多三步；這段時間別人也可能發了文，最後一篇不一定是自己的。

⇒ 不替使用者多送這串鍵。發文當下先記一筆沒有代碼的，第一次打開那篇時補上。

## 規則

- **兩個來源，都不送鍵**：
  - 打開文章時 `view._articleAuthor` 就是登入的帳號（`view._selfId`）⇒ 記下來。身分取自 `aid_navigation.findLocalPostAid`，跟最近讀過一樣要讀到文末網址列；轉錄文、站內信、匿名板的文章不會記到。
  - 「寫文章」頁看到「順利貼出佈告」⇒ `notePosted`（`compose_post.js#_posted`）。在 PTT 自己的編輯器發的，等第一次打開才記。
- **補代碼**（`addMyPost`）：同帳號、同看板、標題相同（回文標題太長會被 PTT 截短，開頭相同就算）、發文時間差 `SAME_POST_MS` 內。發文時間取自代碼裡的時間戳。同一個標題連發兩篇 ⇒ 時間最近的那筆。
- **沒有代碼的點下去只進看板**（首頁點看板同一條 `openBoard`），不替使用者搜尋；那一列寫明原因。
- **有代碼的走 `recentArticles.open`**：連點、失敗提示都跟最近讀過同一套；多帶 `fromNew`：上次讀完之後有新的推文，就停在第一則新的，頂端提示有幾則（`new_comments.startFromNew`，見 `new-comments.md`）。沒有新的、沒讀完過、上次讀到的地方比第一則新的還後面 ⇒ 接著上次讀到的地方。
- **只列現在登入的帳號**：每一筆存 `owner`。還沒到過選單、不知道是誰 ⇒ 不列。
- **上次看到幾則**：新推文標記的紀錄（`new_comments.loadSeenCounts`，讀完一次才有），這裡不另外存。
- 依發文時間排，全部帳號合計最多 `MY_POSTS_LIMIT` 篇，滿了丟最舊的。✕ 可以移除、可以復原；移除之後又打開那篇會再記。
- 存在 `pttchrome.myPosts.v1`（陣列，`{ owner, board, aid, title, at }`，沒有代碼時 `aid` 是空字串），不上雲，進設定備份的閱讀紀錄。

## 還沒做

- 在列表上看到自己的文章有新留言時一起更新數字。
- 文章被刪掉：AID 跳文會提示找不到，清單不會自己移除（按 ✕）。

## 測試

unit：`my_posts.test.js`（什麼時候記、換帳號、補代碼、上限、別的分頁、點下去走哪一條）、`home_remove_undo.test.jsx`（首頁那一區：沒有任何一筆時首頁不變、移除與復原）、`compose_post.test.js`（發出去才記、標題照 PTT 收下的）、`history_backup.test.js`（匯入合併）。offline e2e：`home_dashboard.offline.spec.js`（只列這個帳號的、點了進看板）。測試站：`compose_post.spec.js`（真的發一篇：先記一筆沒有代碼的，重開之後補上）。
