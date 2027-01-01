// 暫時的量測，合併前拿掉。
const { test, expect } = require('@playwright/test');
const { installAutoLoginPrefs, readScreen } = require('../helpers/ptt');
async function run(browser, label, extra, lag) {
  const ctx = await browser.newContext({ locale: 'zh-TW' });
  const page = await ctx.newPage();
  await installAutoLoginPrefs(page, { autoLoginUser: 'e2ebob', autoLoginSkipWelcome: true, enableHomeDashboard: true, ...extra });
  await page.addInitScript((lagMs) => {
    if (lagMs) {
      // 慢而且會斷續的網路：每一包切成三段，段與段之間隔 lagMs。
      const WS = window.WebSocket;
      window.WebSocket = class extends WS {
        addEventListener(type, fn, o) {
          if (type !== 'message') return super.addEventListener(type, fn, o);
          let q = Promise.resolve();
          super.addEventListener(type, (e) => {
            q = q.then(async () => {
              const b = e.data instanceof ArrayBuffer ? e.data : await e.data.arrayBuffer();
              const n = Math.max(1, Math.ceil(b.byteLength / 3));
              for (let i = 0; i < b.byteLength; i += n) {
                await new Promise((r) => setTimeout(r, lagMs));
                fn.call(this, new MessageEvent('message', { data: b.slice(i, i + n) }));
              }
            });
          }, o);
        }
      };
    }
    const T = (window.__T = { log: [] });
    const mark = (k) => T.log.push([k, Math.round(performance.now())]);
    const id = setInterval(() => {
      const a = window.__app;
      if (!a || !a.autoLogin) return;
      if (!T.hook) {
        T.hook = true;
        const al = a.autoLogin;
        const send = al._send;
        al._send = function(s) { mark(JSON.stringify(s.length > 3 ? 'text' : s)); return send.call(al, s); };
      }
      if (a.connectState === 1 && !T.c) { T.c = 1; mark('connected'); }
      if (a.homeDashboard.state.visible && !T.h) { T.h = 1; mark('home'); clearInterval(id); }
    }, 10);
  }, lag || 0);
  await page.goto('/');
  await page.waitForFunction(() => window.__T && window.__T.h, null, { timeout: 90000 }).catch(async () => console.log('STUCK ' + (await readScreen(page))));
  const log = await page.evaluate(() => window.__T.log);
  const t0 = (log.find((x) => x[0] === 'connected') || [0, 0])[1];
  console.log('LOGINTIME ' + label + ' ' + JSON.stringify(log.map(([k, t]) => [k, t - t0])));
  return { ctx, log };
}
test('量登入：少見的情況', async ({ browser }) => {
  test.setTimeout(400000);
  for (let i = 0; i < 2; i++) await (await run(browser, '一般', {})).ctx.close();
  for (const lag of [90, 200]) await (await run(browser, '斷續' + lag, {}, lag)).ctx.close();
  const first = await run(browser, '先連著的', {});
  for (const ans of ['N', 'Y']) for (const lag of [0, 90]) await (await run(browser, '重複登入' + ans + lag, { autoLoginDupConn: ans }, lag)).ctx.close();
  await first.ctx.close();
  expect(1).toBe(1);
});
