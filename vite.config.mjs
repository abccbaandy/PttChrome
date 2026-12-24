import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DEV_SERVER_PIDFILE } from './scripts/kill-dev-server.js';
import { attachDevSshRelay } from './tools/ssh-relay/ptt-ssh-relay.mjs';
import { attachTestSite, testSitePort } from './tools/ptt-test-site/ws_bridge.mjs';
import { cspMetaPlugin } from './scripts/csp.mjs';

// Build identity, surfaced in the About tab and the startup console line so a
// running page can be matched to a commit (stale-deploy debugging).
let GIT_COMMIT = 'unknown';
try {
  GIT_COMMIT = execSync('git rev-parse --short HEAD').toString().trim();
} catch (e) {}
// Display in UTC+8 (台灣時間) — the user base is in Taiwan, so a +8 timestamp is
// what people expect to see in the About tab / startup console.
const BUILD_TIME = new Date(Date.now() + 8 * 3600 * 1000)
  .toISOString()
  .replace('T', ' ')
  .replace(/\..+$/, '') + ' (UTC+8)';

// index.html 的 %PTTCHROME_PAGE_TITLE% 佔位替換（取代舊 html-webpack-plugin EJS）。
const htmlVars = () => ({
  name: 'pttchrome:html-vars',
  transformIndexHtml(html) {
    return html.replace(
      /%PTTCHROME_PAGE_TITLE%/g,
      process.env.PTTCHROME_PAGE_TITLE || 'PttChrome'
    );
  },
});

// dev server 開起來時把自己的 PID 寫進本 checkout 的 pidfile。
// SessionEnd hook 跑 `kill-dev-server.js --own` 只殺這個 PID ⇒ 多個 worktree session
// 並行時，誰結束都不會砍到別人的 dev server（8080 上是誰的，只看 port 分不出來）。
const devServerPidfile = () => ({
  name: 'pttchrome:dev-server-pidfile',
  apply: 'serve',
  configureServer(server) {
    try {
      fs.mkdirSync(path.dirname(DEV_SERVER_PIDFILE), { recursive: true });
      fs.writeFileSync(DEV_SERVER_PIDFILE, String(process.pid));
    } catch (e) {}
    server.httpServer?.once('close', () => {
      try {
        if (fs.readFileSync(DEV_SERVER_PIDFILE, 'utf8') === String(process.pid)) fs.unlinkSync(DEV_SERVER_PIDFILE);
      } catch (e) {}
    });
  },
});

// dev 內建 /ssh relay：WebSocket ⇄ TCP ptt.cc:22，SSH 在頁面裡解開（docs/ssh.md）。
// 與自架小程式共用同一份實作（tools/ssh-relay/ptt-ssh-relay.mjs）；dev 只收同源頁面、不帶 token。
// 協議選 SSH 時 dev 的站台是 wssh://{pageHost}/ssh（src/js/util.js#sshSiteFromPrefs）。
const devSshRelay = () => ({
  name: 'pttchrome:dev-ssh-relay',
  apply: 'serve',
  configureServer(server) {
    if (server.httpServer) attachDevSshRelay(server.httpServer);
  },
});

// 測試站（docs/ptt-test-site.md）：env PTT_TEST_SITE_PORT 有設時，/bbs 不連真 PTT，改接本機架的那一站。
const TEST_SITE_PORT = testSitePort();
const testSiteBridge = () => ({
  name: 'pttchrome:test-site-bridge',
  apply: 'serve',
  configureServer(server) {
    if (TEST_SITE_PORT && server.httpServer) attachTestSite(server.httpServer, TEST_SITE_PORT);
  },
});

