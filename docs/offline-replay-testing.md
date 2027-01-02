# 離線重放測試（byte cassette）

把會過期的「特定文章」e2e 素材永久化：錄一次真實 PTT 的 byte 流 → 之後不連網確定性重放並斷言。
解決 `tests/e2e/*.spec.js` 依賴特定文章（過期就 `test.skip`、回歸失守）的問題。

## 規則總表（CLAUDE.md「離線重放」段的完整版）
- **離線重放（不連真實 PTT 也能驗依賴特定文章的 case）**：`yarn test:e2e:offline`（stub WebSocket 重放 byte cassette，
  真瀏覽器/真渲染）；Layer2 `tests/unit/replay_fixture.test.jsx` 用真實 `findPageOverlap` 純 node 重建跨頁去重。
- **offline e2e 不接受 flaky：不是時序問題，是斷言不夠嚴謹。** 量元素座標一律走
  `tests/e2e/helpers/layout.js`（`waitPreviewsSettled` / `waitRectStable` / `assertElementUnder` /
  `stableCommentRow` / `plainLeftEdge`），**禁止**用 `waitForTimeout` 當版面等待。理由：行內預覽是
  延遲載入的佔位盒，`scrollIntoView` 本身會觸發載入 ⇒ 捲完立刻量的 rect 之後還會位移，點下去落在
  別的元素上，斷言退化成沉默的 0。靜態守護 `tests/unit/e2e_layout_settle.test.js`。
- **本機預設情境是「圖片秒回」，測不出上面那類 bug。** 改渲染／版面 code 時除 `yarn test:e2e:offline`
  外加跑 **`yarn test:e2e:offline:adverse`**（圖片改成 慢 5.2s／404／301／混合四桶，決定性；CI 有對應 job）。
  情境表與 CONFIRMED 事實見下方。該 script **exit code 分三種：0 綠／1 真失敗／2 環境問題**。
- 素材一次性錄製：`yarn record:cassette`。必須用真實帳號（PTT 已沒有 guest）：設 `RECORD_ALLOW_LOGIN=1`＋
  `PTT_USER`/`PTT_PASS`，或放 `tests/e2e/.ptt-creds.json`。capture 為 article-scoped，寫檔前自動遮蔽登入帳號，
  文章裡出現的自己其他 id 要另外用 `RECORD_REDACT_EXTRA` 指定。細節見下方「錄製」「隱私」。
- **`yarn test:e2e:offline` 含 `offline-firefox` project**（只跑 `selection.offline.spec.js`）：**本機需先
  `yarn playwright install firefox`**。選取／複製類症狀 Chromium 測不出來（見 `docs/enhanced-addon.md` 踩坑 A「終端機的任何祖先都不可有 `user-select: none`」）。

## 為什麼不是單一靜態快照
好讀模式是**互動式翻頁**：靠 `EasyReading._send('\x1b[6~')`（`src/js/easy_reading.js`）主動向 server 要下一頁，
逐頁累進 `termBuf.pageLines`（`src/js/term_view.js accumulatePageLines` + `comment_parse.resolvePageOverlap` 去重：狀態列行號為主、`findPageOverlap` 內文為輔）。
「第一則推文消失 / 樓號錯位」是跨頁累積產生 → 必須忠實重放逐頁節奏。

## 架構（單一錄製源，兩層消費）
```
一次真實錄製 → recorder
   ├─ tests/e2e/cassettes/<name>.json        → Layer1 Playwright 離線重放（真瀏覽器/真渲染）
   └─ tests/unit/fixtures/replay/<name>.page.json → Layer2 vitest 純邏輯（node, 秒級）
```
- **注入點**：stub `window.WebSocket`（不連網、吞 send）讓 app 離線 boot；把 cassette 每頁 recv 餵回
  `App.onData`（`src/js/pttchrome.jsx`，= 真實 parser→termBuf→`<Screen>`）；以好讀自己送出的
  `\x1b[6~`/`\x1b[4~` 當「放下一頁」門控。見 `tests/e2e/helpers/replay.js`。
- **Layer1**：產出真實 DOM → 可跑現有全部斷言（翻頁回歸 / 樓層 / 黑名單 / pusher / 列表）。
- **Layer2**：用 *真實* `resolvePageOverlap`（狀態列行號為主＋`findPageOverlap` 為輔）從「每頁文字快照」
  重建累積（鏡像 accumulatePageLines；快照末列即原始狀態列，可解析行號），純 node 守護去重 off-by-one
  + 重複區塊 + FloorCounter + blacklist。見 `tests/unit/replay_fixture.test.jsx`。

## 檔案格式
cassette（`tests/e2e/cassettes/<name>.json`）：
```
{ meta:{mode:"article"|"list", board, recordedAs:"guest", pages, commentCount, firstCommentAuthor},
  cols:80, rows:24,
  steps:[ {on:"start",recv:"<base64 latin1>"}, {on:"pagedown",recv:...}, ... {on:"end",recv:...}? ] }
```
- `recv` = 錄製時 `App.onData` 收到的 post-telnet bytes（Big5+ANSI），latin1 逐位元組 base64。
- player 立即餵所有 `start`；之後每偵測到 `\x1b[6~`→餵下一 `pagedown`、`\x1b[4~`→餵 `end`。
- `list` 模式只有單一 `start`（pageState 2 列表畫面），重放時 `easyReading:false`。

fixture（`tests/unit/fixtures/replay/<name>.page.json`）：
```
{ meta, pageScreens:[[24列settled文字],...], golden:{comments[], commentCount, firstCommentAuthor} }
```

## 錄製（一次性，連真實 PTT）
環境變數：`RECORD_MODE`(article|list)、`RECORD_BOARD`、`RECORD_NAME`、`RECORD_MAX_PAGES`(預設 12，0=不限)、
`RECORD_SEARCH`(article：'/' 標題搜尋指定文章，過期則拋錯)、`RECORD_END`(article：加錄 End→原生的 'end' step)、
`RECORD_ALLOW_LOGIN`(用 env 帳密登入)、`RECORD_REDACT_EXTRA`("id1,id2" 額外要等長遮蔽的 id，
用於 Fw 轉錄文「※ 轉錄者: <自己另一個 id>」≠ 登入帳號的情形)。
```
# 指定文章（如黃仁勳那篇 #1g8znzQ3，golden 首推 bluebird5566）+ 加錄 End 場景
$env:RECORD_ALLOW_LOGIN="1"; $env:RECORD_MODE="article"; $env:RECORD_BOARD="Stock"
$env:RECORD_SEARCH="黃仁勳喊話增產成功"; $env:RECORD_NAME="stock-huang"; yarn record:cassette
# article（最新一篇）+ End step（供 End→原生 測試）
$env:RECORD_ALLOW_LOGIN="1"; $env:RECORD_END="1"; $env:RECORD_MAX_PAGES="4"; $env:RECORD_MODE="article"
$env:RECORD_BOARD="Stock"; $env:RECORD_NAME="stock-end"; yarn record:cassette
# list（看板列表）
$env:RECORD_ALLOW_LOGIN="1"; $env:RECORD_MODE="list"; $env:RECORD_BOARD="C_Chat"; $env:RECORD_NAME="cchat-list"; yarn record:cassette
```
offline spec 遍歷所有 article cassette 逐卷守門；End 測試自動挑帶 'end' step 的那卷。
- `record:cassette` = `RECORD_CASSETTE=1 playwright test --project=record`（無 RECORD_CASSETTE 會 skip；Yarn v4 portable shell 直接支援行內 env）。
- 錄製器在 `tests/e2e/tools/record-cassette.spec.js`。
- **憑證優先序**：`tests/e2e/.ptt-creds.json`（gitignored，`{"user","pass"}`）> env `RECORD_ALLOW_LOGIN=1` + env `PTT_USER`/`PTT_PASS` ；都沒有就在連線前報錯。
- 頁數上限在 hook 內吞掉超額 `\x1b[6~`（無 race：pageLines 停在已 flush 的頁），控制素材大小/重放時長。
  實測 Stock 12 頁 ≈ cassette 27KB + fixture 44KB；不設上限的盤中閒聊可達 416 頁 / 2.6MB。

### 隱私（CLAUDE.md，公開 fork 必守）—— CONFIRMED 關鍵設計
- **capture 是 article-scoped**：hook 裝在登入*之後*、Enter 前清空 `cur` → cassette/fixture 只含
  「文章 recv（公開內容）」，**不含登入畫面 / 帳號回顯 / 個人化狀態列**。
