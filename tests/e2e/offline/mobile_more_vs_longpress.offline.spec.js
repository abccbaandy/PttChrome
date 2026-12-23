// 手機「長按 vs 更多」的分工（docs/mobile.md「長按 vs 更多」）：長按選單只放跟長按位置有關的
// 項目，跟位置無關的（本篇稍後閱讀、複製本篇連結、長推文、貼上、指令面板、設定…）在工具列「更多」。
// 只在 offline-mobile project 跑（Pixel 7 模擬，hasTouch）。入口用真觸控（tap）與真右鍵
// （page.mouse；觸控長按桌機 Chromium 做不出來，見 tests/e2e/README.md「真輸入」）。
// 守 unit 摸不到的：真的好讀文章裡 ContextMenu 算出來的出現條件（本篇 AID、長推文判準）、
// 「更多」在真手機高度一屏放得下、分享子頁真的切得過去又切得回來。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { loadCassette, bootOffline, replayCassette } = require('../helpers/replay');
const { startCapture, peekCapture, takeCapture } = require('../helpers/capture');
const { waitPreviewsSettled, waitDialogSettled, waitRectStable } = require('../helpers/layout');
const { rightClickElement } = require('../helpers/real_input');

const article = loadCassette('stock-huang');
const byKey = (page, k) => page.locator(`[data-key="${k}"]`);
const label = (page, key) => page.evaluate((k) => window.__i18n(k), key);
const CONTEXT_SHEET = '[data-sheet="context"]';

async function openArticle(page) {
  await bootOffline(page, ptt);
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await replayCassette(page, article, { easyReading: true });
  await waitPreviewsSettled(page);
}

async function openMore(page) {
  await byKey(page, '__more').tap();
  await waitDialogSettled(page, '[data-key="__select"]');
}

const panel = (page, k) => page.locator(`[data-panel="${k}"]`);
const modalShown = (page) => page.evaluate(() => window.__app.modalShown);

// 真返回（popstate）。先等 sentinel 就位：上一次返回之後要 forward() 回來才接得住下一次。
async function systemBack(page) {
  await page.waitForFunction(() => !!(window.history.state && window.history.state.pttchromeBackGuard));
  await page.goBack();
}

async function openSubPage(page, item, name) {
  await openMore(page);
  await byKey(page, item).tap();
  await waitDialogSettled(page, `[data-panel="${name}"]`);
  await expect(panel(page, 'more')).toHaveCount(0);
}

