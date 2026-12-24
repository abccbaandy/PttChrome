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
- **不加進每個 PR**：編 upstream 整站要三分多鐘，一般 PR 用不到。有 paths 過濾 ⇒ 不可加進 dev 的 required checks。
- 失敗時截圖以 base64 印在 log（`SHOT <檔名> <base64>`），雲端 session 讀得到 log、下載不到 artifact。

## 踩坑

| 現象 | 原因／做法 |
|---|---|
| 種子程式編不過，訊息說 UTF-8 在 Big5 原始碼裡 | upstream 的 `mk/clang_src.py` 只收 Big5 的 `.c` ⇒ `start.sh` 先用 iconv 轉 |
| 開站停在 `shmctl init`，最後一行是 notify.svc listening | `shmctl init` 逐一等每個服務返回，upstream 的 `notify.svc` 卻留在前景 ⇒ `start.sh` 包一層放到背景。同類問題看「站台指令一律限時」印出的是哪一個 |
| `import-boards failed: connect to …/nest.svc.sock`（偶發） | `shmctl init` 返回時 nest.svc 還沒開好 socket ⇒ `start.sh` 先等到它在（最多 30 秒） |
| `invalid UTF-8 was detected in one or more arguments` | runner 的 `timeout` 只收 UTF-8 參數，站台工具要 Big5 ⇒ `start.sh` 的 `run` 進到子行程才轉 |

## 加一個情境

在 `tests/e2e/test-site/` 加 spec，用 `helpers/ptt.js` 的 `autoLoginBoot`、`gotoBoard`。這裡不受「一輪只登入一次」
的限制（那是真 PTT 的額度）。驗「有沒有送成功」要**退出去重開**再看，不能只看送出當下的畫面。
會發文的 spec 檔名要排在 `comment_*` 後面（照檔名順序跑，那兩支開的是板上最後兩篇）。
需要新的帳號、看板或文章時加在 `start.sh` 的「種子資料」。