- 沒有明確允許（憑證檔或 `RECORD_ALLOW_LOGIN=1`）時在連線前就報錯，不會默默用到你的帳號。PTT 不回顯密碼 → 素材不含密碼。
- 寫檔前對 recv + fixture 文字做
  **登入帳號等長 redact**（`(?<![0-9A-Za-z])id(?![0-9A-Za-z])` → `xxxx`，保 byte/欄位對齊）+ `assertNoLeak`
  把關（解碼全部 recv/文字，含帳號即拋錯不寫）。`meta.recordedAs` 一律 `account`（舊卷有 `guest`），不存帳號名。
- **額外遮蔽**：`RECORD_REDACT_EXTRA="id1,id2"` 等長遮蔽「登入帳號以外、文章裡出現的自己其他 id」
  （典型：Fw 轉錄文「※ 轉錄者: <另一 id>」），`assertNoLeak` 一併把關；並自動等長遮蔽所有 **IPv4**
  （轉錄者/「來自: <IP>」會帶發文者個資）。`test-xmen` 卷即用此錄製（帳號 + 轉錄者 id + IP 皆已 redact 成 x）。
- redact 是手動掃描（`redactUser`）：id 須右側非英數邊界；左側認「非英數 / 字串開頭 / Big5 尾位元組」
  （前一位元組 0x40-0x7E 且其前 ≥0x80）。故 article 的「→ 你的id:」「推 你的id:」與 list 狀態列
  「我是<id>」（id 緊貼 Big5「是」0xAC4F，trail 0x4F='O'）都能正確遮成 xxxx → **article / list 用真實帳號皆可**。
- redact 的兩個邊界坑（2026-10 scenario 錄製的把關抓到，都已修＋unit 守護）：
  1. **帳號被 WebSocket 切在兩個封包之間**（「我是my」＋「user]」）：逐 event 遮蔽兩半都不像帳號。
     `debug_recorder_logic#scrubByStream` 把同方向 event 接成串流 scrub 再按原長度切回（等長替換）。
     IPv4 的邊界因此改成「前後不是數字或點」（串流裡 IP 後面可能直接接英文字，`\b` 不成立）。
  2. **帳號左邊是 ANSI 控制序列**（主功能表狀態列 `\x1b[1;31m<id>\x1b[0;30;47m`）：前一字元 `m`
     是英數 ⇒ 舊判準不算邊界。`redactUser` 認 CSI 結尾為左邊界。
- `assertNoLeak` 是最後防線：萬一 redact 漏了就拋錯不寫（`helpers/recording.js` 版會印出命中處前後
  的 bytes、帳號換成 `<ID>`，分得出是邊界判準漏了還是真的出現在內容裡）。實測 stock-huang / stock-end / cchat-list 三卷
  獨立掃描皆 0 洩漏。
- commit 前仍務必 `git diff` 複查產出檔不含帳號 / 本機路徑 / OS 使用者名。文章內容是公開 PTT，可入 repo。

## 跑
```
yarn test:e2e:offline           # 離線重放（stub WebSocket，零網路），斷網/無帳密也全過
yarn test:e2e:offline:adverse   # 同一批 spec，但圖片改成 慢5.2s / 404 / 301 / 混合（見下）
yarn test:unit          # 含 Layer2 重建（無對應 fixture 則 skip）
yarn test:e2e           # 仍連真實 PTT 的 live e2e（共存，--project=live）
```
- `playwright.config.js` 四 project：`preflight`（PTT 連線健檢）、`live`（現有 spec，排除
  offline/tools；`dependencies: ['preflight']`）、`offline`、`record`（亦依賴 preflight）。
- 沒錄過任何 cassette/fixture：offline 文章/增強 spec 與 Layer2 unit **skip**（非失敗）；
  `harness.offline.spec.js` 永遠不需素材（驗離線 boot+onData 渲染）。
- 並行：`workers` 由 `tests/e2e/workers_policy.js#e2eWorkers` 從命令列推導——這輪**全是** `offline*`
  project 才多 worker（本機 `50%`、CI 4、env `E2E_WORKERS` 覆寫——CI 逆境 job 設 8，因為等延遲圖片不吃 CPU），其餘恆 1（live 共用 session 是
  worker-scoped，多 worker＝多登入）。offline project 皆 `fullyParallel: true` ⇒ 每條 test 必須自足
  （自己 `bootOffline`、不共用檔案／port）。守護 `tests/unit/e2e_workers_policy.test.js`。
  實測（16 邏輯核）：offline 三 project 約 2.3 分（原串行約 10 分）、adverse 三桶 8 workers 約 3 分且未撞 DLL 崩潰。

## scenario 卷（`yarn record:scenarios`，2026-10）
一段「要真 PTT 往返」的操作錄成可重放素材，取代 live e2e 的功能測項（live 只剩核心，見
`tests/e2e/README.md`「live 範圍」）。錄製器 `tests/e2e/tools/record-scenarios.spec.js`，
**整輪一次登入**；`RECORD_SCENARIOS_ONLY=a,b` 只錄指定段，失敗段記下來繼續錄下一段（不重登）。
- 機制：產品自己的 DebugRecorder（`tests/e2e/helpers/recording.js`）錄雙向 bytes → 從錄製器送出的
  第一個 Ctrl-L 起切成 cassette（`toScenarioCassette`：首幀＝`start`）→ 每個 send 一個 step；
  `classifySend` 認得的鍵是具名 step，其餘 `on:'raw'`＋`send`（base64 原始 bytes）。
- 格式：`{ meta:{mode:'scenario', scenario, board?, aid?, keyword?, prefs, recordedAs}, cols, rows, steps }`。
  `mode:'scenario'` ⇒ `findCassettes('article'|'list')` 不撿，逐卷 spec 不受影響；spec 以
  `loadCassette('scn-<名稱>')` 指名載入。
- 重放：`helpers/replay.js#bootScenario`（baseline prefs＝錄製前 `resetSession` 那組 ＋ `meta.prefs`）→
  `replayListCassette`（門控在 stub WS 送出層，`raw` 逐位元組比對、兩邊剝交易尾 `\f`）。
  進度用 `waitFed(page, n)`。**兩個列表接管 pref（`enableEasyReadingList`／`enableBoardListSmoothScroll`）
  在錄製時都是開錄之後才開**（engage 的預讀 jump 才會在素材裡）⇒ `bootScenario` 一律先關，spec 首幀後自己開。
- 錄製紀律（違反＝重放對不上、卡在某一步 timeout）：
  1. prep（找文章、撈 AID、進板）**不錄**；開錄後先送 Ctrl-L 拿首幀。
  2. 每個動作前後 `waitWireQuiet`（錄製事件數靜止＋settle 計時器清空＋背景佇列 idle）。重放端回應是
     瞬間到的，錄製時讓使用者鍵與背景補頁交錯，送出順序就對不上。offline spec 照同樣節拍操作。
  3. 沒在錄的 prep 階段要先 `installRecvCounter`，不然 `waitWireQuiet` 看不到「回應還在路上」。
- 素材是快照：錄到什麼就是什麼（例：`scn-aid-back` 第一次錄到的原文剛好是置底的信箱轉錄文，
  抓出 `findLocalPostAid` 的 bug，見 `docs/deep-link.md`「本篇 AID 的兩條取得路徑」第 3 條）。
  產品端修改會改變送出的 bytes 時（例：免費 AID 路徑改成按 Q），對應的卷要重錄。

| 卷 | 內容 | spec |
|---|---|---|
| `scn-er-help`／`scn-er-reply`／`scn-er-seekback` | 好讀 h 說明、r 回應至（需帳號）、`:N` 往回跳 | `er_function_mode.offline` |
| `scn-list-bracket` | 列表好讀 `]`（A 類凍結交易） | `scenario_navigation.offline` |
| `scn-aid-back`／`scn-aid-back-search` | AID 跳文 → 返回（列表好讀開文／`/` 搜尋結果開文） | `scenario_navigation.offline` |
| `scn-deep-link` | hashchange deep link 完整落地＋F2（需帳號） | `deep_link_landing.offline` |
| `scn-boardlist-class`／`scn-board-search-prompt` | 分類看板子清單平滑捲動、按 s 搜尋 prompt | `board_list.offline` |
| `scn-board-note-movie` | 看板列表 ⏎ → Android 動畫進板畫面＋pressanykey → 文章列表（80×48，**首幀合成**：原檔首幀是使用者的我的最愛）；`scn-board-note-select` 全合成（主功能表→s→選擇看板 prompt），spec 把它接在前者的 recv 前面 | `board_note_skip.offline` |

