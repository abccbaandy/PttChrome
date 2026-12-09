// 手機底部工具列第 4 格「到底」已在底部時換成「到頂」（src/js/toolbar_end_to_top.js、
// docs/mobile.md「底部導覽」）。只在 offline-mobile project 跑（Pixel 7 模擬）。
//
// unit（toolbar_end_to_top.test.js／mobile_toolbar.test.jsx）守判準與元件分支；這裡守 unit 摸不到的：
// 真好讀／真列表 session 的「到尾」狀態、真觸控捲到底、tap「到頂」捲回頂端且不送 End。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { findCassette, loadCassette, bootOffline, replayCassette, replayListCassette } = require('../helpers/replay');
const { touchDrag } = require('../helpers/real_input');
const { waitRectStable, waitScrollStable } = require('../helpers/layout');

const article = findCassette('article');
const nav = loadCassette('cchat-list-nav');
const endBtn = (page) => page.locator('#mobileToolbar [data-key="__end"]');

const mainPos = (page) =>
  page.evaluate(() => {
    const d = window.__app.view.mainDisplay;
    return { top: d.scrollTop, gap: d.scrollHeight - d.clientHeight - d.scrollTop };
  });

test.describe('手機工具列：到底 ⇄ 到頂', () => {
  test('好讀文章讀到文末、捲到底 ⇒ 到頂；tap 捲回頂端、不送鍵；回到頂端後變回到底', async ({ page }) => {
    test.skip(!article, '缺 article cassette');
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await replayCassette(page, article, { easyReading: true });
    await page.waitForFunction(() => window.__app.view.reflow === true);
    await page.waitForFunction(() => window.__app.easyReading.easyReadingReachedPageEnd === true);
    // 還在頂端：照舊是「到底」。
    await expect(endBtn(page)).toHaveAttribute('data-mode', 'end');
    await expect(endBtn(page)).toHaveText('到底');

    // 真觸控一路往上滑到底。
    const box = await waitRectStable(page, '.main');
    const x = box.left + box.width / 2;
    for (let i = 0; i < 40 && (await mainPos(page)).gap > 2; ++i) {
      await touchDrag(page, { x, y: box.top + box.height - 20 }, { x, y: box.top + 20 });
      await waitScrollStable(page, '.main');
    }
    const at = await mainPos(page);
    expect(at.gap).toBeLessThanOrEqual(2);
    expect(at.top).toBeGreaterThan(100);
    await expect(endBtn(page)).toHaveAttribute('data-mode', 'top');
    await expect(endBtn(page)).toHaveText('到頂');

    await page.evaluate(() => {
      window.__sent = [];
      window.__stubWSSent = (s) => window.__sent.push(s);
    });
    await endBtn(page).tap();
    await expect.poll(() => page.evaluate(() => window.__app.view.mainDisplay.scrollTop)).toBe(0);
    await expect(endBtn(page)).toHaveAttribute('data-mode', 'end');
    expect(await page.evaluate(() => (window.__sent || []).join(''))).toBe('');
  });

  // 回歸：文末往上拉一點 ⇒「到底」（End ⇒ bottom_stick 黏在文末）⇒「到頂」：捲上去途中內容一長高
  // （行內預覽載入）就被黏底拉回文末。點的是工具列，不在捲動容器裡 ⇒ 黏底自己的放手聽不到。
  test('拉離文末 → 到底 → 到頂：捲到頂之後內容長高也不會被拉回文末', async ({ page }) => {
    test.skip(!article, '缺 article cassette');
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { easyReadingEndSwitchNative: false });
    await replayCassette(page, article, { easyReading: true });
    await page.waitForFunction(() => window.__app.view.reflow === true);
    await page.waitForFunction(() => window.__app.easyReading.easyReadingReachedPageEnd === true);

    const box = await waitRectStable(page, '.main');
    const x = box.left + box.width / 2;
    for (let i = 0; i < 40 && (await mainPos(page)).gap > 2; ++i) {
      await touchDrag(page, { x, y: box.top + box.height - 20 }, { x, y: box.top + 20 });
      await waitScrollStable(page, '.main');
    }
    // 往回拉一小段：離開文末 ⇒ 第 4 格變回「到底」。
    await touchDrag(page, { x, y: box.top + 100 }, { x, y: box.top + 300 });
    await waitScrollStable(page, '.main');
    expect((await mainPos(page)).gap).toBeGreaterThan(2);
    await expect(endBtn(page)).toHaveAttribute('data-mode', 'end');

    await endBtn(page).tap();
    await expect.poll(async () => (await mainPos(page)).gap).toBeLessThanOrEqual(2);
    await expect(endBtn(page)).toHaveAttribute('data-mode', 'top');

    await endBtn(page).tap();
    await expect.poll(() => page.evaluate(() => window.__app.view.mainDisplay.scrollTop)).toBe(0);
    // 內容長高（等同文末的行內預覽此刻才載入）：仍停在頂端。
    // ResizeObserver 看 content-box ⇒ 用 minHeight 撐（padding 不算）。
    await page.evaluate(() => {
      const c = document.getElementById('mainContainer');
      c.style.minHeight = c.getBoundingClientRect().height + 2000 + 'px';
    });
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    );
    expect(await page.evaluate(() => window.__app.view.mainDisplay.scrollTop)).toBe(0);
  });

  test('文章列表補到板尾、視口在最後一筆 ⇒ 到頂；tap 捲回已載入的最上面、不送 End', async ({ page }) => {
    test.skip(!nav, '缺 cchat-list-nav cassette');
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await replayListCassette(page, nav);
    await page.waitForFunction(() => window.__app.buf.pageState === 2);
    await ptt.applyPrefs(page, { enableEasyReadingList: true, easyReadingListPrefetchCount: 200 });
    await page.waitForFunction(() => {
      const app = window.__app;
      return (
        app.listSession.state === 'active' &&
        (app.buf.listLines || []).length > 50 &&
        app.commandQueue.idle &&
        app.view.listCards
      );
    });
    // 進板落點就在最新文章（底部），板尾已確認 ⇒ 一進來就是「到頂」。
    await page.waitForFunction(() => window.__app.listSession.tailLoaded());
    await expect(endBtn(page)).toHaveAttribute('data-mode', 'top');
    await expect(endBtn(page)).toHaveText('到頂');

    const sentBefore = await page.evaluate(() => window.__replay.sent.length);
    await endBtn(page).tap();
    await expect
      .poll(() => page.evaluate(() => window.__app.view.componentScreen.getListScrollTop()))
      .toBeLessThan(1);
    // 捲到頂之後照平常往上捲的規則補頁（PgUp 之類）可以有，End 不可以有。
    expect(await page.evaluate((n) => window.__replay.sent.slice(n).join(''), sentBefore)).not.toContain('\x1b[4~');
    await expect(endBtn(page)).toHaveAttribute('data-mode', 'end');
    await expect(endBtn(page)).toHaveText('到底');
  });
});
