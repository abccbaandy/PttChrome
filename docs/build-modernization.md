# 建置鏈：依賴／工具選型基準

現況：Vite 8（Rolldown 核心）＋Vitest 5，零 Babel／webpack。本文＝**動建置鏈或評估「換依賴」前的判斷依據**（CLAUDE.md 指定先讀），不是遷移紀錄。

## 關鍵事實（動這區前必知）

- **JSX 一律 `.jsx` 副檔名**：Vite 8 oxc 不吃 `.js` 內 JSX。plugin-react-swc 的 `parserConfig` 硬吃法被官方標「highly discouraged、隨時移除」→ **不採用**，改檔名。
- **React plugin 選型＝`@vitejs/plugin-react`**（peer vite ^8，依賴只剩 `@rolldown/pluginutils`，Babel 全在 optional peer、只有 React Compiler 才需要）：比 plugin-react-swc（拖 80MB `@swc/core`）更輕更主流；`plugin-react-oxc` 已停在 vite ^7 並被併回 plugin-react，勿改用。
- **設定檔副檔名＝模組格式，勿改回 `.js`**：`vite.config.mjs` / `vitest.config.mjs` 是 ESM（`import` 語法），`playwright.config.js` / `postcss.config.cjs` 是 CJS（`require`/`module.exports`）。repo 沒有也**不要加** `package.json` 的 `"type": "module"`——那會把所有 `.js` 一律當 ESM，`playwright.config.js` 與 `tests/e2e/helpers/*.js`（CJS `require`）會整批爆。副檔名標註格式即可，逐檔精準。踩坑：兩個 config 原本叫 `.js`，Vite 8 的 `configLoader: 'native'`（未來預設）會用 CJS 載入 → 每次 `yarn start`／`yarn test:unit` 都印 unsupported feature 警告。
- **`vitest.config.mjs` 刻意不 extends `vite.config.mjs`**：app 的 `define` 把 `FIRESTORE_EMULATOR_HOST` 等釘成 undefined（給 build DCE），integration 測試靠這些真 env 連 emulator，混用即全滅。
- **測試檔要純 ESM**：CJS `require()` src 模組在 Vitest 下走 Node 真實解析 → 遇 ESM extensionless import 即 `Cannot find module`。ESM 檔內也無 `__dirname`，用 `fileURLToPath(import.meta.url)`。
- **Vitest 5 起 `clearMocks` 預設為 `true`**（每個 test 前自動清 mock 呼叫記錄，等同舊 `clearMocks: true`；只清 calls，不清 implementation／return value）：新測試**不要**再依賴「mock 呼叫次數跨 test 累積」，要累積就自己在 `beforeAll` 建 counter。其他 v5 硬性前提：Node ≥22、Vite ≥6.4；config 不再往上層目錄找（必須在 repo 根跑）；未 await 的非同步 assertion 現在會直接紅。
- **CI flaky 重試無 `vi` 對應**（沒有 `jest.retryTimes`）：設 `vitest.config.mjs` integration project 的 `retry`。
- asset：`.bin` 用 `?url` import；`.bin`/`.bmp` 需列入 `assetsInclude`；小圖（< `assetsInlineLimit` 4KB）自動 inline，CSS 內不必寫 `?inline`。
- entry＝根目錄 `index.html`，title 佔位由 `vite.config.mjs` 的 `transformIndexHtml` 小 plugin 替換；favicon `<link href>` Vite 自動 hash。
- **`public/` 是「路徑要穩定」的專用出口**（目前只有 PWA 的 `manifest.webmanifest` ＋ 兩張 icon）：內容由 Vite 原樣複製、**不 hash 檔名**，所以 manifest 才引用得到 icon。反過來說 `src/icon/**` 那些會被 hash，不能寫進 manifest。無 `vite-plugin-pwa`（沒有 service worker，也不打算有）——manifest 純粹是為了 `launch_handler: focus-existing`，見 `docs/deep-link.md`。
- e2e webServer 跑 `node node_modules/vite/bin/vite.js`（單一進程原則，teardown 才殺得乾淨）。
- **lightningcss（CSS minify）比舊鏈嚴格**：非法註解之類會直接 build fail——這是好事，修 CSS 而不是繞過。
- **`src/fonts/symmingliu.woff` 是等寬格線的字寬契約，不是裝飾**（CONFIRMED，直接解字型表）：`unitsPerEm 1024`，ASCII `U+0020–U+007E` advance `512` ＝**正好 0.5em**（＝ `term_view` 的 `chw = chh/2`），符號區（`→ ← ● □ ※ Ⅰ …`）`1024` ＝ 1em（兩格），CJK 不在字型內、交給系統全形字型。Windows 有 local MingLiu，**macOS 沒有** ⇒ Mac 上整個格線押在這支 webfont 上；落地前 ASCII 退回系統 monospace（Menlo advance `0.602em`）⇒ 整列橫向偏 20%，而 `#cursor` 的欄位算術不會跟著偏。故 `@font-face` 用 `font-display: block`，且 `main.jsx` 的 `loadResources()` 與轉碼表並行 `await loadTerminalFont()`（`document.fonts.load`，3s 逾時就照跑——字型問題絕不擋連線）。**勿改成 `swap`／勿拿掉那個 await**。守護：`cursor_shape.offline.spec.js`「格線字寬契約」。
- Yarn v4 script＝portable shell，跨平台支援 `VAR=1 cmd` 行內環境變數 → **勿引入 cross-env**。
- **`build.target` ＝ Vite 的 `'baseline-widely-available'` 字面值，禁止手寫版本號陣列**（2026-09 改）：Vite 把它解析成 Baseline Widely Available 那組（Vite 8.2 ＝ `chrome111/edge111/firefox114/safari16.4/ios16.4`，基準日 2025-05-01），而且**每個 Vite major 自己往前 bump** ⇒ 零維護，且「所有核心瀏覽器支援滿 30 個月」是 WebDX 的標準定義，比任何手挑版本號都有依據。手寫的下場實錄：原本釘在 `chrome110/edge110/firefox110/safari16`（2023 年初）**整整三年沒人動**，比 CLAUDE.md 慣例寫的「主流桌機瀏覽器現代版」寬鬆得多，而且當初挑那組數字時沒有依據來源。守護 `tests/unit/build_target_baseline.test.js`。
  - **這條線不含 `:has()`（要 Firefox 121）與原生 CSS nesting。**想用超出 target 的語法／CSS 特性時，`build.target` 是**唯一**防線：**Playwright 跑的是它自帶的最新 Chromium/Firefox ⇒ 整套 e2e 一條都不會紅**。CSS 尤其致命——選擇器清單裡只要有一個無效，**整條規則會被丟棄**（2026-09 灰階鈕的 `.inlinePreviewSlot:has(img:hover)` 差點踩到：在 FF 121 以下整條顯示規則失效＝按鈕永遠叫不出來，比它要修的問題更糟，改用 `pointer-events` 收斂解決，見 `docs/easy-reading.md`）。
  - 要解鎖某個特性時的正解：**升 Vite**（字面值自動前進），而不是把 target 改回手寫。