## live 錄製檔分流（`yarn triage:recordings`）
live 核心只驗幾個畫面；這個工具把整卷 live 錄製檔**每一幀**都驗一次，紅幀自動切成待轉素材。
零網路零登入（project `offline-triage`，同 offline 硬斷網），live 跑完隨時可跑、可反覆跑。
- 入口 `tests/e2e/tools/triage-recordings.spec.js`，一卷一條 test；有紅幀 ⇒ test 紅（exit code 即結論）。
  輸入預設 `tests/e2e/__recordings__/`；env `TRIAGE_RECORDINGS=<檔或目錄>[,…]` 可指定別的
  （例：使用者給的 `ptt-debug-*.json`）。**不在 `test:e2e:offline` 裡**（會寫檔）。
- 幀：`rec.cassette` 每個 step 的 recv 以 `ESC[?2026l`（pfterm sync frame 結尾，`docs/pttbbs-screen-protocol.md` §1.1「Synchronized Output」）切；沒有 ESU 的尾巴
  自成一幀。逐幀 `App.onData` 直餵、等 notify／settle／BSU 保險絲清空，再跑 `screenSanity`，門檻
  `screen_sanity.js#sanityViolations`（與 live、offline 共用唯一真相源）。
- 只驗**終端機渲染鏈**：接管畫面的 pref 全關（`SCENARIO_BASE_PREFS`），因為錄製檔的 send 是當時按的鍵，
  新開的 app 不會自己再按 ⇒ 好讀累積、列表好讀捲動視窗這類「client 送鍵才長得出來」的畫面不在範圍。
- **第一個整頁重繪之前的幀不驗**：錄製是中途開始的，沒被寫到的格子不是真畫面（Big5 lead 配舊空白＝假 decodeFail）。
- 切點（`recording_triage.js#cutCandidates`）：
  - `clear`＝幀內含 `ESC[H ESC[2J`（`pfterm.c#fterm_rawclear`，redrawwin／Ctrl-L 都走它）。CONFIRMED：從這裡餵空白終端機得到同一畫面。保底切點。
  - `home`＝幀以 `ESC[H` 起頭。pfterm 的翻頁 diff 也常從 home 起 ⇒ **不保證整屏**，只當較短切段候選：
    runner 在新頁面只餵該段，buf 逐格指紋相同且違規重現才採用（最多試 4 個），否則退回 clear。
  - 實況：PTT 很少送 `ESC[2J`（一卷 live 常只有進板那一次），所以段可能很長（數百幀），但保證可重現。
- 併段：連續且違規種類相同的紅幀併成一段，只切第一幀；一卷最多切 5 段，其餘只計數（`omittedRuns`）。
- 產出（`tests/e2e/cassettes/pending/`，gitignored；`findCassettes` 不掃子目錄）：
  - `<錄製檔名>--f<幀>.json`：`meta.mode:'pending'`（任何 spec 都不會誤撿），`steps[0].on:'start'`，
    中間 step 保留 `on/num/send`（`bootScenario` 可門控），末段 recv 截到紅幀為止。
  - `<錄製檔名>.list.json`：每段的 `frame`／`step`／`t`（餵 `yarn debug:screens <錄製檔> <t>`）／`test`
    （所在 live test，取自 `test.begin/end` 標記）／`violations`／`cut`／`reproduced`／`sameBuf`／`detail`。
  - 重跑時先清掉**該卷**上一輪的產物；全綠＝只清不寫，連目錄都不建。
- 隱私把關（`writePending`，全部在記憶體過完才落地，任一段失敗整卷不寫）：env 帳密**對串流**再 redact
  （同 `scrubByStream` 理由）→ `assertNoLeak` → 本機家目錄／OS 使用者名稱不得出現在輸出文字
  （`assertNoLocalInfo`；source 只寫 basename）；清單明文同樣 redact＋把關。env 沒 `PTT_USER` 時只能靠
  錄製當下的 redact（會印提示）。
- 待轉 → 正式素材：讀 `.list.json` 與 `debug:screens` 確認是本專案的 bug（不是 PTT 端寫壞，例 `docs/pttbbs-screen-protocol.md` §11.1.1）→
  改名搬進 `cassettes/`、`meta.mode` 改成 spec 要的值、補 golden meta → 寫紅的 spec → 修綠。
  入 repo 前照「使用者 Debug 錄製檔 → cassette」人工複查隱私。
- 守護：`tests/unit/recording_triage.test.js`（切幀／切點／切段／時間對應／把關）、
  `tests/e2e/offline/recording_triage.offline.spec.js`（scn 卷合成錄製檔：乾淨卷零產出；注入
  `0x81 0x30` 壞幀 ⇒ 恰好紅在該幀、切段重現、寫出的素材自足重放）。

## 使用者 Debug 錄製檔 → cassette
使用者在「設定 → 關於」開 Debug 錄製模式錄下的檔（`ptt-debug-*.json`，schema 見
`src/js/debug_recorder_logic.js`）內建 `cassette` 欄位（`meta.mode:'debug-derived'`）：
- 直接取 `json.cassette`、把 `meta.mode` 改成 `article`/`list` 後存進 `tests/e2e/cassettes/`
  即可被 offline spec 撿到重放（`debug-derived` 預設不會被 `findCassettes` 誤撿）。
- `events` 為完整雙向時間序（send/recv/log + 每事件狀態快照），修 bug 時人工閱讀用。
- 限制：導出用 send 反查鍵表（`classifySend`），非翻頁類按鍵會標 `on:'raw'`（replay.js
  不認得，需人工裁剪或只取 start~pagedown 段）；下載前已自動 redact 已知帳密/IP，但
  **手動鍵入的密碼無法偵測**，入 repo 前務必人工複查。
- 存進 `cassettes/` 後**必須補齊 golden meta**（`commentCount`／`firstCommentAuthor`，
  article 卷）：逐卷測試 `easy-reading.offline.spec.js` 直接拿它們當斷言基準，缺了會
  `expect(undefined)` 紅。
- 實例：`ask-urlline-blank.json`（2 頁 5 推）——
  唯一能重現「非媒體連結佔位盒留下假高度」的素材，見下方「素材選用」。
- 實例：`ask-aid-wrap.json`（2 頁 10 推）——守護
  「跨行 AID 接合」：末兩則同作者推文是 `#1gU3wwNZ` ＋ 下一則開頭的 `(Browsers)`。
  **刻意保留 `mode:'debug-derived'`**（不改成 `article`）⇒ `findCassettes('article')`
  不會撿它、逐卷 spec 一律不受影響，只由 `aid_wrap.offline.spec.js` 以
  `loadCassette('ask-aid-wrap')` 指名載入。裁剪方式：丟掉列表 step 與跳轉失敗留下的
  `on:'raw'` step（`replay.js` 不認得 raw），把文章第一頁那步的 `on` 改成 `start`。
- 實例：`pttbug-body-urlwrap.json`（1 頁 7 推）——守護
  「內文跨行連結」（`src/js/body_wrap.js`）：`※ 文章網址` 那行被切成兩列（左列收在
  col 77、右列 `404.html` 從 col 0 起）。這裡**改成 `mode:'article'`**（與 `ask-aid-wrap`
  相反）：它是乾淨的單頁文章，讓逐卷 spec 一起跑得到，等於多一份免費覆蓋。裁剪方式：
  丟掉列表那個 `on:'jump'` step，只留文章頁並把 `on` 改成 `start`（文章頁自己就是整屏
  首繪 —— `ESC[H` 起、每列都有 clrtoeol，單獨餵就是乾淨的一頁）。
  **那個版面是 PTT 端寫檔的 bug，不是新 spec**（依據見 `docs/pttbbs-screen-protocol.md` §11.1.1）。
- 實例：`cchat-many-images.json`（4 頁 10 推、30 張 imgur 圖，
  好讀 normal 總高約 2.4 萬 px）——**28 列終端機**錄的。`replayCassette`／`replayListCassette`
  會先依 `cassette.rows`／`cols` 設定終端機大小（`helpers/replay.js#applyCassetteTermSize`，
  走 `onValuesPrefChange` 整組套用；80×24 不動作），`splitFrames` 的狀態列切點也跟著列數走。
  不設的話超出的列被夾到最後一列，這卷逐卷 spec 會 11 條全紅（推文數 0）。`mode:'article'`，
  逐卷 spec 都跑得到。裁剪：丟掉列表 `jump` step，`open` 改 `start`。首推 `KNTS` 是大寫：
  比對 `data-pusher`（小寫正規化）或列文字時兩邊都要轉小寫。
