const { defineConfig, devices } = require('@playwright/test');
const { e2eWorkers } = require('./tests/e2e/workers_policy');
const { assertNotWorktree } = require('./scripts/worktree');
const { E2E_LOCALE } = require('./tests/e2e/e2e_locale');

// git worktree 裡禁跑任何 Playwright project（exit 2），理由與逃生門見 scripts/worktree.js。
// 放在 config 而非 package.json：直接 `npx playwright test` 也擋得到。
// unit 會 import 本檔讀設定（VITEST 由 vitest 設定），不可在那時 exit。
if (!process.env.VITEST) assertNotWorktree('Playwright e2e');

// 逆境 project 的 spec 清單（詳見下方 offline-slow 的註解）。
// 這兩個常數被 tests/unit/e2e_layout_settle.test.js 讀去做靜態守護，改名要一起改。
const ADVERSE_LAYOUT_SPECS = [
  'offline/mouse.offline.spec.js',
  'offline/pusher_highlight.offline.spec.js',
  'offline/blacklist_quick_add.offline.spec.js',
  'offline/comment_merge.offline.spec.js',
  'offline/enhance.offline.spec.js',
];
// quick_search 不在清單：它不走 bootOffline／installOfflineNetwork（沒有圖片網路），
// 放進來三個逆境桶只是同一條原封不動重跑三次（守護 e2e_layout_settle.test.js）。
// image_load_conditions 刻意**不在**逆境清單裡：它自己用 bootOffline 的 imageProfile
// 逐條指定情境（明確傳入的優先序高於 project 名），放進來只會原封不動再跑一次。
const ADVERSE_IMAGE_SPECS = [
  'offline/lazy_preview_blank.offline.spec.js',
  'offline/lazy_preview_enlarge_blank.offline.spec.js',
  'offline/lazy_preview_margin.offline.spec.js',
  'offline/easy-reading.offline.spec.js',
  'offline/easy_reading_scroll_jump.offline.spec.js',
];

// offline project 的「瀏覽器層硬斷網」。第三層防線，上面兩層是
//   1. helpers/replay.js#installOfflineNetwork 的述詞 route（正常路徑全部本地回應）
//   2. helpers/offline_images.js#GONE_ORIGIN（轉址終點鑄在保留域，不沿用原址）
// 為什麼還需要第三層：2026-08-28 發現 offline e2e 每輪都真的去打自架的 imgur 快取
// Worker（access log 實錄 `GET /__offline-gone__/783.png`）。成因是 `route.fulfill`
// 吐出的 301 會被 Chromium 跟隨，而那一跳**不再經過 page.route** —— 從測試這一端
// 完全看不出來（handler 只被打到一次、served 也沒有它），卻是真的送上公網。
// 述詞 route 有多少種繞法無法窮舉，所以直接把瀏覽器的出口封死：指向一個必定連不上
// 的 proxy，localhost 照舊直連（dev server／stub WS 不受影響；被 route.fulfill 接住
// 的請求根本不走網路，也不受影響）。
const OFFLINE_NO_NETWORK = {
  server: 'http://127.0.0.1:1',
  bypass: 'localhost,127.0.0.1,::1',
};

// 逆境三桶共用的 use。與一般 offline 的唯一差別是**本機關掉錄影**：
// `video: 'retain-on-failure'` 是每條測試都在錄、只有失敗才留檔 ⇒ 一輪 189 條就是
// 189 份 screencast 通道與暫存檔 handle，是本機 Windows 撞 STATUS_DLL_INIT_FAILED
// （見 scripts/run-adverse-e2e.mjs 開頭）的養分之一。CI 是 Linux，沒有那個 session
// 資源上限 ⇒ 只在本機關（PR／合併後的 CI 用 E2E_VIDEO=off，見下方 use.video）。
// screenshot/trace 不動：前者只在失敗時抓、後者沒 retry 就不錄，成本近乎零。
const ADVERSE_USE = {
  ...devices['Desktop Chrome'],
  proxy: OFFLINE_NO_NETWORK,
  video: process.env.E2E_VIDEO || (process.env.CI ? 'retain-on-failure' : 'off'),
};