## 套件選型判定（新增／替換依賴時的基準）

| 套件 | 判定 | 理由 |
|---|---|---|
| webpack 全家、`@babel/*`、jest、cross-env、rimraf | 已移除，**勿加回** | 由 vite／vitest／Vite 內建機制（postcss 自動讀 `postcss.config.cjs`、`emptyOutDir`、mode 判定）取代 |
| base58 | 已內聯成 `image_url_detect.js#flickrBase58Decode` | 2014 年後無維護。**不可換 bs58**：Bitcoin 字母表順序不同會解錯（回歸 test 鎖字母表） |
| `resolutions`／`overrides` | **只准為安全性 pin 而加**，每條都要在 `tests/unit/dependency_security_pins.test.js` 記上游範圍快照 | 舊的 `resolutions` 整塊是舊鏈 transitive dep 殘渣（`yarn why` 零 consumer）而刪；安全性 pin 用守護擋同樣的下場：上游一改範圍就紅，涵蓋修補版就拆 |
| `@grpc/grpc-js`（firestore transitive，`~1.9.0`） | root `resolutions` pin `^1.13.6` | firestore 最新版仍宣告 `~1.9.0`，修補版只有 ≥1.13.6（1.9 線無 backport）；Dependabot alert 掛著不關，dismiss 又要人手去點。只影響 firestore 的 Node entry（`index.node.mjs`，integration 當 client 用）；瀏覽器 entry `index.esm.js` 不含 grpc。firebase 放寬範圍就拆 |
| `undici`（proxy/ptt-announcements-worker 經 wrangler→miniflare，**精確 pin** `7.29.1`） | 該 worker 的 `overrides` pin `^7.30.1` | 舊版 miniflare 精確 pin 有 CVE 的 undici 7.29.1；`npm audit fix` 只會給出降版 wrangler 的錯答案。只在本機 `wrangler dev`／deploy 工具鏈（Worker 執行時不含）。wrangler 4.176.0 帶的 miniflare 改 pin undici 8.13.1（≥ 修補版），所以 proxy/imgur-worker 升 wrangler 後已拆 pin；ptt-announcements-worker 升到同版 wrangler 時同樣拆掉。root 的 undici（node-gyp 的 `^6.25.0`）在範圍內，`yarn up -R undici` 就修得掉 |
| classnames | 保留 | 仍維護、React 生態常青；clsx 更小但收益微小，不值得動 |
| firebase／`@mantine/*`／react／react-dom | 保留 | 皆現行主流大版本 |
| `@playwright/test`、`@testing-library/*`、husky、lint-staged、prettier、postcss 系 | 保留 | 現代且活躍；postcss-preset-mantine + postcss-simple-vars 是 Mantine 官方建議鏈 |
| jsdom、happy-dom | 已移除，**勿加回**（守護 `unit_environment.test.js`） | DOM 模擬跟真瀏覽器不一致時測試全綠、實際卻壞。unit 的 DOM 測試改 Vitest Browser Mode（下節）；`yarn debug:screens` 改純 node（解析路徑本來就不需要 DOM，`term_buf_no_dom.test.js`） |
| `@tabler/icons-react` | 新增（2026-10，手機底部導覽的 icon） | Mantine 官方文件採用的 icon 庫、tree-shake（只打包有 import 的那幾顆）；不手刻 inline SVG。只被 src 深處 import ⇒ 已列進 `vitest.config.mjs` unit-browser 的 `optimizeDeps.include`（否則測試中途重新預打包、瀏覽器斷線） |
| SSH client（`@microsoft/dev-tunnels-ssh`、`ssh2` 等） | **不用函式庫，自寫最小 client**（`src/js/ssh/`）；`ssh2` 只當 devDependency 起測試用 server | 見下節「SSH client」 |
| `@vitest/browser-playwright`、`playwright` | 新增（unit-browser project） | Vitest 官方的 Browser Mode provider；peer 是**精確**的 vitest 版本，`playwright` 必須與 `@playwright/test` 同版（Dependabot 以 group 綁一起升） |

