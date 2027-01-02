// Android spec 共用的「開一個畫面」與「真觸控」helper（設計見 docs/android-e2e.md）。
// 觸控一律走 OS 的 input injection（`adb shell input …`），經過 Android 自己的觸控／IME／
// 返回鍵管線 —— 這正是桌機 CDP 做不出來的那段。
const { expect, webviewOrigin, envError } = require('./fixtures');
const ptt = require('../helpers/ptt');
const {
  findCassette,
  bootOffline,
  replayCassette,
  replayListCassette,
  installReplay,
  installOfflineNetwork,
  offlineImageProfile,
  waitConnected,
} = require('../helpers/replay');
const { toDevicePoint, imeShowRequests, parseResumedActivity } = require('./android_env');

const article = findCassette('article');

// 模擬器的觸控螢幕帶 STYLUS source ⇒ Chrome 回報 pointer: fine（實測，CDP 的
// setEmulatedMedia 蓋不掉）⇒ auto 判不成手機。用產品自己的逃生門 pref 強制手機版面；
// 觸控本身仍是真的。必須在 goto 前就位（開站即套版面）。
async function forceMobileLayout(page, prefs = {}) {
  await page.addInitScript(
    ({ KEY, extra }) => {
      const cur = JSON.parse(window.localStorage.getItem(KEY) || '{}');
      const values = Object.assign({}, cur.values, { mobileLayout: 'on', enableEasyReading: false }, extra);
      window.localStorage.setItem(KEY, JSON.stringify({ values }));
    },
    { KEY: ptt.PREF_KEY, extra: prefs }
  );
}

// opts.reload 用的開站：頁面已經開著，裝好 stub 後重載。
async function reloadOffline(page) {
  await installReplay(page);
  await installOfflineNetwork(page, { profile: offlineImageProfile() });
  await page.reload();
  await waitConnected(page);
}

// 一般終端機畫面（預設不開好讀）。不開好讀 ⇒ 不需要「一屏 24 列」，模擬器用原生 Pixel 6
// 尺寸（49 列，cassette 的 24 列畫在上半部）——跟真手機同一個長條比例。
// 注意：49 列時 cassette 的狀態列不在底列 ⇒ pageState 0（不是「文章頁」），依畫面判讀的
// 行為（nav_key_gate 等）會照實擋下。
// opts.cassette：換一卷（預設第一卷 article）。
// opts.reload：頁面已經開著（APK 的 WebView 開機就載好了）⇒ 裝好 stub／init script 後 reload，
// 不 goto（goto 會多一筆 history）。
async function openScreen(page, prefs = {}, opts = {}) {
  const t0 = Date.now();
  await forceMobileLayout(page, prefs);
  if (opts.reload) {
    await reloadOffline(page);
  } else {
    await bootOffline(page, ptt);
  }
  if (!(await page.evaluate(() => window.__app.mobile))) {
    throw envError('沒有進手機版面（mobileLayout pref 沒套上）');
  }
  await replayCassette(page, opts.cassette || article, { easyReading: !!prefs.enableEasyReading });
  await expect.poll(() => page.evaluate(() => window.__app.buf.getRowText(0).trim().length)).toBeGreaterThan(0);
  // 開站＋重放到第一個畫面花多久（dev server 未打包的模組在模擬器上逐一載入；見 fixtures.js 的 context）。
  console.log(`[android] openScreen${opts.reload ? '（reload）' : ''}：${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

// 列表好讀的卡片畫面（view.listCards）。cassette 是 24 列，模擬器原生 49 列 ⇒ 呼叫端要先
// 用 `wm size` 縮螢幕高，讓手機版面的 rows 落到下限 24（mobile_layout.mobileTermGeometry）。
// 不用 setDeviceMetricsOverride 湊列數：觸控 y 會偏（見 docs/android-e2e.md）。
// opts.reload：同 openScreen（APK）。
async function openListCards(page, cassette, opts = {}) {
  const t0 = Date.now();
  await forceMobileLayout(page);
  if (opts.reload) await reloadOffline(page);
  else await bootOffline(page, ptt);
  console.log(`[android] openListCards bootOffline：${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (!(await page.evaluate(() => window.__app.mobile))) {
    throw envError('沒有進手機版面（mobileLayout pref 沒套上）');
  }
  const rows = await page.evaluate(() => window.__app.buf.rows);
  if (rows !== ((cassette && cassette.rows) || 24)) {
    throw envError(`手機版面 rows=${rows}，對不上 cassette（wm size 沒把螢幕縮夠矮？）`);
  }
  await replayListCassette(page, cassette);
  await page.waitForFunction(() => window.__app.buf.pageState === 2);
  await ptt.applyPrefs(page, { enableEasyReadingList: true });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const app = window.__app;
        return app.listSession.state === 'active' && app.view.listCards && app.commandQueue.idle;
      })
    , { timeout: 20000 })
    .toBe(true);
}

