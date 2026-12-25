# 測試用的 PTT 站（整站往返 e2e）

動 `tools/ptt-test-site/**`、`tests/e2e/test-site/**` 或 `.github/workflows/ptt-test-site.yml` 前先讀。

## 為什麼

開新留言系統（`CONFIG_NEST`）的功能，真 PTT 換系統之前沒有地方可以實際送一次；而且真 PTT 的登入額度很緊，
不能拿來反覆測。這裡用 upstream pttbbs 的原始碼在 CI runner 上架一整站，網頁真的連上去登入、進板、送留言。

| | 位元組從哪來 | 驗得到 | 驗不到 |
|---|---|---|---|
| offline e2e | 測試自己寫／錄好的 cassette | 畫面、版面、互動 | server 會不會真的這樣回 |
| PTT Source Screens（`ptt-src-screens.md`） | upstream 的畫面函式，逐一直接呼叫 | 解析器認不認得 upstream 的新畫面 | 登入、鍵序與等待時機、寫入有沒有成功 |
| **測試站** | upstream 整站的 `mbbsd` 行程 | 整段往返：送出去、server 收下、重讀看得到 | 真 PTT 自己加的私有改動、真網路的延遲 |

## 架構

```
start.sh ── 寫 pttbbs.conf（sample ＋ 測試站的覆寫）→ upstream 自己的 `make all`／`install`
         → initbbs → shmctl init → nest.ctl import-boards → 種子帳號、看板、文章 → mbbsd -d -p <port>
ws_bridge.mjs ── Vite dev server 的 `/bbs` WebSocket ⇄ 127.0.0.1:<port> 的 TCP（代替 proxy 到 ws.ptt.cc）
tests/e2e/test-site/*.spec.js ── Playwright project `test-site`
```

- **不寫 upstream 的替代品**：設定只用 `pttbbs.conf` 的開關，種子程式（`seed.c`）呼叫 upstream 自己的建帳號、
  建板函式，用 upstream 編 util 的規則編。upstream 改資料格式時，種子跟著對。
- **`/bbs` 的橋只在 `PTT_TEST_SITE_PORT` 有值時才掛**，目的地寫死 127.0.0.1。平常 `yarn start`、正式版都沒有它
  （守護 `tests/unit/ptt_test_site.test.js`）。
- 站名用「批踢踢實業坊」：App 靠它認登入前後的畫面，跟真 PTT 走同一條判定。
- 帳號只有種子建的兩個，密碼每次隨機產生、在 log 裡遮掉，只活在那個 runner 上。

## 什麼時候跑

- 改到這套檔案的 PR、每天一次（upstream 改了留言協定要在使用者遇到前知道，紅了開 issue「PTT 測試站檢查失敗」）、
  手動 dispatch。
- **不加進每個 PR**：一輪要佔五台 runner 各五分鐘，一般 PR 用不到。有 paths 過濾 ⇒ 不可加進 dev 的 required checks。
- 分五格平行跑（功能、電腦-看板、電腦-選單、手機、按鍵），**每格自己架一站**：走遍用的是同一個帳號，擠在一站會互相影響。
  整輪約 6.5 分鐘。架站約 1 分鐘（upstream 那個版本編過，用快取）或 3.5 分鐘（新版本，多半花在 Go 的服務）。
  每天的排程任何一格紅都只開一張 issue。
- 失敗時截圖以 base64 印在 log（`SHOT <檔名> <base64>`），雲端 session 讀得到 log、下載不到 artifact。

## 踩坑

| 現象 | 原因／做法 |
|---|---|
| 種子程式編不過，訊息說 UTF-8 在 Big5 原始碼裡 | upstream 的 `mk/clang_src.py` 只收 Big5 的 `.c` ⇒ `start.sh` 先用 iconv 轉 |
| 開站停在 `shmctl init`，最後一行是 notify.svc listening | `shmctl init` 逐一等每個服務返回，upstream 的 `notify.svc` 卻留在前景 ⇒ `start.sh` 包一層放到背景。同類問題看「站台指令一律限時」印出的是哪一個 |
| `import-boards failed: connect to …/nest.svc.sock`（偶發） | `shmctl init` 返回時 nest.svc 還沒開好 socket ⇒ `start.sh` 先等到它在（最多 30 秒） |
| `invalid UTF-8 was detected in one or more arguments` | runner 的 `timeout` 只收 UTF-8 參數，站台工具要 Big5 ⇒ `start.sh` 的 `run` 進到子行程才轉 |

## 走遍每個畫面

從主功能表開始，自己走過選單、文章列表、文章和按鍵叫出來的詢問框，在每個畫面上點、按。走法在
`tests/e2e/helpers/walk_driver.js`，判準是 `tests/e2e/helpers/walk_rules.js` 的純函式（unit `e2e_walk_rules.test.js`），
**只看使用者看得到的事，不問產品自己的判斷函式**。每一段自己一格，各登入一次：