| oxlint（精確 pin） | 新增（2026-11，`yarn lint`，CI 在 test-unit job 裡跑） | 下節「lint」 |
| typescript（精確 pin 7.x 原生版，只當檢查器） | 新增（2026-11，`yarn typecheck`）；2026-12 升 7（Yarn 同步升 4.19） | 下節「型別檢查」 |

掃描結論：**無其他「過時陣營」殘留**。新增依賴時比照上表——先查是否已有內建／主流替代，無維護的小套件優先內聯。

### jsdom → happy-dom 評估（2026-10，happy-dom 20.14.5 vs jsdom 30.1.1，Vitest 5.0.2）

做法：把 127 支宣告 jsdom 的 unit 檔全換成 `happy-dom` 後跑，本機 `--maxWorkers=3`，每種各跑 2 輪。

| 範圍 | jsdom | happy-dom |
|---|---|---|
| 只跑 jsdom 檔 | 59.3／57.6s | 40.3／40.1s（-31%） |
| 整套 unit | 73.5／74.1s | 56.4／56.5s（-24%） |

7 個檔案、46 支測試紅，全部是環境行為不同，不是產品 bug：

| 差異 | 檔案 | 哪邊接近真瀏覽器 |
|---|---|---|
| `navigator.credentials` 是唯讀 getter，測試直接賦值會 throw | `auto_login_credentials`、`credential_store`、`pref_modal_autologin_tab` | happy-dom（瀏覽器也是唯讀）⇒ 改用 `Object.defineProperty`／`vi.stubGlobal` |
| inline style 顏色不會正規化成 `rgb()`（`#fff` 原樣保留） | `long_push_modal`、`render_dom_equivalence`（golden `article_caption_merge`） | jsdom（瀏覽器會正規化）⇒ golden 會跟真瀏覽器輸出不一樣 |
| 有 `IntersectionObserver` 但永遠不觸發；jsdom 沒有它，會走「立即掛載」的 fallback | `image_preview` | 都不像 ⇒ 改成注入假 IO（`inline_preview_slot.js` 已有測試用入口） |
| `localStorage.setItem` 是 instance 自己的屬性，spy `Storage.prototype` 攔不到 | `long_push_draft` | jsdom ⇒ 改 spy instance |

判定：不採用，改評估 Browser Mode（見下節）。happy-dom 跟 jsdom 一樣是模擬環境，只是偏差的地方不同；Browser Mode 更快也更真實。

### jsdom → Vitest Browser Mode（2026-10 採用，`@vitest/browser-playwright`＋`playwright`，Chromium headless）

**unit-browser 測試檔的寫法規則**（CLAUDE.md「Unit」段只留一行摘要，完整版在此）：
- browser 檔**不能用 node API**（`fs`／`path`／`Buffer`／`require`／`__dirname`／`global`）：fixture 用 JSON
  或 `?raw` import，寫檔用 `vitest/browser` 的 `commands`（`render_dom_equivalence.test.js` 範例），`global`→`globalThis`。
- 真瀏覽器的唯讀全域（`navigator.credentials`、`window`）不能賦值：用 `Object.defineProperty`／`vi.spyOn`
  （`tests/unit/helpers/credential_api.js`）。版面是真的：要 `scrollTop` 就給元素真的高度＋overflow，不准偽造
  `scrollHeight`／`offsetTop`。`IntersectionObserver` 是真的且非同步，要同步控制就 stub 或注入假的。
- `vi.resetModules()` 在 browser 無效（原生 ESM 不重跑模組）：有 page-lifetime 快取的模組改 export 測試用
  reset 函式（`auto_login.js#_resetSessionCredentialForTest`）。**jsdom／happy-dom 已移除且禁止帶回**（DOM 模擬跟真
  瀏覽器不一致時測試全綠、實際卻壞）。

現行設定：`vitest.config.mjs` 拆兩個 project。`unit`（node）跑純邏輯；檔案第一行是 `// @unit-env browser`（`scripts/unit-browser-marker.mjs`）的檔案跑 `unit-browser`（真 Chromium）。用檔頭標記分流而不是改檔名，是為了不讓 docs 裡大量 `<file>#…` pointer 失效。CI 的 `test-unit` 跑在 Playwright image 裡。守護 `tests/unit/unit_environment.test.js`、`ci_playwright_container.test.js`。