- 守護測試：`tests/unit/redact.test.js`、`tests/unit/debug_recorder_logic.test.js`、
  `tests/unit/debug_recorder.test.js`、`tests/e2e/offline/debug_record.offline.spec.js`。

### 背景自動錄製（最近 3 分鐘）
難重現的 bug 等發現時才按錄製已經來不及。pref `enableBgRecord`（設定 → 關於，**預設開**；錄製鈕是另一個 pref `enableRecordButton`，也預設開）
讓同一個 `DebugRecorder` 以環形緩衝模式常駐，只留最後 `RING_WINDOW_MS`；「⋯」裡的
「存下最近 3 分鐘」或指令面板「錄製」＝ `snapshot()` 下載，錄製器照樣繼續錄。
- **檔頭一定是完整畫面**：每 `RING_KEYFRAME_MS`（20s）在 recv 前把當下畫面寫成一筆合成 recv
  （`key: true`，`debug_recorder.js#screenKeyframe`：逐列 CUP＋`ansiCmp` 色碼，最後還原捲動範圍、
  游標、目前 SGR）。裁切只裁到關鍵幀上 ⇒ `debug:screens`／`json.cassette` 從第一筆就解得出整頁，
  窗口實際 3:00～3:20。parser 卡在半條序列、或 DEC 2026 一幀沒畫完時不拍（等下一包）。
- **只在變了才記的現況 log**（`RING_STICKY_TAGS`：`record.start`／`article.context`／`appBar`／
  `list.filter`）被裁掉時，最後一筆搬到新檔頭。新增這類 log 要補進清單。
- **任何時刻只有一個錄製器**（兩個都 monkey-patch `onData`，停止順序錯就還原錯）：
  背景錄製中按錄製鈕 ＝ `promote()` 成完整錄製（前面三分鐘一起帶進檔）；手動停止後若 pref 仍開，
  補開新的背景錄製器。`isDebugRecording` 只代表手動錄製（錄製鈕紅色）。
- 重連換了 conn 物件：`App._attachConn` 呼叫 `recorder.attachConn`，送出改錄新連線（手動錄製同受益）。
- **成本**（真 Chromium 量測，`cchat-many-images` 卷）：每筆收發多 ~1.3µs（state 快照＋push），
  `onData` 整體量不出差異；關鍵幀 ~0.08ms、20 秒最多一張；裁切每秒最多一次；**沒有計時器**，
  閒置時零喚醒、不耗電。**背景模式不准量版面**（預設常駐，手機捲動時每幀一次就看得出耗電）：不做 `cursor.geom`
  （`wantsGeometry`），渲染鏈的 log 只記發生了什麼、不量高度（`diag.js#diagMeasuring`），捲動位置每
  `RING_SCROLL_EVERY_MS` 最多一筆、停下來（`scrollend`）再補一筆。要逐幀軌跡就按手動錄製。
  記憶體：一般瀏覽三分鐘約數百 KB，保險絲 `RING_MAX_BYTES` 8MB（超過就提早裁到下一張關鍵幀）。
  存檔那一下才序列化（重度三分鐘約 3000 筆、~50ms）。
- **密碼不進緩衝**（從開站就在錄 ⇒ 登入那段一定在裡面，而存檔時的 redact 只認得 prefs 裡的帳密）：送出的當下
  看畫面，登入畫面（看得到代號／驗證碼提示）或游標前面在問密碼、驗證碼 ⇒ 打的字換成一個 `x`，控制鍵照留
  （`debug_recorder.js#secretInputOnScreen`、`debug_recorder_logic.js#maskTyped`；手動錄製同一套）。存檔時再用自動登入
  手上那組帳密＋登入後認出的帳號遮一次。新增會問密碼的畫面，提示字不在 `SECRET_PROMPT_RE` 裡要補。
- 守護：`tests/unit/debug_recorder_ring.test.js`（裁切規則、關鍵幀 round-trip、錄十分鐘後存檔解回
  當下畫面）、`tests/unit/debug_record_control.test.js`（單一錄製器的轉換）、上面那支 offline spec。

## 素材選用（逐卷測試的前提，選錯＝測試恆綠）
逐卷 spec 會把 `cassettes/` 裡每一卷都跑一遍，但**不是每卷都能重現每個 bug**：

| 測試 | 前提 | 選錯的後果 |
|---|---|---|
| `lazy_preview_blank.offline.spec.js`（非媒體連結不留高度） | 文章夠長／夠多圖，把「※ 文章網址」那列推出 lazy 卸載邊界 | 短文（`test-xmen`）整篇都在視野內、從不卸載 ⇒ 佔位盒永不釘高度 ⇒ **恆綠**（實際踩過） |
| `lazy_preview_enlarge_blank.offline.spec.js`（放大態釘的高度不留到縮小態） | 多圖且**放大後**總高足以把上方佔位盒推出 6000px 卸載邊界（`stock-end` 9 張圖：實測放大態釘住 8 個、最高 908px） | 圖太少／太短 ⇒ 放大態從不卸載 ⇒ 恆綠。spec 內以 `pinnedWhileEnlarged > 0` 硬紅擋住此情形 |
| `easy-reading.offline.spec.js` 掉頁自癒 | **≥2 個 `pagedown` step**（吞的是「中間」頁） | 只有 1 個 pagedown 的卷吞掉即只剩第一頁，沒有中間頁可自癒，前提不成立 |
| `mouse.offline.spec.js`「上半／下半＝捲動一頁」 | 可捲距離 > 一次翻頁（`chh × _turnPageLines`）**且在該 profile 下成立** | 短文在逆境桶塌陷後可捲距離 < 一次翻頁 ⇒ 退化成「捲到底」而不是「捲一頁」，`toBeGreaterThan(0)` 照樣綠（見下方「逆境桶下的捲動類斷言」） |

新增素材後請照「回歸捕捉力驗證」那節，實際把修復還原一次確認會紅。

## 回歸捕捉力驗證（關鍵，證明素材真能守門）
錄好 cassette 後：臨時改壞 `comment_parse.findPageOverlap`（或 stash 第一則推文修復 commit），
`yarn test:e2e:offline` + `yarn test:unit` 必須**變紅**（首推作者缺席 / commentCount 不符 / 樓號錯位）；
復原後轉綠。

## 重放的兩個結構性盲點（選 spec 落點前先讀）

1. **`replayCassette` 對「byte 有沒有真的上線」失明。** 它 monkey-patch `easy_reading._send`
   當門控，餵下一頁的條件是「**`_send` 被呼叫**」而不是「byte 到了 socket」。所以任何掛在
   `_send` **下游**的閘門（例：`term_view._send` 的 `adoptUserBytes`）把 byte 吞掉時，文章類
   cassette 照樣一頁一頁餵下去 ⇒ **全綠**。實例：`78c276a` 引入「每篇文章開頭卡 620ms」的
   回歸，那一輪 offline e2e 320 條全綠（根因見 `docs/easy-reading.md`「送鍵閘門」）。
   ⇒ 要驗 wire-level 行為就用 `replayListCassette`（門控走 stub WS 的真實 bytes）或直接量
   `window.__replay.sent`，不要用「某個出口函式被呼叫」當斷言。
   連帶：那個 override **必須 `return origSend(data)`** —— `_send` 的回傳值是「有沒有上線」，
   吞掉它會讓好讀永遠判成送不出去。
2. **列表 cassette 開文章時，文章好讀不會自動接手。** `cchat-list-nav` 的跳號落點幀
   **底列是空白**（jump park，協定 §4✚/§6）⇒ `pageState` 判 0 ⇒ 開文的 settle 序列是
   `2 → 0 → 3`，而 `nextEasyReadingState` 要的是 `prev === 2 || 1` ⇒ 不開好讀
   （實測 `d:[{settled:0,prev:2},{settled:3,prev:0}]`、`useEasyReadingMode:false`）。
   真 PTT 上那一幀底列仍是列表的功能鍵列（`pageState` 2）所以會接手 —— 這是**素材差異**，
   不是產品 bug。⇒ 任何「文章好讀從列表自動接手」的行為只能靠 unit＋live e2e，別在這裡
   加恆綠的 spec。
   **但「不會接手」不是保證**（2026-09-24 實測）：機器忙時 settle 的切法不同，
   `cchat-list-nav` 的門控 smoke 有時會 `enter easy reading`。好讀一旦接手，
   **`waitFed(n)` 只代表 recv 進了 parser，不代表好讀已退場** —— 退文後緊接的 PageUp
   若趕在 `buf.startedEasyReading` 清掉之前，會被 `easyReading._onKeyDown` 當成文章內
   捲動吃掉（零 byte）⇒ 門控永遠等不到、60s timeout。同一支 smoke 另一個同形的坑是
   `enableEasyReadingList` 預設開、engage 非同步，搶在 PageUp 之前 engage 就變成本地
   pgup。兩者都是**時紅時綠**，本機要 `--repeat-each=24 --workers=6` 才抓得到。
   ⇒ 列表 cassette 的鍵盤 smoke：**顯式關掉 list 好讀**，且**退文後按鍵前等
   `!buf.startedEasyReading`**（該 frame `pageState` 仍是 0，不能拿它等）。

