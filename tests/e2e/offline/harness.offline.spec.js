// 离线重放「机制本身」的 smoke test —— 不需要任何 cassette。
// 验证三件事，证明离线管线可用：
//   1) installReplay() 的 stub WebSocket 让 app 在「零网络」下成功 connect/onConnect；
//   2) 没有真实 PTT 数据时画面不崩；
//   3) 把任意 bytes 喂进 App.onData 会经 parser→termBuf→<Screen> 渲染到 #mainContainer。
// 这条永远不需要连真实 PTT，也不依赖任何录制素材。
const { test, expect } = require('@playwright/test');
const { bootOffline, installReplay, waitConnected, feedRaw, waitScreenSettled } = require('../helpers/replay');
const { startCapture, peekCapture } = require('../helpers/capture');
const ptt = require('../helpers/ptt');
const { drawMainMenu } = require('../helpers/main_menu');
const { readScreen } = ptt;

test.describe('离线重放 harness', () => {
  test('stub WebSocket 离线 boot + onData 喂入能渲染到 #mainContainer', async ({ page }) => {
    await installReplay(page); // 必须在 goto 之前覆写 window.WebSocket
    await page.goto('/');

    // 零网络下仍能「连上」（onConnect → connectState=1）。
    await waitConnected(page);

    // 喂一段最小 ANSI：清屏 + home + 一行可辨识文字。
    await feedRaw(page, '\x1b[2J\x1b[H  HELLO OFFLINE REPLAY  ');
    await waitScreenSettled(page);

    const screen = await readScreen(page);
    expect(screen).toContain('HELLO OFFLINE REPLAY');
  });

  // REGRESSION（#699）：stub 以前不回連線檢查，按過鍵的 spec 只要跑超過一分鐘，app 就判定斷線、
  // 斷線提示蓋住畫面上緣 ⇒ 後面的滑鼠操作一路等到逾時，只有慢機器會紅。
  test('按鍵後過了兩分鐘，stub 有回連線檢查 ⇒ 不會被判成斷線', async ({ page }) => {
    await page.clock.install();
    await installReplay(page);
    await page.goto('/');
    await waitConnected(page);
    await feedRaw(page, '\x1b[2J\x1b[H  HELLO OFFLINE REPLAY  ');
    await waitScreenSettled(page);

    await page.keyboard.press('ArrowDown');
    await page.clock.runFor(120000);

    // 前提：真的檢查過（沒檢查就談不上被判斷線）。
    expect(await page.evaluate(() => window.__stubWSProbes || 0)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.__app.isConnected())).toBe(true);
    await expect(page.locator('.PageTopAlert')).toHaveCount(0);
  });

  // 手機網路一有變動就檢查，35 秒後再查一次：慢機器上會落在 spec「沒有送任何按鍵」的那一段。
  test('連線檢查後面緊跟的 F12 不算按鍵', async ({ page }) => {
    await bootOffline(page, ptt);
    await drawMainMenu(page);
    await startCapture(page);
    const wire = await page.evaluate(() => {
      const { conn } = window.__app;
      const out = [];
      const send = conn.send;
      conn.send = function(s) {
        out.push(s);
        return send.apply(this, arguments);
      };
      window.__app.onNetworkChange();
      delete conn.send;
      return out;
    });
    expect(wire).toContain('\x1b[24~'); // 前提：真的送了
    expect(await peekCapture(page)).toBe('');
  });

  // REGRESSION：stub 覆写的是**全域** window.WebSocket，一度连 Vite dev server 的
  // HMR socket 也接管 ⇒ HMR client 送出的 `vite:forward-console` JSON 被记进
  // __stubWSSent，混进「app 送给 PTT 的 bytes」。症状是偶发红：
  //   long_push.offline「送出期间键盘不会漏到 PTT」期望 sentText === 'X'，
  //   实际拿到 'X{"type":"custom","event":"vite:forward-console",...}'。
  // 触发条件＝页面里冒出 console error / unhandled rejection，所以这里主动制造一个。
  test('送出纪录只收 BBS 那条连线的 bytes，不混进 Vite HMR 流量', async ({ page }) => {
    // 打包版（E2E_SERVER=bundle，CI 的 offline shard）沒有 HMR socket：這條要防的混流不存在，前提柵欄
    // 永遠等不到。它守的是 dev server 下跑 offline（本機預設）時 harness 不被 HMR 汙染。
    test.skip(process.env.E2E_SERVER === 'bundle', '打包版沒有 Vite HMR socket（只在 dev server 下有意義）');
    // 柵欄：Node 端直接看 HMR socket 真的把 forward-console 送出去了，才断言「没混进来」。
    // 只 sleep 的话，慢机器上转发还没发生也会绿。
    let forwarded = false;
    page.on('websocket', (ws) => {
      if (ws.url().includes('/bbs')) return;
      ws.on('framesent', (f) => {
        if (String(f.payload).includes('vite:forward-console')) forwarded = true;
      });
    });
    await installReplay(page);
    await page.goto('/');
    await waitConnected(page);

    // stub 只该接管 /bbs；__stubWS 不可被后建立的 HMR socket 盖掉。
    expect(await page.evaluate(() => window.__stubWS.url)).toContain('/bbs');

    await startCapture(page);
    await page.evaluate(() => {
      // Vite 的 client 会把 unhandled rejection 转发回 dev server（走 HMR socket）。
      Promise.reject(new Error('offline harness: forced console forward'));
      console.error('offline harness: forced console forward');
    });
    await expect
      .poll(() => forwarded, '前提：Vite client 真的经 HMR socket 转发了 console')
      .toBe(true);

    expect(await peekCapture(page)).toBe('');
  });
});