| 範圍（本機 16 核、預設 workers，牆鐘時間） | jsdom | 採用後 |
|---|---|---|
| 整套 unit | 73.5／74.1s | 16.2–17.2s（連跑 4 輪） |
| 整套 unit，worktree 限流 `--maxWorkers=2` | — | 28.9s |

換過去時要改的東西（日後新寫的測試照同一套做法）：

| 類別 | 做法 |
|---|---|
| src 讀 `process.env.*`（瀏覽器沒有 `process`） | browser project 用 `define` 轉發，目前只有 `UPDATE_GOLDEN` |
| 測試讀 fixture／原始碼用 `fs`／`path`／`require`／`__dirname` | JSON 直接 import、原始碼用 `?raw`、Big5 表用 `?inline`＋`atob`（`helpers/load_big5_tables.js`，node／browser 共用）、golden 讀寫用 `vitest/browser` 的 `commands.readFile`／`writeFile` |
| `Buffer`、`global` | `atob`、`globalThis` |
| `vi.mock` factory 沒列出被用到的 named export：node 要等存取時才報錯，瀏覽器的 ESM 在載入時就失敗 | factory 先 `...actual` 再覆寫 |
| `vi.resetModules()` 無效（原生 ESM 不重跑模組） | 模組 export 測試用 reset 函式（`auto_login.js#_resetSessionCredentialForTest`） |
| `navigator.credentials`／`window` 是唯讀 getter；真 Chromium 本來就有 `PasswordCredential` | `Object.defineProperty`／`vi.spyOn`；「環境不支援」要主動藏起來（`helpers/credential_api.js`） |
| 真版面：沒有可捲動內容時 `scrollTop` 會被夾回 0 | 給元素真的高度＋overflow，斷言改成量真 rect（`bottom_stick`、`inline_video_fullscreen`、`debug_recorder`） |
| 真的 `IntersectionObserver`（非同步） | 要測立即掛載就 `vi.stubGlobal('IntersectionObserver', undefined)`＋`resetLazyObserversForTest`（`image_preview`） |
| `new ClipboardEvent({clipboardData})` 只吃真 `DataTransfer` | 傳 `new DataTransfer()` |
| node 的 `unhandledRejection` | `window` 的 `unhandledrejection` 事件 |
| golden HTML 序列化不同：屬性值裡的 `<`／`>` 會跳脫、`box-shadow` 會正規化 | 以真瀏覽器為準重產 golden（消費端用 `getAttribute`，值不變） |

多 session／worktree（CONFIRMED）：
- 不碰 8080／Docker／PTT。browser API server 預設 port 63315，被佔用時自動往下一個 port（實測兩份同時跑分到 63315／63316，結果完全一樣）。
- 平行的測試檔之間 `localStorage` 互相隔離（實測 `maxWorkers=2` 時兩檔各自寫入、互相看不到）。
- worktree 的 `unitLimits`（maxWorkers 2）一樣適用。
- Chromium 執行檔放在 Playwright 的共用快取，所有 checkout 共用；升 Playwright 版本時要重裝（`yarn playwright install chromium`）。
- `screenshotFailures: false`；`.vitest/` 已列入 `.gitignore`。

### SSH client（2026-11，docs/ssh.md）

瀏覽器端要能跟 PTT 的 `bbs-sshd` 談 SSH（relay 只搬 bytes）。兩案實測：

| | `@microsoft/dev-tunnels-ssh` 3.12 | 自寫最小 client（採用） |
|---|---|---|
| 演算法相容 | 有 PTT 提供的 dh-group14／16、ecdsa-nistp256／rsa-sha2、aes-gcm／ctr、hmac-sha2 | curve25519／dh-group14、ed25519／ecdsa-nistp256／rsa-sha2、aes-gcm（PTT 都有） |
| 打包（Vite 8 lib build，minify） | 431 KB／gzip 89 KB，**還不含** Node `stream`／`crypto`／`buffer` polyfill（Vite 直接 externalize，原樣跑不起來） | lazy chunk 16 KB／gzip 5.8 KB |
| 依賴 | buffer、debug、diffie-hellman、vscode-jsonrpc（＋polyfill） | 零依賴，只用 WebCrypto＋BigInt |
| 範圍 | 完整 SSH（轉發、多通道、公鑰認證…），PTT 用不到 | 只做 PTT 那條路：kex→host key→none 認證→pty→shell，加 strict kex 與 server rekey |

採用自寫：多出 80 KB 以上（加 polyfill 更多）只換到用不到的功能，而且要把 Node 的 polyfill 帶回建置鏈，違反
「不為相容性堆 polyfill」。正確性靠對**另一份獨立實作**實測：`tests/unit/ssh_client.test.js` 用 `ssh2` 起本機
server（ed25519／ecdsa／rsa host key、DH14 退回、host key 不符、流量窗口、rekey）。`ssh2` 是純 devDependency，
不進 bundle；它的 `cpu-features` 原生建置被 Yarn 停用也不影響（純 JS 路徑）。
WebCrypto 的 X25519／Ed25519 是較新的 API：沒有時自動退回 DH14＋ECDSA（PTT 都有提供），不加 polyfill。