// E2E 測試：用真實 Chromium 驅動 pttchrome 連真實 PTT。
// dev server 由 webServer 自動啟動（已手動 yarn start 時會 reuse）。
module.exports = defineConfig({
  testDir: './tests/e2e',
  // 目前只負責清掉 DDoS/BOT 封鎖閂鎖，讓它只在同一輪內有效（見 tests/e2e/global-setup.js）。
  globalSetup: './tests/e2e/global-setup.js',
  // BBS 連線/登入較慢，timeout 放寬
  timeout: 60000,
  expect: { timeout: 15000 },
  fullyParallel: false,
  // 只跑 offline* 時多 worker，其餘（含 live、未指定 project）恆 1。理由見 tests/e2e/workers_policy.js。
  workers: e2eWorkers(process.argv, process.env),
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://localhost:8080',
    // 介面一律中文（headless 預設 en-US ⇒ app 會選英文）。理由見 tests/e2e/e2e_locale.js。
    locale: E2E_LOCALE,
    headless: true,
    screenshot: 'only-on-failure',
    // 'retain-on-failure' 也是每條都錄、綠了才丟，吃掉約 17% 的時間 ⇒ test.yml 用 E2E_VIDEO=off，紅的那幾條
    // 另外補錄一次當證據（docs/ci-troubleshooting.md「CI 耗時」）；本機與每天的 Flaky Hunt 照錄。
    video: process.env.E2E_VIDEO || 'retain-on-failure',
    // trace 不准改成每條都錄（'on'／'retain-on-failure'）：錄製開銷會改變時序，CI 上好讀類
    // spec（PageDown 只送一次、游標即時移動）會整批假紅。失敗現場靠 screenshot＋video，
    // CI 失敗時上傳 test-results/（.github/workflows/test.yml）。
    // 守護 tests/unit/ci_playwright_container.test.js。
    trace: 'on-first-retry',
  },
  // 各 project 共用同一个 webServer（Vite dev server）：
  // - preflight：连线健检（tests/e2e/preflight.setup.js），只验「连得到 PTT」。
  // - live   ：连真实 PTT 的 e2e（现有 spec），排除 offline/ 与 tools/。
  // - offline：离线重放（tests/e2e/offline/**），用 stub WebSocket + cassette，零网络。
  // - record ：一次性录制器（tools/record-cassette.spec.js），连真实 PTT(guest) 产出 cassette。
  // 见 docs/offline-replay-testing.md。
  //
  // live／record 依赖 preflight：PTT 维护／不可达时，整包不跑，只留一则明确结论，
  // 而不是 20 几条各自 waitForScreen timeout（看不出是 PTT 掛了还是本专案 code 坏了）。
  projects: [
    {
      name: 'preflight',
      use: { ...devices['Desktop Chrome'] },
      testMatch: 'preflight.setup.js',
    },
    {
      name: 'live',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['preflight'],
      testIgnore: ['offline/**', 'android/**', 'test-site/**', 'tools/**', 'preflight.setup.js'],
    },
    {
      name: 'offline',
      fullyParallel: true,
      use: { ...devices['Desktop Chrome'], proxy: OFFLINE_NO_NETWORK },
      testMatch: 'offline/**/*.spec.js',
      testIgnore: 'offline/mobile_*.spec.js',
    },
    {
      // offline-mobile：手機版面（docs/mobile.md）。Pixel 7 模擬 ＝ hasTouch + isMobile
      // ⇒ Chromium 回報 pointer: coarse、hover: none，App 自動進手機模式。
      // 桌機 project 排除 mobile_* spec（它們斷言的是手機行為）。
      // 非整數 DPR（2.625）⇒ 列高是小數，是 scrollTop 量化少算一列（手機 PgUp「卡住」，
      // list_scroll.js#SCROLL_QUANT_EPS）唯一測得到的環境。手機的列表是卡片版
      // （Phase 4），那條守護在 mobile_list_cards；easy-reading-list 是 80 欄格線的斷言，
      // 只在桌機 project 跑。
      //
      // 視窗高刻意壓到 390（Pixel 7 的寬度／DPR／觸控照舊）：手機模式的列數＝高度 / 16px
      // （mobile_layout.mobileTermGeometry），而**錄製檔全是 24 列**——原生 839px 高會
      // 給 52 列，重放永遠湊不成完整一屏（好讀等不到翻頁）。390 ⇒ 24 列。
      name: 'offline-mobile',
      fullyParallel: true,
      use: {
        ...devices['Pixel 7'],
        viewport: { width: 412, height: 390 },
        proxy: OFFLINE_NO_NETWORK,
      },
      testMatch: ['offline/mobile_*.spec.js'],
    },
    {
      // offline-firefox：只跑「選取文字」那支。issue #22 的兩個症狀（選取自動複製、
      // 右鍵快速搜尋帶入選取）只在 Firefox 壞，Chromium 永遠綠 —— 沒有真 Firefox
      // 就沒有回歸守護。其餘 offline spec 仍只跑 chromium（不少 spec 依賴
      // grantPermissions 之類的 Chromium-only 行為）。
      // 本機首次需 `yarn playwright install firefox`。
      //
      // MOZ_DISABLE_CONTENT_SANDBOX：Windows 上 Firefox 的 content sandbox 有時
      // 起不來，症狀是**每一條都** `browserContext.newPage: Test timeout`，瀏覽器
      // log 只有 `RenderCompositorSWGL failed mapping default framebuffer` 與
      // `remoteTab is null`（＝content process 沒生出來），看起來像被測 code 大爆炸，
      // 其實連空白頁都開不了。實測（2026-08-15）headless/有頭、關 WebRender、關硬體
      // 加速、`security.sandbox.content.level=0`、關 fission/e10s 全都無效，只有這個
      // 環境變數能救。測試瀏覽器只載入本機 dev server 與 fixture，關掉 content
      // sandbox 沒有實際風險。
      //
      // fast-fallback-to-IPv4=false：Windows 上 vite 只綁 `[::1]:8080`，Firefox 的
      // happy-eyeballs 在多 worker 負載下會並行開 IPv4 備援打到 `127.0.0.1:8080`，
      // refused 直接讓 page.goto 失敗（每輪隨機紅幾條、子集都不同）。守護與實測數據見
      // tests/unit/e2e_firefox_localhost.test.js。
      name: 'offline-firefox',
      fullyParallel: true,
      use: {
        ...devices['Desktop Firefox'],
        proxy: OFFLINE_NO_NETWORK,
        launchOptions: {
          env: { ...process.env, MOZ_DISABLE_CONTENT_SANDBOX: '1' },
          firefoxUserPrefs: { 'network.http.fast-fallback-to-IPv4': false },
        },
      },
      testMatch: 'offline/selection.offline.spec.js',
    },
    // ---- 逆境 project（`yarn test:e2e:offline:adverse`，CI 另開一個平行 job）----
    // 同一批 offline spec，但圖片改成「壞掉／很慢／混合」。目的是把 CI 偶發紅變成
    // **必現紅**：本機 fixture 圖秒回，版面在測試量座標之前就穩了，所以「捲完立刻量
    // getBoundingClientRect」這類 bug 本機永遠測不出來（50fa35c 的現場）。
    // profile 由 project 名推導（helpers/offline_images.js#profileFromProjectName），
    // 不需要 cross-env。
    //
    // 兩層清單，分法的理由：
    //   Tier A（ADVERSE_LAYOUT_SPECS）＝版面／座標敏感，但與圖片**成敗**無關 ⇒ 三種
    //     逆境都跑，斷言語義完全不變。
    //   Tier B（ADVERSE_IMAGE_SPECS）＝主題就是圖片本身，「圖有高度」是它的前提 ⇒
    //     只跑 slow（最終 DOM 與 cache 相同，只是慢）。broken 下的行為由
    //     image_load_conditions.offline.spec.js 專門驗，那裡的斷言是為 broken 寫的。
    {
      name: 'offline-slow',
      use: ADVERSE_USE,
      fullyParallel: true,
      timeout: 300000,
      testMatch: [...ADVERSE_LAYOUT_SPECS, ...ADVERSE_IMAGE_SPECS],
    },
    {
      name: 'offline-broken',
      use: ADVERSE_USE,
      fullyParallel: true,
      timeout: 300000,
      testMatch: ADVERSE_LAYOUT_SPECS,
    },
    {
      name: 'offline-mixed',
      use: ADVERSE_USE,
      fullyParallel: true,
      timeout: 300000,
      testMatch: ADVERSE_LAYOUT_SPECS,
    },
    {
      // android：真 Android Chrome（模擬器）。`yarn test:e2e:android`（scripts/run-android-e2e.mjs）
      // 負責找／開模擬器；page/context 由 android/fixtures.js 覆寫成手機裡的 Chrome，
      // 桌機瀏覽器不會啟動。只有一台模擬器 ⇒ 名稱不得以 offline 開頭（workers_policy 恆 1）。
      // 見 docs/android-e2e.md。
      name: 'android',
      timeout: 120000,
      // 錄影走桌機 screencast，launchBrowser 的 context 不支援；失敗現場留截圖。
      use: { video: 'off', trace: 'off' },
      testMatch: 'android/**/*.android.spec.js',
    },
    {
      // test-site：連自己架的 PTT（upstream 原始碼整站，tools/ptt-test-site），登入不受 PTT 額度限制。
      // 要先開站並設 PTT_TEST_SITE_PORT，見 docs/ptt-test-site.md。
      // channel：CI 的 runner 直接用內建的 Chrome（這個 job 要編 upstream，不能跑在 Playwright image 裡）。
      name: 'test-site',
      timeout: 120000,
      // video 關：錄影要 Playwright 自己的 ffmpeg，這個 job 不裝瀏覽器；spec 自己每一步截圖。
      use: { ...devices['Desktop Chrome'], channel: process.env.PTT_TEST_CHANNEL || undefined, video: 'off' },
      testMatch: 'test-site/**/*.spec.js',
    },
    {
      name: 'record',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['preflight'],
      testMatch: ['tools/record-cassette.spec.js', 'tools/record-scenarios.spec.js'],
    },
    {
      // offline-triage：live 錄製檔逐幀重放＋不跑版檢查，紅幀切成待轉素材
      // （`yarn triage:recordings`，見 docs/offline-replay-testing.md「live 錄製檔分流」）。
      // 零網路（同 offline 硬斷網）；會寫 cassettes/pending/，所以**不在** test:e2e:offline 裡。
      // 每卷寫自己檔名開頭的檔、彼此無相依 ⇒ 名稱以 offline 開頭，可多 worker。
      name: 'offline-triage',
      fullyParallel: true,
      use: { ...devices['Desktop Chrome'], proxy: OFFLINE_NO_NETWORK, video: 'off' },
      testMatch: 'tools/triage-recordings.spec.js',
    },
  ],
  webServer: {
    // 直接跑單一 node 進程（vite bin），不經 npx/yarn 多層 wrapper，
    // teardown 才殺得乾淨、不留孤兒。vite serve 即 development mode，無需 NODE_ENV。
    // E2E_SERVER=bundle（CI 的 offline shard 設）：改開打包版（scripts/serve-e2e-bundle.mjs，
    // 保留 developer mode 探針），開站不用逐一載入未打包模組。live／record 不准用（/bbs proxy 只有 dev server 有）。
    command: process.env.E2E_SERVER === 'bundle' ? 'node scripts/serve-e2e-bundle.mjs' : 'node node_modules/vite/bin/vite.js',
    url: 'http://localhost:8080',
    timeout: 180000,
    // teardown 先送 SIGTERM 讓 dev server 自己收掉 socket，再強制收。
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    // 直接 npx playwright test（不走 yarn 前置 kill:dev）時仍能附到手動 dev server；
    // 走 yarn 腳本時前置已 kill:dev 清空 8080，等於每次全新，杜絕 stale bundle。
    reuseExistingServer: true,
  },
});