## 離線網路（`installOfflineNetwork`）—— 「零網路」的另一半
`stub WebSocket` 只擋掉 **PTT 連線**。行內開圖（`ImagePreviewer`）拿到的是 cassette 裡
**真實文章的真實圖床網址**，瀏覽器照樣會去連 `i.imgur.com`／`pbs.twimg.com`／`i.urusai.cc`。
故 `bootOffline()` 另裝 `installOfflineNetwork(page)`（`helpers/replay.js`），把所有非本機
請求改由本地 fixture 回應。

| 分類 | 判準 | 回應 |
|---|---|---|
| `passthrough` | 非 http(s)／host ∈ {localhost,127.0.0.1,::1} | 不進攔截層 |
| `image` | path+search 命中 `\.(jpe?g\|png\|gif\|webp\|bmp\|apng\|avif)($\|[?#:])` | 依**圖片載入情境**，見下節（預設＝`tests/e2e/fixtures/preview.png`，800×600 `image/png`，秒回） |
| `imgur-album` | host `api.imgur.com` | 假 JSON，兩張 `i.imgur.com/offline*.png` |
| `flickr` | host `api.flickr.com` | 假 photo JSON |
| `blocked` | 其餘（youtube/twitch embed、未知 host） | 404 空身（iframe 的 `load` 與 status 無關，仍觸發） |

- 純函式 `classifyOfflineRequest` 守護在 `tests/unit/offline_network_route.test.js`。
- 「零外流」是**三層**，不是一層（2026-08-28 事故後補齊，見下方 CONFIRMED）：
  1. 述詞 route（`installOfflineNetwork`）——正常路徑全部本地回應。
  2. 轉址終點鑄在保留域（`offline_images.js#GONE_ORIGIN`）——**不得**沿用原址 origin。
  3. 瀏覽器層硬斷網（`playwright.config.js#OFFLINE_NO_NETWORK`）——所有 offline project 的出口
     指向連不上的 proxy，localhost bypass。靜態守護 `tests/unit/e2e_offline_no_network.test.js`。
- 證據來源有兩份，語義不同，別混用：
  `offlineServedUrls(page)` ＝**被離線規則接住的**請求；
  `offlineExternalUrls(page)` ＝**頁面實際發出的**每一筆非本機請求（由 `installOfflineNetwork`
  自己掛 `page.on('request')` 記錄，所有 spec／所有 profile 通用）。兩者的差集＝逃出 `page.route` 的。
  `easy-reading.offline.spec.js` 的行內開圖測斷言該差集為空（拿掉路由即紅）；
  `image_load_conditions.offline.spec.js` 的 301 那條另外釘住「`__offline-gone__` 的請求只能落在 `GONE_ORIGIN`」。
- **影片副檔名刻意不給 fixture**：現有 cassette 無直連影片。日後錄到影片素材會以
  「`video` 未 `loadeddata` → `display:none` → 等不到 visible」紅出來，屆時補一支最小 mp4。

### 圖片載入情境（profile / scenario）

`helpers/offline_images.js`。**profile** ＝一整輪測試的設定，**scenario** ＝單一 URL 實際拿到的
回應。決定性：固定延遲、URL 的 FNV-1a 雜湊分桶，無隨機／無順序相依。純函式守護
`tests/unit/offline_image_profile.test.js`（含分桶結果的鎖定值）。

| scenario | 回應 | 產品端 |
|---|---|---|
| `cache` | 立即 `preview.png` | 秒開（＝本地快取命中，本層引入前的唯一行為） |
| `slow` | 等 `SLOW_IMAGE_MS`（預設 **5200**，`OFFLINE_SLOW_IMAGE_MS` 可覆寫）後 `preview.png`；同一頁已經載完過的網址再要一次只等 **1000** | 期間維持 `.previewLoading`；終局 DOM 與 `cache` 相同 |
| `broken` | `404` + **空 `text/plain`** | 候選耗盡 → `.previewError`；佔位盒不得被釘高度 |
| `redirect` | `301` → `https://offline-gone.invalid/__offline-gone__/<n>.png`（該路徑一律 `broken`） | 圖拿不到 → `.previewError` |

profile 取值：`cache`（預設）／`slow`／`broken`／`redirect`／`mixed`（四桶決定性分派）。
解析優先序 **env `OFFLINE_IMAGE_PROFILE` > Playwright project 名 > `cache`**
（`offline-slow`／`offline-broken`／`offline-mixed`；用 project 名而非 env 才不必引入 cross-env）。
單一測試可用 `bootOffline(page, ptt, { imageProfile })` 直接指定。

同一張圖第二次只等 1 秒：Playwright 攔截時 HTTP 快取是關的，佔位盒一重建就重新下載，真實瀏覽器是從快取拿。不縮成 0 是為了保住
「重建之後版面才位移」。驗過（2027-01-02）：把 `waitPreviewsSettled` 換成固定等 300ms，slow 桶新舊兩種延遲紅的是同樣那 8 條。

三條硬性不變量（改這層之前先讀）：
1. **決定性**。逆境 profile 的用途是把偶發紅變成**必現紅**，它自己不可以是不確定的。
2. **轉址鏈一跳即止**：終點帶 `/__offline-gone__/` 前綴，`imageScenarioFor` 看到就回 `broken`。
   終點的 **origin 固定是 `https://offline-gone.invalid`**（RFC 2606 保留域，永不解析），**絕不可沿用原址** ——
   理由見下方 CONFIRMED 的第三條。
3. **`broken` 的 body 不得是可解碼的圖**。`<img>` 不看 HTTP status，body 能 decode 就 `onLoad`
   ——「imgur 的 404 頁身也是一張 PNG」正是靠這個假綠了很久。

CONFIRMED 事實（實測，別再重驗）：
- **產品端沒有圖片載入 timeout**。`ImagePreviewer` 只有 onError 驅動的 backoff 重試
  （`MAX_RETRIES_PER_CANDIDATE=2`、`RETRY_BASE_MS=300` ⇒ 每候選 1+2 次、300/600ms），
  候選耗盡才 `.previewError`。**永遠 hang 的請求會永久停在 `.previewLoading`。**
  唯一有 timeout 的是 imgur 型別探測（`imgur_probe.js`，3s abort）。
- **Chromium 會跟隨 `route.fulfill` 吐出的 301，但那一跳不再經過 `page.route`**
  （2026-08-28 更正；08-27 曾誤判成「不會跟隨」）。從測試這一端看到的現象與「不跟隨」**一模一樣**
  ——handler 只被打到一次、`offlineServedUrls` 裡沒有終點、`<img>` 直接 onerror——但那筆請求
  是**真的送上公網**的。所以 `redirect` 情境驗得到的仍只是「圖床回 3xx ⇒ 圖拿不到」，
  **驗不到**「跟隨轉址後再 404」；斷言照實際能觀察到的寫。
- **這就是轉址終點的 origin 絕不可沿用原址的原因。** 原本沿用，而產品預設 `useImgurProxy:true`
  會把 imgur 網址改寫成自架 Worker 位址（`src/js/image_proxy.js`）⇒ 終點被鑄在正式基礎設施上，
  每輪 offline e2e 都真的去打它。發現方式是 Cloudflare access log 出現
  `GET https://ptt-imgur-cache.…workers.dev/__offline-gone__/783.png`（`fnv1a` 對得上，逐字吻合）。
  同一機制也對 `i.imgur.com`／`pbs.twimg.com`／`i.urusai.cc` 等圖床發出真實請求，只是看不到別人的 log。
  修法＝終點固定 `GONE_ORIGIN`（保留域）＋ 瀏覽器層硬斷網（見上方「零外流」三層）。
  當時所有守門全數漏接：零外流斷言只跑在 `cache`／`slow` 兩個**永遠不吐 301** 的 profile；
  轉址鏈斷言只看 `served`（終點從未進 served ⇒ 恆為空轉）；unit 甚至反過來斷言「終點與原址同 origin」。

### 逆境 project 與 CI job