### lint（2026-11，oxlint，架構 review A5 步驟 a）

選 oxlint 不選 ESLint：跟建置鏈的 oxc 同一家、零設定就能跑 JSX，整個 repo（src／scripts／tests／tools／proxy）
不到一秒；ESLint 要另外帶 parser 與 plugin 鏈，是舊陣營。設定 `.oxlintrc.json`：

- **只開 correctness 類**（抓真錯的規則），`yarn lint` 帶 `--deny-warnings`，CI 紅就是有新的真錯。
- 首次開啟時的分類：真錯修掉（兩份訊息檔 `options_fontSize` 寫了兩次、前一筆是死的；
  `fetch` 的 GET 帶 `body: undefined`）；死碼刪掉（沒人讀的變數、import、函式約 40 處）。
- **關掉的規則與理由**（誤報或風格，不是錯）：`no-control-regex`（終端機本來就在比控制字元）、
  `no-irregular-whitespace`（中文註解與字串的全形空白）、`no-useless-escape`、`unicorn/no-new-array`、
  `unicorn/no-useless-fallback-in-spread`、`unicorn/prefer-string-starts-ends-with`；react 的
  `no-this-in-sfc`（把 prototype 舊式碼當成元件，六百多筆誤報）、`set-state-in-effect`／`immutability`／`refs`
  （React Compiler 的寫法建議）、`react-hooks/exhaustive-deps`（幾處 deps 是刻意的，照建議改會改變行為）。
  `no-unused-vars` 不管參數與 catch 的 `e`、`_` 開頭的變數。e2e 的 Playwright fixture 寫法（`({}, use)`）與
  `page.evaluate` 內的 `eval` 在 `tests/e2e/**` 關掉。
- 版本精確 pin，跟 Dependabot 冷卻期一起升。
- 「重大技術升級」（關於頁）不列：加一個 lint 不是框架或建置鏈替換。

### 型別檢查（2026-11，TypeScript 只當檢查器，架構 review A5 步驟 b）

`yarn typecheck`（`tsc -p tsconfig.check.json`，CI 在 test-unit job 的 lint 之後）。**不轉 TS**，也不產出任何檔案：

- **逐檔 opt-in**：`checkJs` 關著，只檢查檔頭第一行寫 `// @ts-check` 的 JS；型別寫 JSDoc。現在是 `wire_send.js`、
  `screen_model.js`。新寫的模組與純邏輯模組想加就在檔頭加一行，並登記到 `tests/unit/typecheck_scope.test.js`
  （拿掉 `@ts-check` 會紅）。舊式 prototype 碼不強迫。
- 被 import 的舊檔只拿來推型別、不報錯；要跨界的物件（TermBuf、連線）在模組裡寫一份「只列用到的」typedef
  （`ScreenBuf`、`WireConn`），不去替舊檔補型別。
- `strict` 開。版本精確 pin。
- **TypeScript 7（原生版 tsgo）需要 Yarn ≥4.19**：更早的 Yarn 內建 `typescript` compat patch 套不上 7.x（安裝時
  `ENOENT … typescript/lib/_tsc.js`；Dependabot 會把這個失敗標成「peer dependencies are incorrectly met」）。
  守護 `tests/unit/dependabot_groups.test.js`。
- **tsgo 不認舊式建構子**：JS 的 `function X(){}`＋`X.prototype = {…}`（連 JSDoc `@constructor`／`@class`）不再推成
  建構子，@ts-check 檔裡 `new X()` 報 TS7009。`features.js` 經 `construct()`（型別 any）建立實例；新模組寫 `class`。
- 「重大技術升級」（關於頁）不列：只是加一個檢查器。

### 專案自己的 lint 規則（2026-11，oxlint JS plugin，架構 review A5 步驟 c）

`tools/lint/pttchrome_rules.mjs`，`.oxlintrc.json` 的 `jsPlugins` 載入，只對 `src/**` 開、豁免檔也寫在設定檔：

- `pttchrome/no-magic-page-state`：pageState 不跟數字比／不被賦數字／switch 不 case 數字（原
  `page_state_constants.test.js` 的 regex；改 AST 後抓到 regex 漏掉的 `switch (pageState) { case 3: }` 八處，footer_keys／mouse_regions）。
- `pttchrome/no-direct-conn-send`：傳輸層以外不直接叫 `conn.send` 這類（原 `wire_send.test.js` 第一條；
  `conn['send']`、`.call`／`.apply` 也算）。
- `pttchrome/no-modal-shown-assign`：`modalShown` 只在 `App.setModalOpen` 寫（CLAUDE.md 的規則，原本沒守護）。

規則的守護自證與「設定沒被關掉、豁免沒變多」在 `tests/unit/lint_rules.test.js`（oxlint 的 `RuleTester`）。
加 plugin 後 `yarn lint` 從約 0.35 秒變約 1 秒。**適合改成 lint 的**：判準只看一段程式碼本身的語法
（某種呼叫、比較、賦值）。**不適合、留在 unit 的**：要跨檔對照（「用了 A 的模組必須 import B」、「每個身分都有人用」）、
要讀非 JS 檔（CSS、README、設定檔）、或要算數量的。

