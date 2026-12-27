// 存到本機（P64，docs/saved-articles.md）的手機入口：好讀文章「更多」→「存到本機」（真觸控）。
// 只在 offline-mobile project 跑（Pixel 7 模擬，hasTouch）。唯讀頁本身守在 saved_reader.offline.spec.js。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { loadCassette, bootOffline, replayCassette, installReplay, installOfflineNetwork } = require('../helpers/replay');
const { startCapture, takeCapture } = require('../helpers/capture');
const { waitPreviewsSettled, waitDialogSettled } = require('../helpers/layout');

const article = loadCassette('stock-huang');
const ITEM = '[data-key="__saveLocal"]';

test.describe('手機：存到本機', () => {
  test('好讀文章「更多」→「存到本機」⇒ 存進本機清單、提示、一個 byte 都不送', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await waitPreviewsSettled(page);
    await startCapture(page);
    await page.locator('[data-key="__more"]').tap();
    await waitDialogSettled(page, ITEM);
    await page.locator(ITEM).tap();
    await expect
      .poll(() => page.evaluate(() => window.__app.savedArticles.list().then((l) => l.map((m) => m.key))))
      .toEqual(['stock/1g8znzQ3']);
    await expect(page.locator('body')).toContainText(
      await page.evaluate(() => window.__i18n('saved_done'))
    );
    expect(await takeCapture(page)).toBe('');

    // 之後沒網路時開站（同一個瀏覽器、從頭連不上）：斷線提示 → 清單 → 讀那一篇，一層一層退回來。
    // 看過的也記下來了：清單只列一次，用唯讀頁打開跟存的那份同樣的字、同樣幾張推文卡片。
    await expect.poll(() => page.evaluate(() => window.__app.readArticles.count()), { timeout: 15000 }).toBe(1);
    const off = await page.context().newPage();
    await installReplay(off, { neverOpen: true });
    await installOfflineNetwork(off);
    await off.goto('/');
    await off.locator('.PageTopAlert').getByRole('button', { name: '看離線文章' }).tap();
    const row = off.locator('[data-offline-article="stock/1g8znzQ3"]');
    await expect(row).toContainText('Stock');
    await expect(off.locator('input[name="offline_search"]')).not.toBeFocused();
    await row.tap();
    const first = off.frameLocator('[data-saved-reader] iframe').locator('#mainContainer [data-type="bbsline"]').first();
    await expect(first).toContainText('作者');
    const shown = async (q) => {
      const p = await page.context().newPage();
      await p.goto(`/?${q}=` + encodeURIComponent('stock/1g8znzQ3'));
      await p.locator('#mainContainer .commentCard').first().waitFor({ state: 'attached' });
      const got = await p.evaluate(() => {
        const { buf, view } = window.__app;
        return {
          texts: view._staticRows.map((_, r, all) => buf.getRowText(r, 0, buf.cols, all).trimEnd()),
          cards: document.querySelectorAll('#mainContainer .commentCard').length,
          links: document.querySelectorAll('#mainContainer a[href]').length,
          conn: view.conn === undefined,
        };
      });
      await p.close();
      return got;
    };
    const [saved, read] = [await shown('saved'), await shown('read')];
    expect(saved.cards).toBeGreaterThan(0);
    expect(read).toEqual(saved);
    await off.waitForFunction(() => !!(window.history.state && window.history.state.pttchromeBackGuard));
    await off.goBack();
    await expect(off.locator('[data-saved-reader]')).toHaveCount(0);
    await expect(row).toBeVisible();
    await off.waitForFunction(() => !!(window.history.state && window.history.state.pttchromeBackGuard));
    await off.goBack();
    await expect(row).toHaveCount(0);

    // 「接著看」最後那一篇：捲到一半關掉，再開停在同一列。
    const cont = off.locator('.PageTopAlertContinue');
    await expect(cont).toContainText('黃仁勳');
    // 標題比框長：收成一行，不把提示框撐破。
    const box = await off.locator('.PageTopAlert').evaluate((el) => [el.scrollWidth - el.clientWidth, el.querySelector('.PageTopAlertContinueText').scrollWidth > 0]);
    expect(box).toEqual([0, true]);
    // 這個專案的視窗高 390（≈ 手機橫放）：整塊放不下時自己捲，不伸到底部工具列底下。
    const edge = await off.evaluate(() => {
      const rect = (q) => document.querySelector(q).getBoundingClientRect();
      return rect('.mobileToolbar').top - rect('.PageTopAlert').bottom;
    });
    expect(edge).toBeGreaterThanOrEqual(0);
    const topRow = (f) => f.evaluate(() => Math.floor(window.__app.view.currentLineIndex()));
    const reader = () => off.frames().find((f) => /[?&]read=/.test(f.url()));
    await cont.tap();
    await expect(first).toContainText('作者');
    expect(await topRow(reader())).toBe(0);
    await reader().evaluate(() => {
      const d = window.__app.view.mainDisplay;
      d.scrollTop = Math.round((d.scrollHeight - d.clientHeight) / 2);
    });
    const half = await topRow(reader());
    expect(half).toBeGreaterThan(5);
    await expect
      .poll(() => off.evaluate(() => Math.floor(window.__app.recentArticles.savedLine('stock/1g8znzQ3'))))
      .toBe(half);
    await off.locator('[data-key="__savedReaderClose"]').tap();
    await cont.tap();
    await expect(off.frameLocator('[data-saved-reader] iframe').locator('#recentResume')).toBeVisible();
    expect(await topRow(reader())).toBe(half);
    await off.locator('[data-key="__savedReaderClose"]').tap();
    await expect(off.locator('[data-saved-reader]')).toHaveCount(0);
    await expect(off.locator('.PageTopAlert')).toBeVisible();
    await expect.poll(() => off.evaluate(() => window.__app.modalShown)).toBe(false);
  });

  test('pref 關掉 ⇒「更多」裡沒有這一項', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true, enableSavedArticles: false });
    await replayCassette(page, article, { easyReading: true });
    await waitPreviewsSettled(page);
    await page.locator('[data-key="__more"]').tap();
    await waitDialogSettled(page, '[data-key="__select"]');
    await expect(page.locator(ITEM)).toHaveCount(0);
  });
});
