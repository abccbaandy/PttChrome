// 臨時：打字很快時每個鍵看到的畫面與收到的每一包。不合併。
const { test } = require('@playwright/test');
const { installAutoLoginPrefs, autoLoginBoot, applyPrefs, attachConsole, pressAndSettle, waitScreenIdle } = require('../helpers/ptt');

const probe = () => {
  window.__ev = [];
  const t = () => Math.round(performance.now() * 10) / 10;
  const dec = (d) => {
    const u = typeof d === 'string' ? Uint8Array.from(d, (c) => c.charCodeAt(0)) : new Uint8Array(d.buffer || d);
    let s = '';
    try { s = new TextDecoder('big5').decode(u); } catch (e) { s = String.fromCharCode(...u); }
    return [u.length, s];
  };
  const WS = window.WebSocket;
  window.WebSocket = class extends WS {
    constructor(...a) {
      super(...a);
      super.addEventListener('message', (e) => { const [n, s] = dec(e.data); window.__ev.push({ t: t(), k: 'recv', n, s }); });
    }
    addEventListener(type, fn, o) {
      if (type !== 'message') return super.addEventListener(type, fn, o);
      return super.addEventListener(type, (e) => { const lat = window.__lat || 0; if (!lat) fn(e); else setTimeout(() => { window.__ev.push({ t: t(), k: 'feed', n: e.data.byteLength || e.data.length, s: '' }); fn(e); }, lat); }, o);
    }
    send(d) { const [n, s] = dec(d); window.__ev.push({ t: t(), k: 'send', n, s }); return super.send(d); }
  };
  window.__facts = () => {
    const b = window.__app.buf; const c = (b.lines[b.cur_y] || [])[b.cur_x];
    return {
      cur: [b.cur_y, b.cur_x], cell: c && [c.getFg(), c.getBg()], field: b.isCursorOnInputField(), row: b.getRowText(b.cur_y, 0, b.cols).trimEnd(),
      r0: b.getRowText(0, 0, b.cols).trimEnd().slice(0, 30), last: b.getRowText(b.rows - 1, 0, b.cols).trimEnd().slice(0, 30),
      owner: b.listRenderOwner, ps: b.pageState, sync: b.inSyncUpdate, chg: b.changed, pos: b.posChanged,
      unsettled: b.hasUnsettledOutput(), modal: !!document.querySelector('input[name="searchKeyword"]'), act: document.activeElement && (document.activeElement.id || document.activeElement.name),
      cq: window.__app.commandQueue && window.__app.commandQueue.hasPending && window.__app.commandQueue.hasPending(),
      st: [window.__app.listSession && window.__app.listSession.state, window.__app.boardListSession && window.__app.boardListSession.state, window.__app.boardListSession && window.__app.boardListSession._renderMode],
    };
  };
  window.addEventListener('keydown', (e) => { if (window.__app) window.__ev.push({ t: t(), k: 'key', key: e.key, ...window.__facts() }); }, true);
};

async function run(page, tag) {
  attachConsole(page);
  page.setDefaultTimeout(10000);
  await page.evaluate(() => window.__app.homeDashboard?.dismiss?.());
  await pressAndSettle(page, 'f');
  await pressAndSettle(page, 'ArrowRight');
  const one = async (name, fn, text) => {
    await waitScreenIdle(page);
    await page.evaluate(() => { window.__ev.length = 0; });
    await fn(text);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 1200)));
    const ev = await page.evaluate(() => [...window.__ev.splice(0), { k: 'end', ...window.__facts(), v: document.querySelector('input[name="searchKeyword"]')?.value }]);
    const hit = ev.some((e) => e.modal);
    console.log(`RUN ${tag} ${name} modal=${hit} final=${JSON.stringify(ev.at(-1))}`);
    for (const e of ev) console.log(`EV ${tag} ${name} ${JSON.stringify(e).slice(0, 1500)}`);
    if (ev.at(-1).modal) {
      await page.screenshot({ path: `test-results/test-site-shots/${tag}-${name}.jpg`, type: 'jpeg', quality: 50, scale: 'css' });
      await page.keyboard.press('Escape'); await page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
    }
    await page.evaluate(() => { const c = window.__app.view; if (window.__app.buf.isCursorOnInputField()) c._send('\x03'); });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 600)));
  };
  const settledA = (delay) => async (text) => { await pressAndSettle(page, 'a'); await page.keyboard.type(text, { delay }); };
  const fast = (delay) => async (text) => { await page.keyboard.type('a' + text, { delay }); };
  // 1/1 的順序：連著加，不等別的。
  const seq = async (n, boards) => {
    await page.evaluate(() => { window.__ev.length = 0; });
    for (const b of boards) { await pressAndSettle(page, 'a'); await page.keyboard.type(b); await pressAndSettle(page, 'Enter', { timeout: 3000 }); }
    const ev = await page.evaluate(() => [...window.__ev.splice(0), { k: 'end', ...window.__facts(), v: document.querySelector('input[name="searchKeyword"]')?.value }]);
    console.log(`RUN ${tag} seq-${n} modal=${ev.some((e) => e.modal)} final=${JSON.stringify(ev.at(-1))}`);
    for (const e of ev) console.log(`EV ${tag} seq-${n} ${JSON.stringify(e).slice(0, 1500)}`);
    await page.screenshot({ path: `test-results/test-site-shots/${tag}-seq-${n}.jpg`, type: 'jpeg', quality: 50, scale: 'css' });
    await page.keyboard.press('Escape'); await page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
    await page.evaluate(() => { const c = window.__app.view; if (window.__app.buf.isCursorOnInputField()) c._send('\x03'); });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 1500)));
  };
  await seq(1, ['Test', 'Gossiping', 'MissZA', 'Rated']);
  for (const lat of [0, 20, 60]) {
    await page.evaluate((l) => { window.__lat = l; }, lat);
    for (const r of [1, 2]) {
      await one(`L${lat}-settled-0-${r}`, settledA(0), 'Gossiping');
      await one(`L${lat}-settled-20-${r}`, settledA(20), 'Gossiping');
      await one(`L${lat}-fast-0-${r}`, fast(0), 'Gossiping');
      await one(`L${lat}-fast-25-${r}`, fast(25), 'Gossiping');
      await page.keyboard.press('ArrowDown'); await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
      await one(`L${lat}-moved-0-${r}`, fast(0), 'Gossiping');
      await one(`L${lat}-moved-settled-${r}`, settledA(0), 'Gossiping');
    }
  }
}

test.describe('電腦', () => {
  test('電腦', async ({ page }) => {
    test.setTimeout(300000);
    await page.addInitScript(probe);
    await autoLoginBoot(page, { prefs: { autoLoginSkipWelcome: true } });
    await run(page, 'desk');
  });
});
test.describe('手機', () => {
  test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2, viewport: { width: 360, height: 740 }, locale: 'zh-TW' });
  test('手機', async ({ page }) => {
    test.setTimeout(300000);
    await page.addInitScript(probe);
    await autoLoginBoot(page, { prefs: { autoLoginSkipWelcome: true, mobileLayout: 'on' }, readScreen: (p) => p.evaluate(() => { const b = window.__app?.buf; if (!b) return ''; return Array.from({ length: b.rows }, (_, r) => b.getRowText(r, 0, b.cols)).join('\n'); }) });
    await run(page, 'mob');
  });
});