`yarn test:e2e:offline:adverse` ＝ `offline-slow` + `offline-broken` + `offline-mixed`，
CI 另開平行 job（`.github/workflows/test.yml`）：`test-e2e-offline-adverse-bucket` 是 matrix，每桶一個 job（`--only=<桶>`，slow 再以 `--shard` 拆兩片；slow 8 workers／broken、mixed 4 workers），再由收斂 job `test-e2e-offline-adverse` 扛 required check 名稱。本機 runner 照舊串行（Windows 限制）。`offline` 本身也拆成 `test-e2e-offline-shard`（`--shard=1/4`…`4/4`）＋收斂 job `test-e2e-offline`。片數怎麼定見 `docs/ci-troubleshooting.md`「CI 耗時」。
清單在 `playwright.config.js` 的 `ADVERSE_LAYOUT_SPECS` / `ADVERSE_IMAGE_SPECS`：

| Tier | 內容 | 跑哪些 profile | 理由 |
|---|---|---|---|
| A `ADVERSE_LAYOUT_SPECS` | 版面／座標敏感，但與圖片**成敗**無關（mouse、pusher_highlight、blacklist_quick_add、comment_merge、enhance）。清單裡的 spec 必須走 `bootOffline`／`installOfflineNetwork`，否則 profile 沒作用、三桶只是重跑（守護 `e2e_layout_settle.test.js`） | slow / broken / mixed | 斷言語義完全不變，三種都成立才算穩 |
| B `ADVERSE_IMAGE_SPECS` | 主題就是圖片本身（lazy_preview_*、easy-reading） | 只跑 slow | 「圖有高度」是它們的前提；`broken` 下語義會變，那條路徑由 `image_load_conditions.offline.spec.js` 專門驗 |

`image_load_conditions.offline.spec.js` 刻意**不在**逆境清單裡：它自己逐條指定 profile
（明確傳入優先序最高），放進去只會原封不動再跑一次。

實測（2026-08-27，本機 Windows／chromium）：`offline` 215 passed **6.3m**、
`offline:adverse` 189 passed **10.4m**（連跑兩輪結果一致）。CI 上這兩個 job 平行跑，牆鐘時間不變。

**捕捉力已驗證**：把 `pusher_highlight.offline#commentRow` 還原成「捲完立刻量 → 用舊座標點」，
`offline-slow` 與 `offline-mixed` 各 3 條**全紅**。這就是這套逆境 profile 存在的理由。

第三個層次 `scrollIntoViewStable`（捲到中央 → 等停 → 確認**仍在視窗內**，否則重來）是實作時
被逆境抓出來才補的：只做一次「捲 → 等 → 量」會拿到一個**穩定但已經捲出視窗**的 rect
（`offline-mixed` 下量到 y=1090，視窗只有 720 高），之後 `elementFromPoint` 回 null。

### 本機跑 adverse 的 worker 崩潰（Windows，環境問題）

2026-08-29 本機連兩次跑 `yarn test:e2e:offline:adverse`，跑到第四個 project
（`offline-mixed`，約第 174～181 條）整個 worker 掛掉：

```
Error: worker process exited unexpectedly (code=3221225794, signal=null)
```

`3221225794` ＝ `0xC0000142` `STATUS_DLL_INIT_FAILED` —— **新進程連 DLL 都初始化不了**
（掛掉的是 Playwright 的 node worker，而且是啟動當下就死），不是被測 code 的問題。
判準（三個一起看，缺一就要往 code 查）：

1. 失敗訊息是上面那行，**沒有任何 AssertionError／Test timeout**；
2. 失敗案例的耗時是 `0ms`（worker 死掉時把它排隊中的 case 一起標紅）；
3. 同一批 spec 在 `yarn test:e2e:offline`（一般情境）全綠。

成因是一輪連續開關上百個 Chromium（每條測試一個 page ＝ 一個 renderer 進程；前面剛跑完整包
offline 更容易踩）耗盡 Windows 單一桌面 session 的 desktop heap／handle。

**處置已自動化**：`yarn test:e2e:offline:adverse` 現在走 `scripts/run-adverse-e2e.mjs`
（不再是一句 `playwright test --project=a --project=b --project=c`）：

| 手段 | 內容 |
|---|---|
| 分批 | 一桶一個獨立 playwright 進程。批次結束＝playwright 與所有 Chromium 完全退出，OS 才真的回收 |
| 冷卻 | 批次間隔預設 5s（env `ADVERSE_COOLDOWN_MS`） |
| 共用 dev server | 腳本自己起一次 vite，各批靠 `reuseExistingServer` 附上去，不反覆啟停 |
| 條件式補跑 | **只有**命中崩潰指紋（`worker process exited unexpectedly` ＋ `3221225794` ＋ 零 AssertionError／Test timeout）才用 `--last-failed` 補跑一次；真斷言失敗**永不重試** |
| 本機不錄影 | 逆境三桶 `video: process.env.CI ? 'retain-on-failure' : 'off'`（`ADVERSE_USE`）。`retain-on-failure` 是**每條都在錄**、只有失敗才留檔 ⇒ 189 條就是 189 份 screencast 通道與暫存檔 handle |

exit code 刻意分三種：`0` 全綠｜`1` 有真失敗（往被測 code 查）｜`2` 環境崩潰或沒跑完（**不要**改被測 code）。
逃生門：`--only=offline-slow,offline-mixed`（挑桶，逗號分隔）、`--batch=spec`（每支 spec 各一個
playwright 進程，最保守；實測只多付約 0.4m）、`--no-retry`。每批結束會印當下 `chrome.exe`／
`node.exe` 進程數（只讀不殺），下次再崩時可直接看是不是孤兒累積。

**已排除的方向（別再重想一遍）**：重用 BrowserContext 省不到進程 —— context 不是進程，一個
**page** 才對應一個 renderer process，共用 context 但每條仍開自己的 page，進程數完全不變。
真能減進程的是重用 **page**，但 `tests/e2e/offline/` 有 183 處 `bootOffline`／`installReplay`
全依賴「每條全新 boot ＋ `addInitScript` 在 `goto` 之前覆寫 `window.WebSocket`」，而 init script
**加了無法移除** ⇒ 共用 page 會讓那些 stub 疊加。要走得先把 cassette 供給改成 `exposeBinding`，
屬中型重構且會波及跑得好好的 215 條一般 offline，**目前不做**。

實測（2026-08-29，本機 Windows／chromium，分批後）：`offline-slow` 85 條 5.7m、`offline-broken`
52 條 2.1m、`offline-mixed` 52 條 3.0m，合計 189 條約 10.8m（與分批前的 10.4m 同量級），全綠。

### 媒體測試不准用 `test.skip` 吸收訊號

外部圖床時代，媒體相關測試裡塞了不少 `test.skip`（`loaded imgs = 0`、`enlarge did not
apply`…）當防禦，避免圖載不到就假紅。**圖改本地 fixture 後這些防禦全部失效** —— 圖必定
載得到，所以那些狀況一律是真 bug，已改為硬失敗（`expect(r.error).toBeUndefined()`）。
新增媒體測試時比照辦理，別再用 skip 吸收訊號。

適用性判斷則移到**產生測試之前**：`easy-reading.offline.spec.js` 以 `withImages`
（掃 cassette 內文找圖片連結，iframe 類不算）決定要不要為該卷生成「點圖縮放」測試。
不適用的卷根本不出現在測試清單裡，而不是跑起來才 skip —— 後者在報告上看起來像覆蓋
漏洞，也會把真問題混在同一個 skip 理由裡。素材整組為空時才留一個顯式 skip 標記。

### 前提不可以由「載入節奏」決定（2026-09-05 CI 紅）

`inline_preview_mount_collapse.offline.spec.js` 的前提是「找得到一個已卸載、只剩替身盒
頂著、而且目前尺寸模式的高度從沒量過的佔位盒」。原版用兩個**時序決定**的位置去湊出這個狀態，
兩個都會飄（下表）。2026-10 延遲載入的預載／遲滯邊界修好後，**normal 模式在結構上做不出
決定性的候選**：重放當下圖還沒撐開、整篇很短，所有盒子都在預載範圍內先在 normal 下掛上，
哪幾張在被推出邊界前載完（＝量到 normal 高度）取決於載入時序（`cchat-many-images` 實測
候選集合隨負載變動）。改用第三種模式「倍率」：文末放大 → 放大態由頂走到底（前段被卸載）→
文末縮小＋倍率列 ＋（真 hover／click）—— 倍率模式到最後才進入，前段那幾張必然沒量過。
準備動線用秒回的圖、量測前才 `setPageImageProfile(page, 'slow')`（整趟都慢要 90 秒，2026-12-29 前）。
另兩點：捲回前以 CDP `Network.setCacheDisabled` 讓掛載真的走 slow 網路（記憶體快取命中時
「讀取中」那段不存在，突變也綠）；條件 a 改成「內容層為空」（預載會讓視野外的盒子在讀取中、
沒有媒體卻已掛載）。