## 主 bundle 拆檔

開站必載＝主 chunk＋它靜態 import 的共用 chunk（`dist/index.html` 的 `modulepreload` 那幾個）。量法：拿 build 出來的 `.map` 把每段產出歸回來源檔加總（`build.sourcemap` 已開）。

- **已拆（React.lazy，`components/ContextMenu/index.jsx`）**：設定頁（含設定搜尋索引 `pref_search.js`、`PrefModal.css`）、指令面板、搜尋彈窗、輸入助手、即時文章助手、長推文輸入框。連帶把 Mantine 的 `NumberInput`（＋react-number-format）、`Tabs`、`SegmentedControl`、`Select`、`Switch`、`Combobox` 移出開站必載。實測（Vite 8.3）開站必載 1,313 KB → 1,167 KB（gzip 406 → 368 KB）。
- **仍在 ContextMenu 掛載時就 render**：lazy 只把下載／解析移出關鍵路徑，chunk 在開站後背景載入，元件照舊常駐、以 `show` 開關，語意與拆檔前一致。不要改成「第一次打開才 render」：那會讓第一次打開多等一個網路往返，還得重新檢查每個彈窗靠 `show` 變化做的初始化。
- **新增 lazy 彈窗時**要包自己的 `<Suspense fallback={null}>`（沒包就往上 suspend，整棵 ContextMenu 一起空白），並把模組加進守護 `tests/unit/lazy_modal_chunks.test.js` 的名單。守護是從 `src/entry.js` 沿靜態 import 走一遍：開站會載入的模組只要多一行 `import PrefModal …`，整包就被拉回主 bundle 而一切照常綠，只有這支測試會紅。
- **英文語系 `en_US_messages.js`（約 51 KB）是 lazy chunk**：`i18n()` 仍是同步 API，改由 `main.jsx#loadResources` 跟 Big5 表、字型一起先 await `loadI18n()`（只有瀏覽器偏好英文才下載，平行載入不多一個往返），`startApp` 裡的 `setupI18n()` 照舊同步。測試由 `tests/unit/setup.js` 預先 `registerLocale('en_us', …)`，約 40 支同步呼叫 `setupI18n()` 的測試不用改。設定搜尋（`pref_search.js`，本來就在 lazy chunk）照舊靜態 import 英文做備援比對。實測（Vite 8.3）開站必載 1,212 KB → 1,160 KB（gzip 374 → 357 KB）。守護 `i18n_lazy_locale.test.js`＋`lazy_modal_chunks.test.js`。
- **Mantine 樣式只載用得到的元件**（`src/css/mantine.css`，`@mantine/core/styles/<元件>.css` 逐一 `@import`）：整份 `styles.css` 約 295 KB、是擋第一次繪製的 CSS，換成用到的 35 個檔後約 130 KB。實測（Vite 8.3）開站 CSS 326 → 189 KB（gzip 49 → 30 KB）；拆前後各頁截圖逐像素比對（設定頁每個分頁、右鍵選單、設定搜尋、指令面板、連線失敗提示、手機選單／更多／搜尋 sheet）除閃爍游標與 build 時間字串外完全相同。名單由 `tests/unit/mantine_css_subset.test.js` 守：從 src 的 `import { … } from '@mantine/core'` 沿 Mantine esm import 圖收集用得到的 class，缺哪個檔就紅並列出檔名，順序要照整份 `styles.css`。新用一個 Mantine 元件時照它的訊息補一行。unit 測試要真版面的仍注入整份 `styles.css?raw`（`?inline` 在 Vitest 裡不展開 `@import`），同一個元件的規則兩邊相同。
- **功能模組延後載入不划算（架構 review A6 的量測）**：開站必載 1,464 KB（gzip 451 KB；主 chunk 1,337 KB），比拆完英文語系時多了約 300 KB，是這段期間陸續加的功能。A6 原本想延後載入「登入前用不到」的功能，量到的大小（主 chunk 裡、含各自的純邏輯檔）：長推文 22 KB、存到本機 10 KB、agent 工具 10 KB、圖片上傳 7 KB，合計約 49 KB（主 chunk 的 3.6%，gzip 約 15 KB）；連 AI 字幕／網址判讀（12 KB）、debug 錄製（11 KB）、雙欄／找字／選字頁（15 KB）全算也只有約 87 KB（6.5%）。長推文還是推文列送出要用的、第一次推文會多等一個往返 ⇒ 為這幾 % 改動開站時序不值得，A6 只做註冊表介面、不拆檔。開站必載大頭仍是 react-dom（215 KB）、Mantine（102 KB）、`zh_TW_messages.js`（55 KB）、核心畫面（term_view／list_session／easy_reading／board_list_session／render 合計約 220 KB）。
- react-dom（約 200 KB）、Mantine 共用核心（Modal／Button／Portal 等，開站就會用到的提示框都靠它）、核心畫面模組是真的開站必載，不在拆檔範圍。

## 設定頁重畫

