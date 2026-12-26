# AI agent 工具

目標：agent 不懂 PTT 也能完成「八卦版最新文章總結」這類指令。工具定義唯一來源 `src/js/agent_tools.js#createAgentTools`，兩種傳輸共用：

| 傳輸 | 入口 | 狀態 |
|---|---|---|
| CDP | `window.pttAgent.list()`／`.call(name, args)`（回 Promise），任何標準 CDP client 以 `Runtime.evaluate`（`awaitPromise`、`returnByValue`）呼叫 | CONFIRMED 2026-10 live（使用者主瀏覽器＋自動登入） |
| WebMCP | `document.modelContext.registerTool`（舊名 `navigator.modelContext` 也認） | guess：Chrome origin trial，API 仍可能變；沒有就不註冊 |

正式版與 dev 都會掛（`main.jsx` 開站就呼叫 `installAgentTools`）。發現提示：`meta[name=ai-agent-tools]`＋`window.pttAgent.help`。**專案不附 CDP client**（前提＝不下載本專案、只用標準 CDP 工具就能操作）。

## 工具

| 工具 | 參數 | 回傳 | 實作 |
|---|---|---|---|
| `ptt_list_articles` | `board`＋選填 `before` | `{board, articles[] 由新到舊, pinned[], nextBefore}`，每篇 `num/date/author/title/recommend/deleted/locked`（locked＝站方隱藏、開不了；板主鎖定的不算），置底另帶 `index` | 最新頁：`startBoard(board, {end:true})`；`before`：`startBoard(board, {num: before-1})`（`<編號>⏎` 停在列表不開文，只回編號 < before、不含置底）→ `agent_parse.listEntriesFromScreen`；使用者黑名單命中的不回傳（`list_row_filter`），置底 `index`／`nextBefore` 照畫面算 |
| `ptt_read_article` | `board`＋`num`／`aid`／`pinned` | `{author, board, title, time, content, comments[{type,user,content,ip,time}], aid, url, complete}` | `startNum`／`startExternal`／`startPinned`（End → ↑ 到板尾畫面第 index 篇置底 → ⏎；置底判準與列表回傳同一支 `parseListEntry`，畫面上沒有那篇就停手）→ `collectArticle` → `agent_parse.parseArticleLines` |
| `ptt_read_screen` | — | 原生畫面列文字＋`page` 種類 | 低階逃生口 |
| `ptt_send_keys` | `keys`（`{Enter}` 等，`parseKeySpec`） | 送鍵後等一次 settle 的畫面 | 低階逃生口 |

翻更舊的頁：把回傳的 `nextBefore` 當下一次的 `before`（null＝已到第 1 篇）。一頁的篇數不固定（取決於 before-1 落在 PTT 列表頁的哪個位置），agent 照 nextBefore 往下翻即可。

## 不變量

- **高階工具不自己拼 PTT 按鍵**：一律走 `aid_navigation` 的序列化導航（逃生前導／板跳／進板畫面／跳號／開文，每步依畫面內容驗證）。新增跳法 = 在那邊加 run 的中段：`startBoard`（`_enqueueEnd` 落地＝`endLanded`）、`startNum`（`_enqueueNumJump` 落地＝`numJumpLanded`，同 list_session open-jump 指紋）。dir `goto` 不碰返回堆疊（成功 `invalidate`）。`onEnd({ok, error})` 每輪恰好呼叫一次（`_endRun`，成功點：`_finishGoto`／`_enqueueOpen.onDone`；失敗點：`_fail`）。
- 讀全文兩條路互斥：好讀 pref 開著 ⇒ 等 `easyReadingReachedPageEnd` 且 `buf.pageLines` 連續 3 次不再長（好讀自己會翻完整篇）；沒開 ⇒ 原生 pmore 自己 PgDn 到 `pagePercent 100`，`findPageOverlap` 去重。不可兩邊同時送 PgDn。好讀那條不佔線（使用者可以照常操作）⇒ 使用者中途開了別篇（`_articleInstanceId` 換掉、檔頭三列也不同）就停手，只交出換走之前的部分、`complete: false`。
- 未登入（這條連線沒看過主功能表）一律拒絕：逃生前導的 ← 與板名會被打進登入畫面帳號欄。不提供登入工具（登入頻率限制／BOT 封鎖，見 `CLAUDE.md`「測試」節）。
- `board` 只收 `[0-9A-Za-z_-]`：不把任意字串打進 PTT。
- `serializedOpHint(core)` 非 null 或未連線 ⇒ 拒絕，一個 byte 都不送。
- **PTT 限速中一律拒絕送鍵的三個工具**（`slowNow`，`docs/activity-slow.md`）：錯誤寫明限速中與到幾點；`ptt_read_screen` 不擋。
- **每分鐘最多 20 個 PTT 會記的動作**（`AGENT_RATE_LIMIT`，滑動 60 秒，數字是我們訂的：PTT 的門檻沒公開）：列表 1、讀文章 2（用 `aid` 3）、`ptt_send_keys` 照 `keySpecCost` 估（⏎、→、單獨的字各 1，翻頁與方向鍵 0，編輯器裡 0）。超過回報「太快了」與要等幾秒，一個 byte 都不送。計數跟著分頁，重連不歸零；使用者自己按的不擋。
- **背景分頁（`document.hidden`）一律拒絕**（`HIDDEN_TAB_ERROR`）：Chrome 把背景分頁的 setTimeout 節流到 ≥1s（藏 5 分鐘後 1 分鐘），term_buf settle 與 CommandQueue 逾時／探針全靠計時器 ⇒ 逾時先於 settle，每步誤判。CONFIRMED live：背景分頁 End 落地了仍逾時、進板畫面逾時；切前景後同流程 list 0.16s、read 0.55s。agent 端用 `Page.bringToFront`。
- 送鍵（低階）走 `view._send`／`_convSend`（使用者來源），不走 `sendMachineBytes`。

## 連線注意

- 使用者主瀏覽器用 chrome://inspect 開的遠端偵錯：`/json/*` HTTP 端點不存在（404），只能讀 `User Data/DevToolsActivePort` 拿 browser-level ws，再 `Target.attachToTarget(flatten)`；每條新 ws 會跳「允許遠端偵錯」提示（常駐一條轉發連線即可只按一次）。
- `--remote-debugging-port` 啟動的 Chrome 136+ 不准用預設 profile ⇒ 專用 profile 沒有使用者存的密碼，要自己登入一次。
- 頁面開著時改 `src/` 會觸發 Vite 重載 ⇒ 自動登入再登一次（同 live e2e 規則）。

## 待辦

- 寫入類（推文、發文）要使用者確認。
- 設定頁開關（目前恆開）。