| 原作法 | 為什麼會飄 | 改成 |
|---|---|---|
| 由上往下逐格掃到「有圖載出來」才停，在那裡點放大 | 停在第幾格取決於當下載入節奏；而停點決定了**哪幾張圖被量過 normal 高度**（`pinned[normal]`）＝候選的排除條件 | 捲到由素材決定的位置（2026-09 為 `gotoFirstSlot()`，現為文末 `gotoBottom()`）再點 |
| 點縮小之後就地找候選 | 縮小那一下整頁高度塌好幾倍，最終 `scrollTop` 是瀏覽器 scroll anchoring 決定的（本機恆為 6824，CI 顯然落在別處 ⇒ 上方一個候選都不剩） | `gotoBottom()`：明確捲到底再找 |
| 候選只要求「在目前位置上方 500px」 | 掛載邊界是 `LAZY_MOUNT_MARGIN_PX`＝1500px ⇒ 500～1500px 那段的 slot 會自己掛回來、圖秒回 ⇒ 反被「slot 裡沒有媒體」刷掉 | 要求整個 slot 落在 `scrollTop − (1500 + 200)` 之外，保證留在卸載態 |

通則：**offline e2e 的前提條件只能由素材與明確設定的位置決定**。前提落空時的錯誤訊息也要
把現況（每個 slot 的 y／高度／有無媒體／有無釘高度）一起印出來——原版只留一句「素材太短」，
在 CI 上看不出到底是哪一種太短。

### 「走完整篇」的前置動作必須每步重讀 `scrollHeight`

`helpers/article_walk.js` 的 `walkDown()`（讓每張圖都真的載入過一次，好把高度寫進 `lazy_media` 的
module 級 memo）舊版只在**開頭量一次** `.main.scrollHeight` 就照那個值分段往下走。圖片是
邊走邊載、整篇邊走邊長高（實測 >2000px）⇒ 走到舊高度就收工、再直接跳到底，**中間那一段
永遠沒被走過**。那段的圖 `aspect`／`pinned` 都是空的 ⇒ 往回捲時才第一次掛載、各撐開幾百
px，被 `easy_reading_scroll_jump` 的「一次 PgUp 不得暴衝（≤1.2 倍）」誤判成捲動補償壞掉。

**破洞位置會隨版面高度漂移**，所以症狀是「改了任何會影響列高的 CSS 就莫名紅一條」，看起來
像被測 code 大爆炸。判準：把同樣的高度改動加在**不含預覽圖**的列上卻全綠 ⇒ 是覆蓋率破洞，
不是產品迴歸（實錄：加「推文區塊行距」時紅在 press 2 `gained=2460`＝三個從沒量過的推文區
佔位盒各撐 600px）。修法是迴圈裡每一步重讀 `scrollHeight` 當結束條件；靜態守護
`tests/unit/e2e_walkdown_coverage.test.js`。

### 測不到就別在那個 profile 跑（恆綠 ≠ 有守門）

同一支測試 1 在預設的 `cache` profile 下**結構性地測不到東西**：圖秒回，mount 到真圖佔到
版面之間跨不過一次排版，`ResizeObserver` 全程只看得到 `[600,600]`。實測（把 `syncGhost`
的判準改回舊碼的「有沒有掛載」當突變）：

| profile | 突變後 | samples |
|---|---|---|
| `cache` | 3/3 **綠**（假的） | `600,600` |
| `slow` | 3/3 紅 | `600,65,600,65…`（65px ＝「讀取中…」指示器） |

⇒ 在 `cache` 下跑它**只可能假紅、不可能真紅**。修法不是把它從 offline project 排除，而是
讓它**自己指定情境**：`bootOffline(page, ptt, { imageProfile: 'slow' })`（明確傳入優先序高於
project 名，同 `image_load_conditions.offline.spec.js`）。這樣兩個 job 跑到的都是有牙齒的版本。
新增媒體版面測試時，先照上表做一次突變驗證再決定 profile。

### 逆境桶下的捲動類斷言—— CONFIRMED

**逆境桶會改變「素材有多長」，不只改變載入節奏。** 圖片全 404 ⇒ 行內預覽佔位盒只剩
`slotFloorHeight`。同一卷素材實測（`chh=30`、視窗 24 列＝720px、一次翻頁 22 列＝660px）：

| 素材 | profile | slot 高 | 長頁高 | `_scrollBy` 下界 | 真 maxScroll |
|---|---|---|---|---|---|
| `ask-urlline-blank`（2 頁） | cache | 600,600,0 | 2153 | 1433 | 1423 |
| `ask-urlline-blank`（2 頁） | broken | 65,65,0 | 1083 | **363** | **353** |
| `stock-huang`（5 頁） | cache／broken | 0,0,0 | 3839 | 3119 | 3109 |

⇒ 短素材在 broken 桶下**可捲距離比一次翻頁還短**，「捲動一頁」那條測試實際只測到「捲到
底」。`findCassette('article')` 取的是檔名排序第一卷（現為 `ask-urlline-blank`），所以
凡是以「捲得動」為前提的測試都要改用**頁數最多的那一卷**（`findCassettes('article')`
依 `meta.pages` 排序），並在開頭用具名斷言驗前提，不可把斷言放寬成 `> 0`。

**「點了卻沒捲動」有四種來源，壓成同一個 `scrollTop === 0` 就查不出是哪一種**：

| 來源 | 具名斷言 |
|---|---|
| 點在連結／內嵌預覽／浮動 `button`／推文列上（`App.mouse_click` 在讀 `mouseAction` 之前就 return） | 選點排除 `helpers/layout.js#EDGE_PAGING_BLOCKERS`，點擊前再 `assertPlainTextUnder(..., { sel: EDGE_PAGING_BLOCKERS })` |
| `buf.mouseAction` 還沒算到（hover 那一幀沒跑完） | `expect.poll(mouseAction).toBe('pageDown')`，不用固定 60ms |
| 量完座標到點下去之間版面又動了 | `scrollTop` 歸零**本身是一次捲動** ⇒ 歸零後要再 `waitPreviewsSettled` 一次 |
| `_scrollBy` 回 false（長頁不足一屏，`scrollTop >= mainContainer.clientHeight - chh*rows`） | 前置 `assertScrollable`：`maxScroll > chh * _turnPageLines` |

最後一條特別不可見：`_scrollBy` 回 false 時走 `_kickPageDown()`，而它在 `pagePercent >= 100`
時**直接 return 不送 byte** ⇒ 同一條測試的「0 byte 送給 PTT」仍然綠。

捲動量一律**寫死成 `chh × _turnPageLines`**（`scrollTop` 是同步賦值，沒有平滑捲動，量到的
就該是那個數）。但 **End（`_scrollBottom`）要比「點擊當下」的 maxScroll**：捲到文末會把文末
的預覽帶進視野 ⇒ 掛載 ⇒ 長頁再長高 ⇒ 事後量的 maxScroll 必定較大，拿它比永遠差一截
（長素材在一般桶就會紅，實測）。

### 踩坑（此段修過兩次，別再重來）
- **CI 的 offline shard 開站用打包版**（`E2E_SERVER=bundle` ⇒ webServer 換成 `scripts/serve-e2e-bundle.mjs`：
  `PTTCHROME_E2E_BUNDLE=1` build＋vite preview 開在 8080，保留 developer mode 探針、輸出 `dist-e2e/`、絕不部署）。
  dev server 每條測試開站都要逐一載入未打包模組（本機 offline-mobile 31 條：dev 83s、打包版 64s）。
  本機預設照舊是 dev server；要重現 CI 就加 `E2E_SERVER=bundle`。live／record 不准用（`/bbs` proxy 只有 dev server 有）。
  守護 `tests/unit/e2e_bundle_mode.test.js`。android e2e 也用同一份（`tests/e2e/android/bundle_server.js`）。
- **`page.route` 必須用述詞過濾，不可用 `'**/*'` + `route.continue()`**：Vite dev server
  一頁幾百個 module 請求，全部拉進攔截層再 `continue()`（等於每筆重發）會讓整批 offline
  e2e 大面積逾時，且失敗散落在與圖片毫無關係的 spec（`ui_behavior`／`debug_record`…），
  極易誤判成別的問題。