test.describe('手機：長按 vs 更多', () => {
  // 子頁的系統返回只退一層（同左上角「‹」）；遮罩、往下拉照舊一次全部收掉。
  for (const [title, item, name] of [
    ['分享', '__share', 'share'],
    ['資訊', '__articleInfo', 'articleInfo'],
  ]) {
    test(`「${title}」：返回先回「更多」，再返回回到文章，都不送鍵；之後的返回才送 ←`, async ({ page }) => {
      test.setTimeout(90000);
      await openArticle(page);
      await startCapture(page);
      await openSubPage(page, item, name);

      await systemBack(page);
      await waitDialogSettled(page, '[data-panel="more"]');
      await expect(panel(page, name)).toHaveCount(0);
      expect(await modalShown(page)).toBe(true);
      // 焦點在「更多」裡，沒有被搶回終端機。
      await expect
        .poll(() => page.evaluate(() => !!document.activeElement.closest('[data-sheet="more"], [role="dialog"]')))
        .toBe(true);
      await page.screenshot({ path: test.info().outputPath(`back-to-more-${name}.png`) });

      await systemBack(page);
      await expect(panel(page, 'more')).toHaveCount(0);
      expect(await modalShown(page)).toBe(false);
      expect(await peekCapture(page)).toBe('');

      await systemBack(page);
      await expect.poll(() => peekCapture(page)).toContain('\x1b[D');
    });
  }

  test('「分享」：不等動畫連按兩次返回，剛好回到文章，不送鍵', async ({ page }) => {
    test.setTimeout(90000);
    await openArticle(page);
    await startCapture(page);
    await openSubPage(page, '__share', 'share');
    await systemBack(page);
    await systemBack(page);
    await expect(panel(page, 'share')).toHaveCount(0);
    await expect(panel(page, 'more')).toHaveCount(0);
    expect(await modalShown(page)).toBe(false);
    expect(await peekCapture(page)).toBe('');
  });

  test('「分享」：點面板外面、把面板往下拉，都一次全部收掉，不回「更多」', async ({ page }) => {
    test.setTimeout(90000);
    await openArticle(page);
    await startCapture(page);
    const closed = async () => {
      await expect(panel(page, 'share')).toHaveCount(0);
      await expect(panel(page, 'more')).toHaveCount(0);
      expect(await modalShown(page)).toBe(false);
    };

    await openSubPage(page, '__share', 'share');
    const box = await waitRectStable(page, '[data-sheet="share"]');
    await page.touchscreen.tap(box.left + box.width / 2, box.top / 2);
    await closed();

    await openSubPage(page, '__share', 'share');
    const b = await waitRectStable(page, '[data-sheet="share"] [data-sheet-handle]');
    const x = b.left + b.width / 2;
    const y = b.top + b.height / 2;
    const cdp = await page.context().newCDPSession(page);
    const pt = (yy) => [{ x, y: yy }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(y) });
    for (let d = 20; d <= 160; d += 20)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(y + d) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await closed();
    expect(await takeCapture(page)).toBe('');
  });

  test('文章「更多」：稍後閱讀／長推文／貼上／指令面板在圖示格；複製本篇連結收進「分享」子頁', async ({ page }) => {
    test.setTimeout(90000);
    await openArticle(page);
    await openMore(page);
    const grid = page.locator('[data-more-grid]');
    for (const k of ['__readLater', '__longPush', '__paste', '__commandPalette', '__share'])
      await expect(grid.locator(`[data-key="${k}"]`)).toBeVisible();
    await expect(page.locator('[data-panel="more"] [data-copy-link-row]')).toHaveCount(0);

    await byKey(page, '__share').tap();
    await waitDialogSettled(page, '[data-panel="share"]');
    await expect(byKey(page, '__shareSystem')).toBeVisible();
    await expect(page.locator('[data-panel="share"] [data-copy-link]')).toHaveCount(3);
    // 預覽從畫面上的文章網址列算（零送鍵）：AID 那一列看得到本篇代碼。
    await expect(page.locator('[data-panel="share"] [data-copy-link="aid"]')).toContainText('(Stock)');

    await page.locator('[data-share-back]').tap();
    await waitDialogSettled(page, '[data-key="__select"]');
    await expect(page.locator('[data-panel="share"]')).toHaveCount(0);
  });

  test('「更多」→「稍後閱讀」收本篇，一個 byte 都不送；再開「更多」同一格變「移出稍後」', async ({ page }) => {
    test.setTimeout(90000);
    await openArticle(page);
    await startCapture(page);
    await openMore(page);
    await expect(byKey(page, '__readLater')).toHaveText(await label(page, 'mobileMoreShort_readLater'));
    await byKey(page, '__readLater').tap();
    await expect(page.locator('[data-panel="more"]')).toHaveCount(0);
    await openMore(page);
    await expect(byKey(page, '__readLater')).toHaveText(await label(page, 'mobileMoreShort_removeReadLater'));
    expect(await takeCapture(page)).toBe('');
  });

  test('長按：推文列給位置相關的項目、不給跟位置無關的；一段普通內文沒有任何項目 ⇒ 不開選單', async ({ page }) => {
    test.setTimeout(90000);
    await openArticle(page);
    await page.evaluate(() => {
      document.querySelector('#mainContainer [data-pusher]').setAttribute('data-e2e-comment', '1');
    });
    await rightClickElement(page, '[data-e2e-comment]');
    const menu = page.locator(CONTEXT_SHEET);
    await expect(menu.locator('[data-cmenu="filterCommentUser"]')).toBeVisible();
    for (const k of ['readLater', 'longPush', 'settings', 'paste', 'commandPalette', 'saveLocal', 'copyArticleLinkRow'])
      await expect(menu.locator(`[data-cmenu="${k}"]`)).toHaveCount(0);
    await page.goBack();
    await expect(menu).toHaveCount(0);

    // 選取文字頁關掉，長按內文就沒有任何位置相關的項目。
    await ptt.applyPrefs(page, { mobileSelectTextPage: false });
    await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#mainContainer [data-type="bbsline"]')].filter(
        (r) =>
          !r.matches('[data-pusher]') &&
          !r.querySelector('[data-pusher], a, img') &&
          r.textContent.trim().length > 6
      );
      rows[8].setAttribute('data-e2e-plain', '1');
    });
    await rightClickElement(page, '[data-e2e-plain]');
    await expect.poll(() => page.evaluate(() => window.__app.contextMenuShown)).toBe(false);
    await expect(menu).toHaveCount(0);
    expect(await page.evaluate(() => window.__app.modalShown)).toBe(false);
  });

  // 長按推文最上面那排圖示鈕，5 顆並排時一格只有 50px 上下；「取消關注」是最長的短字之一。
  test('窄手機（360px）：關注的人的推文，圖示列有「取消關注」而且字沒被截掉，5 顆排成一排不超出選單', async ({ page }) => {
    test.setTimeout(90000);
    // 只縮寬度：列數跟著視窗高變，要維持素材錄製時的 24 列。
    await page.setViewportSize({ width: 360, height: page.viewportSize().height });
    await openArticle(page);
    // 不在列上做記號（data-e2e-*）：改名單會把列整個換掉，記號跟著不見。
    const pusher = await page.evaluate(() => {
      const op = window.__app.view.articleAuthorId();
      const seen = new Set();
      // 他的第一則推文沒有連結與圖片（按在連結上開的是另一組項目）。
      const el = Array.from(document.querySelectorAll('#mainContainer [data-pusher]')).find((r) => {
        const id = r.getAttribute('data-pusher');
        const first = !seen.has(id);
        seen.add(id);
        return first && id !== op && !r.querySelector('a, img');
      });
      return el.getAttribute('data-pusher');
    });
    await ptt.applyPrefs(page, { followList: pusher });
    const card = `#mainContainer [data-pusher="${pusher}"]`;
    await expect(page.locator(`${card} .commentByFollow`).first()).toBeVisible();
    await rightClickElement(page, `${card} .commentCardText [data-type="bbsline"]`);
    const item = page.locator(`${CONTEXT_SHEET} .mobileSheetQuickRow [data-cmenu="removeAuthorFollow"]`);
    await expect(item).toHaveText(await label(page, 'cmenuShort_removeAuthorFollow'));
    await waitDialogSettled(page, CONTEXT_SHEET);
    const m = await page.evaluate((s) => {
      const sheet = document.querySelector(s).getBoundingClientRect();
      const items = Array.from(document.querySelectorAll(s + ' .mobileSheetQuickItem')).map((b) => {
        const r = b.getBoundingClientRect();
        const text = b.querySelector('.mobileSheetQuickLabel');
        return {
          key: b.dataset.cmenu,
          left: r.left,
          right: r.right,
          top: r.top,
          // 截成省略號時字的實際寬（scrollWidth）會大於看得到的寬。
          cut: text.scrollWidth - text.clientWidth,
          textHeight: text.getBoundingClientRect().height,
        };
      });
      return { left: sheet.left, right: sheet.right, items };
    }, CONTEXT_SHEET);
    expect(m.items.length).toBe(5);
    expect(m.left).toBeGreaterThanOrEqual(0);
    expect(m.right).toBeLessThanOrEqual(360);
    m.items.forEach((it, i) => {
      expect(it.top, it.key).toBeCloseTo(m.items[0].top, 0);
      expect(it.left, it.key).toBeGreaterThanOrEqual(i ? m.items[i - 1].right : m.left);
      expect(it.right, it.key).toBeLessThanOrEqual(m.right);
    });
    const un = m.items.find((it) => it.key === 'removeAuthorFollow');
    expect(un.cut).toBeLessThanOrEqual(0);
    // 一行字高：沒有折行。
    expect(un.textHeight).toBeLessThan(24);
  });

  test('真手機高度（412×839）：文章「更多」一屏放得下，不用捲', async ({ page }) => {
    test.setTimeout(90000);
    await openArticle(page);
    await page.setViewportSize({ width: 412, height: 839 });
    await openMore(page);
    const m = await page.evaluate(() => {
      const sc = document.querySelector('[data-sheet="more"] .mobileSheetScroll');
      return { scrollH: sc.scrollHeight, clientH: sc.clientHeight };
    });
    expect(m.scrollH).toBeLessThanOrEqual(m.clientH + 1);
  });
});