`PrefModal` 的 `values` 是一整個 state，改任何一格整份元件重畫（作用中分頁約 1,600 個 DOM 節點）。架構 review A7 的方向是宣告式設定表，第一步先讓重畫便宜：

- **勾選列 `PrefCheckbox` 與灰字說明 `PrefHint` 包 `React.memo`**：props 沒變就跳過。前提是 props 都是穩定值（`name`／`checked`／`disabled` 是原始值、`onChange` 是 `useCallback` 出來的、children 是字串）。實測（headless Chromium，一般分頁，連點同一格 5 次）：每點一下約 70 ms → 約 35 ms，mount 不變（約 100 ms）。守護 `tests/unit/pref_modal_rerender.test.jsx`：數 Mantine `Checkbox` 的 render，點一格只准那一格重畫。
- **會讓 memo 失效的寫法**：在 `<PrefCheckbox>` 上傳 inline 物件／函式、children 放 JSX（快速搜尋內建項目那三列就是，刻意不管）、把共用 handler 改成每次 render 新建。
- **數字欄 `PrefNumber`**（7 個 `NumberInput` 全部換掉）：吃 `name` 與共用的 `onNumberChange(name, value)`，inline arrow 收進元件裡。同一支測試另數 `NumberInput`：勾一格時數字欄一格都不動、改一個數字欄只有那一欄重畫。
- **下拉選單 `PrefSelect`**（5 個形狀單純的：`termSizeMode`、`mobileLayout`、滑鼠點擊範圍三顆）：選項寫成元件外的常數 `[value, i18n key]`，`data` 在元件內 `useMemo` 組。測試另數 `Select`，只管已收的這幾顆。
- **熱鍵欄 `PrefHotkey`、文字欄 `PrefText`、名單欄 `PrefTextarea`**（5 個熱鍵、字型／三個代理位址、黑名單與追蹤名單四個 `Textarea`）：handler 本來就是穩定的 `onHotkeyCapture`／`onTextInputChange`，直接收進 memo adapter。名單欄是 autosize，在其中一格打字時其他三格原本每個字都要重量高度。測試另數 `TextInput`／`Textarea`，只管已收的這幾格。
- **其餘下拉選單與憑證欄**：存成數字的滑鼠三顆（中鍵／滾輪／返回）由呼叫端傳 `String(value)`＋`onSelectNum`，選項常數的 value 就是 index 字串；只有 legend 沒有 label 的傳 `ariaLabel`；手機字級的選項文字不走 i18n，傳元件外的常數 `data`；連線方式／編碼、自動登入重複連線也收進 `PrefSelect`（`autoComplete` 照帶）。自動登入帳密／2FA、圖片上傳 token 收進 `PrefText`（多帶 `type`／`autoComplete`／`maxLength`／`error` 字串／`onBlur`／`mt`）。測試另驗改滾輪只重畫那一顆、自動登入分頁打帳號只重畫帳號欄。
- **「一般」分區的段落**（P94）：段落定義在 `src/js/pref_groups.js`（每段只記第一項的 key），設定頁的小標／跳轉列與設定搜尋的副標共用它，是設定表的第一個欄位。守護 `tests/unit/pref_groups.test.jsx`。
- **快速搜尋**：自訂列收成 memo 元件 `QuickSearchCustomRow`（吃整列物件＋帶 id 的穩定 callback；改一列時 `onQuickSearchCustomChange` 只換掉那一列的物件，其他列物件不變 ⇒ 只重畫那一列）。內建項目的標題（名稱＋灰字網址樣板，是 JSX）在 PrefModal 裡 `useMemo` 建一次，`PrefCheckbox` 的 memo 不再被它打穿。測試另驗改一列只重畫那一列，計數對沒有 name 的欄位以 label 計。
- **勾選列的字從索引來**：`PrefCheckRow name="…"` 只寫 name／checked／disabled／onChange，標題與灰字說明取自設定搜尋索引（`pref_search.js#prefItem` 的 `titleKey`／`tooltipKey`）⇒ 設定頁與搜尋結果同一份文字來源。99 列（標題＋說明剛好是索引那兩個鍵的）已換；帶警告字、`description`、說明跟索引不同字的照舊手寫 `PrefCheckbox`。守護：`pref_groups.test.jsx` 驗一般分區每個勾選列的字＝索引，`pref_search_index.test.js` 掃 `PrefCheckRow` 的 name。
- **安全模式反灰從名單來**：`PrefCheckRow` 對 `pref_storage.js#NATIVE_SAFE_MODE_KEYS` 裡的項目自己反灰（安全模式的值走 context）。名單加一項設定頁就跟著反灰。守護 `pref_groups.test.jsx`：安全模式開著時名單每一項的 input 都 disabled。
- **前置開關從索引來**（A7 第九步）：索引項的 `requires`＝「要那一格開著才有作用」（可以一層接一層，`pref_search.js#prefRequiresChain`）。`PrefCheckRow` 只收 `name`＋`values`，自己判斷：前置鏈任一格關掉、或安全模式開著且自己／前置鏈上有一格在名單裡 ⇒ 反灰。memo 比較器只比這一格與前置鏈的值，改別格不重畫。呼叫端的 `disabled` 只留索引表達不了的條件（AI 模型不能用）。勾選列以外的欄位（熱鍵、下拉、文字、名單；A7 第十步）一律寫 `disabled={prefRequiresOff("<key>", values)}`，前置條件同樣只記在索引（數字下拉 0 也算關，例：平滑捲動要滾輪 `mouseWheel` 不是 0）；安全模式只管勾選列，這些欄位照舊不跟著反灰。守護：`pref_modal_requires.test.jsx`（逐列行為表）、`pref_requires_index.test.js`（資料對得起來、JSX 不再手寫 checked 與「上層沒開」）。
- **「一般」分區由索引畫出**（A7 第十三步）：`PrefModal.jsx#PrefIndexRows sectionKey="options_general"` 照索引順序、依每項 `type` 畫欄位（check→`PrefCheckRow`、hotkey→`PrefHotkey`、number→`PrefNumber`，下限取索引的 `min`），`sub` 的連續幾格包進 `.PrefModal__SubOptions`，段落第一項前畫小標。長得不一樣的格子（說明放在勾選框裡、帶警告字、另有 onChange 或另有反灰條件）由呼叫端放進 `custom`（key → JSX），位置仍照索引；索引有、畫不出的 type 直接 throw。新增一般分區的設定只要在索引放對位置。改版前後整個設定頁 DOM 逐字相同。第十四步「右鍵選單與輸入」分區（`options_contextMenu`，14 格全是勾選列，沒有 custom）也改用它。守護：`pref_groups.test.jsx`「由索引畫出」（`INDEX_SECTIONS` 逐區比）（畫面順序＝索引順序、sub 縮排、前置鏈關掉熱鍵反灰）；靜態掃描（`pref_search_index`／`pref_field_type_index`）把 `<PrefIndexRows>` 那幾區的項目當成畫面上有。
- **說明畫在勾選框裡**（A7 第十五步）：舊設定頁有兩種說明寫法（勾選框下另一行灰字 `PrefHint`／Mantine Checkbox 的 `description` 緊貼標題）。後者在索引記 `hintInBox: true`，`PrefCheckRow` 照著畫，一般分區的 `custom` 只剩帶通知權限警告的 `deepLinkHandoffNotify`。安全模式開／關兩種狀態的設定頁 DOM 前後都逐字相同。
- **自動登入分頁也由索引畫出**（A7 第二十三步）：`tooltip_autoLogin`（帳密交給密碼管理員的警告）改掛在憑證分區上；「重複連線」下拉的 autocomplete=off 記成索引的 `noAutofill`，帳號欄記 `credential`。密碼欄（type=password、長度上限）與 2FA 密鑰（前置風險警告、格式錯誤、失焦正規化）留在 `custom`。有／沒有密碼管理員兩種狀態的分頁 DOM 前後逐字相同。至此每個設定分頁的設定格都照索引排（設定備份、快速搜尋自訂列這類不是設定格的照舊手寫）。守護：`pref_modal_autologin_tab.test.jsx`「由索引畫出」。
- **四份設定清單對得起來**（A7「設定表單一來源」的前置守護）：預設值 `DEFAULT_PREFS`、設定索引、安全模式名單 `NATIVE_SAFE_MODE_KEYS`、本機專屬名單 `LOCAL_ONLY_PREF_KEYS` 還是分開手寫。`tests/unit/pref_schema_lists.test.js` 守：每個預設值都有索引項（刻意沒有的寫進 `pref_search.js#PREF_DEFAULTS_NOT_INDEXED` 並附理由）、每個索引項都有預設值、安全模式名單每項是索引裡的勾選格且預設是布林、本機專屬名單每項存在且索引標成 `credential` 的都在裡面。新增設定時這支紅了就照訊息補；之後要併成一張表也靠它確認沒漏。
- **索引搬進葉模組 `pref_schema.js`**（A7「設定表單一來源」第一步）：索引資料與查表函式（`PREF_SEARCH_ITEMS`、`prefItem`、`prefShown`、`prefRequiresChain`…）從 `pref_search.js` 原樣搬出，`pref_search.js` 只留要讀語系字串的比對／排序並 `export *` 轉出，呼叫端不用改。理由：之後要把預設值、安全模式名單、上雲與否併進這張表，開站就載的 `pref_storage` 得 import 它；`pref_search.js` 靜態 import 兩份語系檔，直接 import 會把英文語系拉回主 bundle。守護 `pref_schema_leaf.test.js`（沿靜態 import 走不到 `i18n`／語系檔，報錯印出 import 鏈）。

## Deprecated 瀏覽器 API

已清零：`execCommand('copy')`→`navigator.clipboard.writeText`（正規化在純函式 `string_util.js#normalizeCopyText`，unit＋`ui_behavior.offline.spec.js` 複製冒煙測試守護）、`createEvent('MouseEvents')`→`new MouseEvent`、`touch_controller.js`＋Chrome UA sniffing 整份移除（目標＝桌機瀏覽器）。paste 攔截（`onDOMPaste`）非 deprecated，保留。**別再重複掃描這一區**。