- **twitter 的 `:orig`／`:large` 尾綴**：`pbs.twimg.com/<id>.jpg:orig` 的副檔名後面是 `:`，
  圖片判準漏掉它 → 落入 `blocked` → 四個候選全 404 → `previewError`。
- **不要靠「圖床回 404 但身體是圖」僥倖**：`stock-huang` 的 `i.imgur.com/L976tXr` 現在
  `.webp` 回 404（0.6～4.2s 抖動）、`.png` 直接 hang（>15s）；過去會綠純粹因為 imgur 的
  404 頁身也是一張可解碼 PNG（`<img>` 不看 HTTP status，body 能 decode 就 `onLoad`）。
  等於測試早就在測「imgur 的錯誤圖」而非我們的渲染路徑。

## 踩坑
- **列表 cassette 要先關列表好讀再餵**：`enableEasyReadingList` 預設開。`replayListCassette` 之後才
  `applyPrefs({enableEasyReadingList:false})` ＝與 start step 的 settle 賽跑：輸了就 engage 送錨定 jump，
  `cchat-list-nav` 的 jump recv 沒有 Ctrl+L 全幅重繪 ⇒ footer 空白 ⇒ `pageState` 0。範例
  `offline/easy-reading-list.offline.spec.js`「原生列表：鍵盤游標底色」；scenario 卷的 `bootScenario` 已內建。
- **開著列表好讀的 scenario 卷要答得出它自己的跳號**：接管時補頁、送鍵前對齊游標都會送「`<編號>⏎`」，沒有人回答就卡在
  第一步、逾時後變回原生。在步驟裡放 `{ on: 'jump', num, recv: 同一個畫面 }`，答過一次之後同一個編號會重複回答。範例
  `offline/mobile_archive_older_year.offline.spec.js`。
- **列表預讀翻到素材盡頭會立刻收工**：`replayListCassette` 會回應預讀指令的單獨 `\f`（重送目前畫面的游標位置 ⇒ 判定到邊），
  而且等列表的捲動收尾（頂端保留區歸位）做完才回。只回預讀的；開文、指令交易的 `\f` 照舊不回，要驗「收不到回應」的 spec 不受影響。
- 必須先 `applyPrefs(enableEasyReading:true)` 寫 localStorage **再** `enterEasyReading()`，否則
  `easy_reading.js` 的 `_onChanged` 讀到 pref off 會立刻 `exitEasyReading`。
- `installReplay()` 的 `addInitScript` 必須在 `page.goto` **之前**（覆寫 `window.WebSocket` 要早於 bundle）。
- **卷尾被截斷的素材（最後一頁沒有回應，例：`stock-end`）會自己多送一次 PageDown**：重放完後好讀送出的
  PageDown 沒人回，約 620ms 後 watchdog 重送 `ESC[6~`。重放完約 1.2 秒內就嚴格比對「送給 PTT 的 bytes」的斷言，
  要先等 `_watchdogTimer` 清空：`helpers/capture.js#startCapture` 會自己等（只記錄送出的鍵一律用它，不自己掛 `__stubWSSent`，守護 `tests/unit/e2e_capture_idle.test.js`）；直接讀 `__replay.sends` 的測試自己呼叫
  `replay.js#waitPageDownIdle`。Actions log 會吃掉 ESC 序列，失敗訊息看起來像送了空字串。
- **「從未連上」要用 `installReplay(page, { neverOpen: true })`**（不 fire `open`，改 fire
  `error`+`close`）。它與「先連上再斷線」是**兩條不同路徑**：`App.onConnect` 從不執行 ⇒
  `TermView.setConn` 沒被呼叫 ⇒ `view.conn === undefined`，任何直接 `view.conn.send()`
  立刻 TypeError；先連上再斷線時 `view.conn` 是已關閉的 socket，`send()` 依規範是 no-op 不 throw。
  守護：`tests/e2e/offline/connect_failure.offline.spec.js`。
  **不要改用 Playwright 的 `page.routeWebSocket()`** —— 它會把 mock 的 WebSocket 在頁面裡
  **開起來**（官方 types：「Playwright assumes that WebSocket will be mocked, and opens the
  WebSocket inside the page」），`onConnect` 照跑，測不到這條路徑。
- **stub WebSocket 會回連線檢查**（`IAC DO TIMING-MARK` → `IAC WONT TM`，跟真 PTT 一樣），兩者都不進 `__stubWSSent`：
  不回的話，按過鍵的 spec 跑超過一分鐘就被 app 判成斷線，斷線提示蓋住畫面上緣（#699）。守護 `harness.offline.spec.js`。
- **stub WebSocket 只准接管 `/bbs` 那一條**（`replay.js#isBbsSocketUrl`，pathname 結尾 `/bbs`），
  其餘交還原生 `WebSocket`。覆寫的是**全域** `window.WebSocket`，一度連 Vite dev server 的
  HMR socket 也被接管 ⇒ HMR client 送出的 `vite:forward-console` JSON 被記進
  `window.__sent` / `__replay.sent`，混進「app 送給 PTT 的 bytes」。症狀是**偶發紅**（頁面吐出
  任何 console error / unhandled rejection 才觸發轉發，所以哪支 spec 中槍看當下運氣）：
  `long_push.offline` 期望 `sentText === 'X'` 卻拿到
  `X{"type":"custom","event":"vite:forward-console",...}`；`mouse.offline` 也中過。
  連帶：`window.__stubWS` 之前會被後建立的 HMR socket 蓋掉。
  判準是純函式，守護 `tests/unit/offline_ws_stub_url.test.js`；症狀層守護
  `tests/e2e/offline/harness.offline.spec.js`（主動製造一顆 unhandled rejection 再驗 `__sent` 空）。
  `addInitScript` 的 callback 看不到模組作用域，所以判準以 `.toString()` 帶進頁面重建 ——
  **別在頁面裡另抄一份**，那就沒有單一來源了。
- **產品端的 promise 一律要接住 rejection**（同一個根因的另一半）：`navigator.clipboard.writeText`
  在 document 沒有焦點 / 非 secure context / 權限被拒時 reject `NotAllowedError`，
  `navigator.clipboard` 本身在非 secure context 更是不存在。`App.doCopy` 原本裸呼叫 ⇒ 真實使用者
  console 冒紅字、離線 e2e 被 HMR 轉發污染。守護 `tests/unit/copy_clipboard_reject.test.js`。
- **在好讀長頁上量元素座標，一定要走 `tests/e2e/helpers/layout.js`**：長頁裡的行內預覽是
  佔位盒（IntersectionObserver → mount → onLoad → ResizeObserver 撐高），`scrollIntoView`
  本身就會把它們捲進視窗而觸發載入 ⇒ 捲完當下量到的 `getBoundingClientRect` 之後還會再位移。
  位移之後用舊座標點下去就落在別的元素上，斷言會退化成看不出原因的失敗（實例：`mouse.offline`
  的「點推文內容＝同作者高亮」在 CI 拿到 0 個高亮列）。
  三個層次：`waitPreviewsSettled`（整頁終局：**Node 端在途圖片請求**＋`.previewLoading`＋
  版面指紋連續三次相同）／`waitRectStable`（單一元素 rect 連續 3 次×100ms 不動）／
  `assertElementUnder`（點擊前再確認，失配時直接說出「預期 X、實際 Y」）。
  推文列與左緣純文字的取點合併成 `stableCommentRow` / `plainLeftEdge`。
  - **本機測不出這類 bug**：預設 profile 是 `cache`（fixture 圖秒回），版面在量測前就穩了。
    要逼出來必須 `yarn test:e2e:offline:adverse`（`offline-slow`）。
  - 靜態守護 `tests/unit/e2e_layout_settle.test.js`：會量座標又會動滑鼠的 offline spec 一律
    要 require 這個模組（豁免要具名並寫「結構上免疫」的理由）。50fa35c 的 settle 只活在一支
    spec 的內層閉包裡，於是 `pusher_highlight.offline` 那份逐字拷貝原封不動地留著同一個 bug
    ——這條測試就是為了不再發生那件事。
  - `waitPreviewsSettled` 逾時**丟錯**而不是靜默放行；`mountLazyPreviewsAt` / `seekInlineMedia`
    的停止條件也改成它（舊版靠固定 sleep，在 `slow` 下會在圖還沒回來時就收工）。
- Layer2 重建要 `pageScreens[p].slice(0,-1)` 去掉狀態列（與 accumulatePageLines 一致）。
- `getRowText(row,0,cols,pageLines)` 第 4 參傳 pageLines 才讀累積頁（不傳讀 24 列原生 buf）。