| 段（測試標題） | spec | 走什麼 | 判準 |
|---|---|---|---|
| 走遍每個畫面（看板）、（選單） | `walk_screens` | 電腦版面，每個畫面一片格點，移動滑鼠、點擊 | 指標看起來不能點 ⇒ 點了不可以送鍵；看起來能點 ⇒ 點了要有反應（翻頁、頭尾的箭頭已經在頭尾時除外） |
| 走遍手機畫面 | `walk_mobile` | Pixel 7 的視窗與觸控：輕點一片格點；底部工具列、上方列的按鈕逐一按；文章捲到底看浮層 | 見下 |
| 走遍常用按鍵 | `walk_keys` | 電腦版面的文章列表、我的最愛、文章、主功能表、個人設定區、三個詢問框、「按任意鍵」，各按移動鍵、Tab、Esc、F1～F12、空白、Enter、幾個字母 | 見下 |

共同的一條：PTT 在問問題 ⇒ 點空白、按方向鍵或 Esc 只可以取消，不可以替使用者回答（vgetstring 只有 Enter、^C 會結束輸入；
預設是「是」的題目，連 ^C 都算回答）。

**手機**沒有指標可看，能不能點從看得到的東西判斷：按鈕、連結、卡片、原樣列表裡有編號或「(X)」的列是能點的，其餘是空白。
空白處輕點不可以送鍵（PTT 在問、或在等任意鍵時，取消與繼續除外）；卡片點了 PTT 畫面要真的動，只有底色移過去不算。
離連結、按鈕 12px 內的不拿來當空白處（瀏覽器會把手指的那一下算給它）。按鈕不可以互相蓋住、不可以超出畫面，按了要有反應
（點擊波紋不算）；會發文、離站的只走到詢問框。

**逐鍵**：一次按鍵要送出東西或看得到反應（含捲動）；都沒有就要在 `DEAD_KEYS` 裡，**每一條都要寫出處**。移動鍵停在頭尾時
不會動 ⇒ 先按反方向退一步再試。按完要看得出在哪裡（標題列、狀態列、提問、寫著怎麼離開），而且不用重新連線就回得去。

抓到的先重新走進來再試一次：什麼都不做時它自己不送、再做又一樣，才算問題（列表會在背景抓頁，剛好撞上的印成「沒有重現」）。
手機原樣列表的邊緣翻頁區是設定裡寫明的功能，由 `edgePagingTap` 放過；其他送鍵照樣算問題。

log 裡 `SCREEN {…}` 是走過的畫面（`at` 是第幾秒），`PROBLEM …` 是抓到的，附之前、之後的畫面；`8 秒都沒停下來` 是網頁一直
有東西在改，會拖慢整段，手機也一直耗電 ⇒ 去查是誰在改，不要在 `walk_driver.js` 排除它。

**時間上限與至少幾個畫面**在 `walk_rules.js` 的 `LIMITS`，到時間就停在下一個畫面之前：

| 段 | PR（上限／至少） | 每天與手動（上限／至少） | 平常走到 |
|---|---|---|---|
| 看板 | 3.5 分／18 | 15 分／30 | 36 個，約 200 秒走完 |
| 選單 | 3.5 分／14 | 15 分／28 | PR 約 26 個，全部 38 個約 310 秒 |
| 手機 | 3.5 分／6 | 15 分／12 | 14 個，約 190 秒走完 |
| 按鍵 | 3.5 分／5 | 15 分／8 | 9 個，約 160 秒走完 |

- 誤報 ⇒ 改判準，並在 `tests/unit/e2e_walk_rules.test.js` 加那一條；不要用畫面名稱跳過。
- 要多走一個畫面 ⇒ 電腦版的文章列表、文章的按鍵加進 `LIST_KEYS`／`ARTICLE_KEYS`，選單項目是從畫面讀的，不用加；手機與逐鍵在
  spec 最後那串 `visit` 加一行。
- 新的一段 ⇒ `LIMITS` 加一筆，workflow 的 matrix 加一格（`ptt_test_site.test.js` 守兩邊一致）。
- 編輯器要用 `^X` → `a` 放棄離開：直接斷線的話，下次登入會先問要不要救回那篇，自動登入走不過去。

## 加一個情境

在 `tests/e2e/test-site/` 加 spec，用 `helpers/ptt.js` 的 `autoLoginBoot`、`gotoBoard`。這裡不受「一輪只登入一次」
的限制（那是真 PTT 的額度）。驗「有沒有送成功」要**退出去重開**再看，不能只看送出當下的畫面。
會發文的 spec 檔名要排在 `comment_*` 後面（照檔名順序跑，那兩支開的是板上最後兩篇）。種子的第一篇有 90 行，要捲動、翻頁就開它。
標題沒有「走遍」的 spec 都跑在「功能」那格。
要「沒人開過的文章」（已讀、未讀）用 `NextRead` 板；其他 spec 不要去那裡開文章。
需要新的帳號、看板或文章時加在 `start.sh` 的「種子資料」。