export default defineConfig(({ command }) => {
  // dev server（vite serve）＝ developer mode；vite build ＝ production。
  // 例外 PTTCHROME_E2E_BUNDLE=1：打包版但保留 developer mode（e2e 探針 window.__app 等），輸出到
  // dist-e2e/。給 android e2e 用：模擬器上逐一載入 dev server 的未打包模組每次開站要 9～12s，
  // 打包版只要幾個檔（tests/e2e/android/bundle_server.js）。絕不部署。
  const E2E_BUNDLE = command === 'build' && process.env.PTTCHROME_E2E_BUNDLE === '1';
  const DEVELOPER_MODE = command === 'serve' || E2E_BUNDLE;
  return {
    // 部署在 GitHub Pages 子路徑，所有資源引用走相對路徑。
    base: './',
    // cspMetaPlugin 只在 build 注入 <meta> CSP（scripts/csp.mjs、docs/csp-hardening.md）。
    plugins: [react(), htmlVars(), devServerPidfile(), devSshRelay(), testSiteBridge(), cspMetaPlugin()],
    // .bin（Big5 轉碼表）與 .bmp 不在 Vite 內建 asset 清單，明確納入。
    assetsInclude: ['**/*.bin', '**/*.bmp'],
    define: {
      'process.env.PTTCHROME_PAGE_TITLE': JSON.stringify(process.env.PTTCHROME_PAGE_TITLE || 'PttChrome'),
      // dev：`{pageHost}` 在 runtime 換成 location.host（util.js#resolveDefaultSite），
      // 所以從區網位址開站（手機實測）也會打到這台 dev server 的 /bbs proxy。
      'process.env.DEFAULT_SITE': JSON.stringify(DEVELOPER_MODE ? 'wstelnet://{pageHost}/bbs' : 'wsstelnet://ws.ptt.cc/bbs'),
      // 協議選 SSH、relay 欄位空白時（util.js#defaultSshSite）：dev 走自己的 /ssh relay，
      // 正式版留 undefined ⇒ 用公用 Worker（util.js#DEFAULT_SSH_RELAY_HOST）。
      'process.env.DEFAULT_SSH_SITE': JSON.stringify(DEVELOPER_MODE ? 'wssh://{pageHost}/ssh' : ''),
      // Default OFF: ignore ?site= in the URL (a page-author/link could otherwise
      // point the client at an arbitrary WebSocket host). Users who want a custom
      // proxy set it in Preferences instead (useProxy + proxyUrl, see pref_storage.js).
      // Set ALLOW_SITE_IN_QUERY=yes to re-enable the query override.
      'process.env.ALLOW_SITE_IN_QUERY': JSON.stringify(process.env.ALLOW_SITE_IN_QUERY === 'yes'),
      'process.env.DEVELOPER_MODE': JSON.stringify(DEVELOPER_MODE),
      // App Check debug token for local dev (pref_sync.js). Comes from the
      // developer's machine env, never from the repo — a registered debug
      // token bypasses reCAPTCHA, so committing it would defeat App Check.
      // Unset → undefined → pref_sync falls back to per-profile auto tokens.
      'process.env.APPCHECK_DEBUG_TOKEN': JSON.stringify(process.env.APPCHECK_DEBUG_TOKEN) || 'undefined',
      'process.env.GIT_COMMIT': JSON.stringify(GIT_COMMIT),
      'process.env.BUILD_TIME': JSON.stringify(BUILD_TIME),
      // Emulator hookup in pref_sync.js is test-only (set by the integration
      // runner); pin to undefined so the minifier drops it.
      'process.env.FIRESTORE_EMULATOR_HOST': 'undefined',
      'process.env.FIREBASE_AUTH_EMULATOR_HOST': 'undefined',
      'process.env.GCLOUD_PROJECT': 'undefined',
    },
    build: {
      outDir: E2E_BUNDLE ? 'dist-e2e' : 'dist',
      emptyOutDir: true,
      sourcemap: !E2E_BUNDLE,
      // 目標＝主流桌機瀏覽器現代版（見 CLAUDE.md 慣例）；不考慮手機/舊版/冷門瀏覽器。
      //
      // **用 Vite 的字面值，不要手寫版本號陣列**。'baseline-widely-available' 由 Vite
      // 解析成 Baseline Widely Available 那組（Vite 8.2 ＝ chrome111/edge111/firefox114/
      // safari16.4/ios16.4，基準日 2025-05-01），而且**每個 Vite major 會自己往前 bump**
      // ⇒ 零維護。手寫的下場就是它原本的樣子：釘在 chrome110/firefox110/safari16
      //（2023 年初）三年沒人動，比慣例寫的「現代版」寬鬆得多，且沒有任何依據來源。
      // Baseline Widely Available ＝ 所有核心瀏覽器支援滿 30 個月，是 WebDX 的標準定義。
      //
      // **代價（記著）**：這條線不含 `:has()`（要 Firefox 121）與原生 CSS nesting。
      // 而 Playwright 跑的是它自帶的最新瀏覽器 ⇒ **用了超出 target 的 CSS 特性，測試
      // 一條都不會紅**，這個設定是唯一防線。CSS 的選擇器清單裡只要有一個無效，整條
      // 規則會被丟棄（2026-09 灰階鈕的 `:has()` 差點踩到，見 docs/easy-reading.md）。
      target: 'baseline-widely-available',
      // 體積警告門檻（沿用舊 webpack performance 調校精神）：基線 entry ~709KB
      //（React+Mantine+app）、firebase lazy chunk ~567KB，皆屬預期；門檻設在
      // 基線之上以濾噪音，仍能抓真正異常肥大。
      chunkSizeWarningLimit: 800,
    },
    // firebase 是 runtime 才 dynamic import 的 lazy 依賴：先預打包，避免 dev
    // server 冷快取時 mid-session 才發現 → re-optimize → 強制 full reload
    //（會把跑到一半的 e2e 頁面重載炸掉）。
    optimizeDeps: {
      // 依賴掃描只從 app 自己的入口出發。預設會掃專案底下**所有** .html，連到
      // gitignore 掉的 3rd_script/（別人的專案原始碼，研究用）⇒ 每次開 dev server 都印
      // 一整串「Failed to run dependency scan … Are they installed?」，還會因此跳過整個
      // 預打包（firebase 那組 include 一起失效）。守護 tests/unit/vite_dep_scan_entries.test.js。
      entries: ['index.html'],
      include: [
        'firebase/app',
        'firebase/auth',
        'firebase/firestore',
        'firebase/app-check',
      ],
    },
    server: {
      port: 8080,
      strictPort: true,
      // 明確開：Vite 8 預設是「偵測到 AI agent 才開」⇒ CI／人手跑的 dev server 行為不同
      //（offline harness 的 HMR 流量測試本機綠、CI 必紅）。守護 tests/unit/vite_forward_console.test.js。
      forwardConsole: true,
      watch: {
        // build 產物與測試報告非 source：一旦被監看，e2e 進行中跑 `yarn build`
        // 或 Playwright 寫報告會觸發 dev server 廣播 full reload，炸掉被測頁面。
        ignored: ['**/dist/**', '**/playwright-report/**', '**/test-results/**', '**/3rd_script/**', '**/.claude/worktrees/**'],
      },
      proxy: TEST_SITE_PORT ? {} : {
        // dev 內建 /bbs WebSocket proxy：改寫 Origin→term.ptt.cc 直連真 PTT
        //（ws.ptt.cc 的白名單不收 ws.ptt.cc 自己）。
        '/bbs': {
          target: 'https://ws.ptt.cc',
          secure: true,
          ws: true,
          changeOrigin: true,
          configure(proxy) {
            proxy.on('proxyReqWs', (proxyReq) => {
              proxyReq.setHeader('origin', 'https://term.ptt.cc');
            });
          },
        },
      },
    },
  };
});
