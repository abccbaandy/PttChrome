// 暫時的量測，合併前拿掉。
const { test } = require('@playwright/test');
const { installAutoLoginPrefs } = require('../helpers/ptt');
test('量登入要幾秒', async ({ browser }) => {
  test.setTimeout(300000);
  for (let i = 0; i < 4; i++)
    for (const mode of ['old', 'new']) {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      await installAutoLoginPrefs(page, { autoLoginUser: 'e2ebob', autoLoginSkipWelcome: true, enableHomeDashboard: true });
      await page.addInitScript((m) => {
        const T = (window.__T = { log: [] });
        const mark = (k) => T.log.push([k, Math.round(performance.now())]);
        const id = setInterval(() => {
          const a = window.__app;
          if (!a || !a.autoLogin) return;
          if (!T.hook) {
            T.hook = true;
            mark('app');
            const al = a.autoLogin;
            if (m === 'old')
              al._onSettled = function() { if (!this._done && !this._residue && this._app.connectState === 1) this._finishIfLoggedIn(this._readScreen()); };
            const send = al._send;
            al._send = function(s) { mark(s === ' ' ? 'space' : s.length < 3 ? 'yn' : 'text'); return send.call(al, s); };
          }
          if (a.connectState === 1 && !T.c) { T.c = 1; mark('connected'); }
          const s = a.homeDashboard.state;
          if (s.visible && !T.h) { T.h = 1; mark('home'); }
          if (s.visible && !s.fetching && s.fetchedAt && !T.f) { T.f = 1; mark('favs'); clearInterval(id); }
        }, 10);
      }, mode);
      await page.goto('/');
      await page.waitForFunction(() => window.__T && window.__T.f, null, { timeout: 60000 });
      console.log('LOGINTIME ' + mode + ' ' + JSON.stringify(await page.evaluate(() => window.__T.log)));
      await ctx.close();
    }
});