// capture 階段記下每個觸控 pointerdown（React listener 之前），給落點自檢用。
async function recordTouches(page) {
  await page.evaluate(() => {
    window.__down = [];
    window.addEventListener(
      'pointerdown',
      (ev) => window.__down.push({ x: ev.clientX, y: ev.clientY, type: ev.pointerType }),
      true
    );
  });
}

// 觸控落點自檢：頁面收到的最後一個觸控 pointerdown 必須在目標 4px 內 —— 對不上就是
// 座標換算錯（環境問題），不是被測行為。
async function checkLanding(page, pt, origin, nth) {
  await expect.poll(() => page.evaluate(() => window.__down.filter((d) => d.type === 'touch').length)).toBe(nth);
  const down = await page.evaluate(() => window.__down.filter((d) => d.type === 'touch').pop());
  if (Math.abs(down.x - pt.x) > 4 || Math.abs(down.y - pt.y) > 4) {
    throw envError(`觸控落點偏移：目標 ${JSON.stringify(pt)}，實際 ${JSON.stringify(down)}，WebView ${JSON.stringify(origin)}`);
  }
}

// 元素中心（CSS px）＋DPR。量不到（不在畫面上）⇒ null。
const centerOf = (page, selector) =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, dpr: devicePixelRatio };
  }, selector);

// 終端機上一個「點了不會做任何事」的點：可視範圍內、底下沒有連結／按鈕的空白列。
// **不可以點 #mainContainer 中心**：cassette 的 24 列畫在上半部，中心常剛好落在文章網址
// 連結上 ⇒ 開新分頁（實測：之後的返回鍵是在關那個分頁，不是被測的 sentinel）。
const blankTerminalPoint = (page) =>
  page.evaluate(() => {
    const main = document.getElementById('mainContainer').getBoundingClientRect();
    const bar = document.querySelector('.mobileToolbarBar');
    const bottom = Math.min(main.bottom, bar ? bar.getBoundingClientRect().top : innerHeight) - 24;
    for (let y = bottom; y > main.top + 8; y -= 8) {
      const x = main.left + 24;
      const mc = document.getElementById('mainContainer');
      const el = document.elementFromPoint(x, y);
      if (!el || !mc.contains(el)) continue;
      if (el.closest('a, button, [link="true"], [data-own-control], img')) continue;
      if (el !== mc && (el.textContent || '').trim()) continue;
      return { x, y, dpr: devicePixelRatio };
    }
    return null;
  });

// 真 tap（OS 層 `input tap`）。target：selector（點元素中心）或 'blank-terminal'。需先 recordTouches。
async function tap(page, device, target) {
  const pt = target === 'blank-terminal' ? await blankTerminalPoint(page) : await centerOf(page, target);
  expect(pt, `${target} 不在畫面上`).not.toBeNull();
  const before = await page.evaluate(() => window.__down.filter((d) => d.type === 'touch').length);
  const origin = await webviewOrigin(device);
  const p = toDevicePoint(origin, pt.dpr, pt);
  await device.shell(`input tap ${p.x} ${p.y}`);
  await checkLanding(page, pt, origin, before + 1);
}

// 真按鍵（OS 層 `input keyevent`），例如 KEYCODE_BACK。
const keyevent = (device, code) => device.shell(`input keyevent ${code}`);

// app 送給 PTT 的 bytes（重放的假 WebSocket）。重放結束後才開始收。
async function collectSent(page) {
  await page.evaluate(() => {
    window.__sent = [];
    window.__stubWSSent = (s) => window.__sent.push(s);
  });
}
// 不含連線檢查：切到別的 App 再回來、手機網路一有變動就會送 telnet 的 IAC DO TIMING-MARK，後面緊跟一個沒有作用的
// 鍵（F12，或底列是水球時的 ^L，src/js/server_wake.js）。什麼時候送看模擬器的網路通知，跟被測的操作無關。
const LINE_CHECK_RE = /\xff\xfd\x06(?:\x1b\[24~|\x0c)?/g;
const sentText = async (page) =>
  (await page.evaluate(() => (window.__sent || []).join(''))).replace(LINE_CHECK_RE, '');

// 軟鍵盤蓋住的高度（CSS px）：layout viewport 底 − visual viewport 底。Chrome 預設
// resizes-visual：鍵盤升起只縮 visual viewport（產品的 keyboardInset 也是這樣量）。
const keyboardCover = (page) =>
  page.evaluate(() => {
    const vv = window.visualViewport;
    // Math.max 也把 -0 正規化成 0（toBe 用 Object.is）。
    return Math.max(0, Math.round(document.documentElement.clientHeight - (vv.offsetTop + vv.height)));
  });

// 系統此刻有沒有顯示軟鍵盤（OS 層的答案）。網頁自己的 softKeyboard／--kb-inset 不能用來證明
// 「鍵盤沒出現」：系統自己叫出來的鍵盤，網頁以為沒開、那兩個都還是關的。
const imeShown = (device) =>
  device.shell('dumpsys input_method').then((b) => /\bmInputShown=true\b/.test(String(b)));

// 按 Home 離開、再從桌面圖示那條路回來（launcher intent），然後看一段時間鍵盤有沒有自己跳出來。
// 回傳觀察期間每次取樣的結果。quick：不等離開完成就叫回來（切出去馬上切回）；beforeReturn：叫回來之前先等它。
async function leaveAndReturn(device, { component, away, back, quick, beforeReturn }) {
  const launch = `am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${component}`;
  if (quick) {
    await device.shell(`input keyevent KEYCODE_HOME; sleep 0.3; ${launch}`);
  } else {
    await device.shell('input keyevent KEYCODE_HOME');
    await expect.poll(away, { timeout: 15000, message: '按 Home 後沒有離開' }).toBe(true);
    if (beforeReturn) await beforeReturn();
    await device.shell(launch);
  }
  await expect.poll(back, { timeout: 15000, message: '沒有回到前景' }).toBe(true);
  const seen = [];
  const end = Date.now() + 3000;
  while (Date.now() < end || seen.length < 7) {
    seen.push(await imeShown(device));
    // sleep-ok: 要證明的是「這段時間內都沒有出現」，沒有事件可等；取樣間隔。
    await new Promise((r) => setTimeout(r, 400));
  }
  return seen;
}

// 「鍵盤為什麼自己出現」的現場：網頁這邊每次焦點／可見性／鍵盤高度變化。toLogcat：同時寫進
// logcat（tag KB_LOG），Playwright 斷開之後也看得到。
const KB_LOG = '[kb-e2e]';
async function recordKeyboard(page, { toLogcat = false } = {}) {
  await page.evaluate(
    ({ tag, on }) => {
      window.__kbLog = [];
      window.__kbToLogcat = on;
      if (window.__kbInstalled) return;
      window.__kbInstalled = true;
      const app = window.__app;
      const log = (ev, more) => {
        const a = document.activeElement;
        const flags = `${document.hidden ? 'hidden' : 'visible'}${document.hasFocus() ? '+win' : ''}`;
        const line = `${Date.now()} ${ev}${more || ''} el=${a ? a.id || a.tagName : '-'} ${flags} soft=${app.softKeyboard} kb=${app._keyboardInset}`;
        window.__kbLog.push(line);
        if (window.__kbToLogcat) console.log(`${tag} ${line}`);
      };
      ['focusin', 'focusout'].forEach((t) => document.addEventListener(t, () => log(t), true));
      ['focus', 'blur'].forEach((t) => window.addEventListener(t, () => log(t)));
      document.addEventListener('visibilitychange', () => log('visibility'));
      window.addEventListener('pttandroid:ime', (e) => log('ime', `=${e.detail.inset}`));
      window.addEventListener('keydown', (e) => log('keydown', `=${e.key}`), true);
      if (on) window.__stubWSSent = (s) => log('sent', `=${JSON.stringify(s)}`);
    },
    { tag: KB_LOG, on: toLogcat }
  );
}
const keyboardLogcat = (device) =>
  device.shell('logcat -d -v raw -s chromium:I').then((b) => {
    const at = (l) => l.indexOf(KB_LOG);
    return String(b).split('\n').filter((l) => at(l) >= 0)
      .map((l) => l.slice(at(l) + KB_LOG.length + 1).replace(/", source:.*/, ''));
  });
const keyboardLog = (page) => page.evaluate(() => window.__kbLog.join('\n')).catch((e) => String(e));
// 系統叫出鍵盤的每一次（時間＋理由）。
const imeShows = (device) => device.shell('dumpsys input_method').then((b) => imeShowRequests(String(b)));
// App 自己的 logcat（tag PttChromeApp）。
const appLog = (device) => device.shell('logcat -d -v raw -s PttChromeApp:I').then((b) => String(b).split('\n').filter(Boolean));
// 系統這邊叫出／收起鍵盤的紀錄（含理由，例如 SHOW_AUTO_EDITOR_FORWARD_NAV）。
const imeHistory = (device) =>
  device.shell('dumpsys input_method').then((b) => {
    const lines = String(b).split('\n');
    const at = lines.findIndex((l) => /SoftInputShowHideHistory/.test(l));
    if (at < 0) return '(沒有 SoftInputShowHideHistory)';
    const end = lines.findIndex((l, i) => i > at && /History:/.test(l));
    return lines.slice(at, end < 0 ? undefined : end).slice(-24).map((l) => l.trim().slice(0, 200)).join('\n');
  });

// 底部工具列的按鍵（MobileToolbar 的 data-key）。
const byKey = (k) => `[data-key="${k}"]`;
const rectOf = (page, sel) =>
  page.evaluate((s) => {
    const r = document.querySelector(s).getBoundingClientRect();
    return { top: r.top, bottom: r.bottom };
  }, sel);
// 終端機最底列的下緣（CSS px）。
const lastRowBottom = (page) =>
  page.evaluate(() => {
    const rows = document.querySelectorAll('#mainContainer [data-type="bbsline"]');
    return rows[rows.length - 1].getBoundingClientRect().bottom;
  });

// 站在 history sentinel 那一層上（返回被接住之後 guard 用 history.forward() 走回來，非同步）。
const waitOnSentinel = (page, opts) =>
  page.waitForFunction(() => !!(window.history.state && window.history.state.pttchromeBackGuard), null, opts);

// 記下 guard 交給送鍵出口的每一次（sendNavKeyAsUser）與閃過的提示；失敗時的現場一併收 popstate。
// 同一頁可以呼叫多次（每次只清空記錄）：包裝與 listener 只裝一次，否則每呼叫一次就多記一倍。
async function recordBackGuard(page) {
  await page.evaluate(() => {
    window.__diag = { pops: [], navs: [], hints: [] };
    if (window.__diagInstalled) return;
    window.__diagInstalled = true;
    window.addEventListener('popstate', (e) => window.__diag.pops.push(JSON.stringify(e.state)), true);
    const app = window.__app;
    const orig = app.sendNavKeyAsUser.bind(app);
    app.sendNavKeyAsUser = (k) => {
      window.__diag.navs.push(k);
      window.__diag.lastNavAt = performance.now();
      return orig(k);
    };
    const flash = app.view.flashListHint.bind(app.view);
    app.view.flashListHint = (h) => {
      window.__diag.hints.push(h);
      return flash(h);
    };
  });
}
const backGuardDiag = (page) =>
  page
    .evaluate(() => JSON.stringify({ ...window.__diag, state: history.state, length: history.length }))
    .catch((e) => String(e));

const CHROME = 'com.android.chrome';
const resumedActivity = (device) => device.shell('dumpsys activity activities').then((b) => parseResumedActivity(String(b)));

// 等 Chrome 在**自己的 task** 開好分頁，才可以把 App 叫回來。只看套件名不夠：Chrome 的跳板 IntentDispatcher
// 先疊在 App 的 task 裡（那一刻前景已是 Chrome），約 0.2s 後才開真分頁 ⇒ 太早叫回 App 會被它蓋掉（wm 事件實測）。
// appTask：打開連結之前 App 所在的 task（resumedActivity(device).task）。
async function waitChromeOpened(device, appTask) {
  await expect
    .poll(
      async () => {
        const r = await resumedActivity(device);
        return !!r && r.pkg === CHROME && r.task !== appTask;
      },
      { timeout: 20000, message: '外部連結沒有在 Chrome 自己的 task 開起來' }
    )
    .toBe(true);
}

module.exports = {
  resumedActivity,
  waitChromeOpened,
  article,
  byKey,
  rectOf,
  lastRowBottom,
  waitOnSentinel,
  recordBackGuard,
  backGuardDiag,
  openScreen,
  openListCards,
  recordTouches,
  checkLanding,
  centerOf,
  tap,
  keyevent,
  collectSent,
  sentText,
  keyboardCover,
  imeShown,
  leaveAndReturn,
  recordKeyboard,
  keyboardLog,
  keyboardLogcat,
  imeHistory,
  imeShows,
  appLog,
};
