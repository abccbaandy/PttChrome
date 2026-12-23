// 電腦版工具列（src/js/desktop_toolbar.js、docs/desktop-toolbar.md）：真瀏覽器＋完整 boot 鏈＋真滑鼠。
// 只有這裡驗得出來：直欄真的落在終端機右邊的空白（終端機的字級與寬度一像素都不變）、三種寬度各自的
// 呈現、點下去真的送出 PTT 的鍵而且沒有同時變成點終端機、焦點留在 #t。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { loadCassette, bootOffline, replayCassette, replayListCassette } = require('../helpers/replay');
const { startCapture, takeCapture } = require('../helpers/capture');
const { waitPreviewsSettled, waitRectStable } = require('../helpers/layout');
const { mouseWheel, hoverFloatTools } = require('../helpers/real_input');
const { drawMainMenu } = require('../helpers/main_menu');
const fx = require('../../unit/fixtures/ptt_src_screens/post_info.json');

const WIDE = { width: 1920, height: 960 };
const NARROW = { width: 1280, height: 800 };
// 終端機剛好塞滿寬度 ⇒ 右邊沒有空白。
const DOT = { width: 1000, height: 800 };
const article = loadCassette('stock-huang');

const b64 = (s) => Buffer.from(s, 'latin1').toString('base64');
const frame = (name) => fx.frames.find((f) => f.name === name).bytes;
// upstream pttbbs 產的文章列表 → Q 資訊框 → 空白關框（同 list_read_later.offline.spec.js）。
const list = {
  meta: { mode: 'scenario', scenario: 'post-info', prefs: {} },
  cols: fx.cols,
  rows: fx.rows,
  steps: [{ on: 'start', recv: b64(frame('list')) }],
};

const dot = (page) => page.locator('#floatTools');
// 「⋯」展開的面板由上往下看到的順序（'-'＝細線）。
const dotOrder = (page) =>
  page.locator('.floatTools__panel > *').evaluateAll((els) =>
    els
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
      .map((e) => e.getAttribute('data-toolbar-item') || e.id || '-')
  );
const bar = (page) => page.locator('#desktopToolbar');
const item = (page, key) => page.locator(`[data-toolbar-item="${key}"]`);
const keys = (page) =>
  page.locator('[data-toolbar-item]').evaluateAll((els) => els.map((e) => e.getAttribute('data-toolbar-item')));

async function bootList(page, viewport, opts = {}) {
  await page.setViewportSize(viewport);
  await bootOffline(page, ptt, { desktopToolbar: opts.on !== false });
  await replayListCassette(page, list);
  await page.waitForFunction(() => window.__app.buf.pageState === 2);
  // 滑鼠瀏覽全開：點工具列要是漏到終端機，就會多送鍵。
  await ptt.applyPrefs(page, { enableEasyReadingList: false, enableRecentArticles: true, useMouseBrowsing: true, mouseLeftClick: true });
  await page.evaluate(() => window.__app.setInputAreaFocus());
}

async function bootArticle(page, viewport, opts = {}) {
  await page.setViewportSize(viewport);
  await bootOffline(page, ptt, { desktopToolbar: true, ...opts });
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await replayCassette(page, article);
  await waitPreviewsSettled(page);
}

const termRight = (page) => page.evaluate(() => window.__app.view.mainDisplay.getBoundingClientRect().right);

test.describe('電腦版工具列', () => {
  test('文章列表 1920：圖示＋短字，整欄在終端機右緣之外；開關不影響終端機的大小與位置', async ({ page }) => {
    await bootList(page, WIDE, { on: false });
    await expect(bar(page)).toHaveCount(0);
    const before = await waitRectStable(page, '#BBSWindow > .main');
    const chw = await page.evaluate(() => window.__app.view.chw);
    // 從設定頁打開走的那條（存檔 → onValuesPrefChange）：不必等下一幀就出現。
    await page.evaluate(() => {
      const KEY = 'pttchrome.pref.v1';
      const values = { ...JSON.parse(localStorage.getItem(KEY)).values, enableDesktopToolbar: true };
      localStorage.setItem(KEY, JSON.stringify({ values }));
      window.__app.onValuesPrefChange(values);
    });
    await expect(bar(page)).toHaveAttribute('data-mode', 'wide');
    expect(await keys(page)).toEqual(['markAllRead', 'readLater', 'uploadImage', 'commandPalette', 'settings']);
    const after = await waitRectStable(page, '#BBSWindow > .main');
    expect(after).toEqual(before);
    expect(await page.evaluate(() => window.__app.view.chw)).toBe(chw);
    const box = await waitRectStable(page, '#desktopToolbar');
    expect(box.left).toBeGreaterThanOrEqual(await termRight(page));
    expect(box.left + box.width).toBeLessThanOrEqual(WIDE.width);
  });

  test('1280 只剩圖示；視窗再窄就收進「⋯」，拉寬回到直欄、「⋯」不見', async ({ page }) => {
    await bootList(page, NARROW);
    await expect(bar(page)).toHaveAttribute('data-mode', 'narrow');
    await expect(page.locator('.desktopToolbarShort')).toHaveCount(0);
    const box = await waitRectStable(page, '#desktopToolbar');
    expect(box.left).toBeGreaterThanOrEqual(await termRight(page));
    expect(box.left + box.width).toBeLessThanOrEqual(NARROW.width);
    await page.setViewportSize(DOT);
    await expect(bar(page)).toHaveCount(0);
    await expect(dot(page)).toBeVisible();
    await page.setViewportSize(WIDE);
    await expect(bar(page)).toHaveAttribute('data-mode', 'wide');
    await expect(dot(page)).toHaveCount(0);
  });

  test('收進「⋯」：由上往下＝畫面項目、共用組、錄製；點「全部已讀」只送 v、焦點留在 #t', async ({ page }) => {
    await bootList(page, DOT);
    await page.evaluate(() => window.__app.setDebugMode(true));
    await expect(page.locator('#debugRecordBtn')).toBeAttached();
    await startCapture(page);
    await hoverFloatTools(page);
    expect(await dotOrder(page)).toEqual(['markAllRead', 'readLater', '-', 'uploadImage', 'commandPalette', 'settings', '-', 'debugRecordBtn']);
    await item(page, 'markAllRead').click();
    await expect.poll(() => page.evaluate(() => !!window.__app.markAllReadInFlight)).toBe(true);
    await expect(page.locator('#t')).toBeFocused();
    expect((await takeCapture(page)).replace(/\f/g, '')).toBe('v');
    // 滑鼠離開就收，點圓鈕釘開的也收。
    await page.locator('.floatTools__fab').click();
    await page.mouse.move(300, 300);
    await expect(page.locator('.floatTools__panel')).toBeHidden();
  });

  test('收進「⋯」的好讀文章：視窗矮到放不下也捲得到；分享原地換成三種，選完留著、離開才換回', async ({ page, context }) => {
    test.setTimeout(90000);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await bootArticle(page, { width: 500, height: 330 });
    await expect(dot(page)).toBeVisible();
    await page.evaluate(() => window.__app.setDebugMode(true));
    const top = await page.evaluate(() => (window.__app.view.mainDisplay.scrollTop = 300));
    await startCapture(page);
    await hoverFloatTools(page);
    expect((await waitRectStable(page, '.floatTools__panel')).top).toBeGreaterThanOrEqual(0);
    await item(page, 'share').click();
    await page.locator('[data-toolbar-chip="copyArticleCode"]').click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('#1g8znzQ3');
    await expect(page.locator('[data-toolbar-chip]')).toHaveCount(3);
    const box = await waitRectStable(page, '.floatTools__panel');
    expect(box.top).toBeGreaterThanOrEqual(0);
    await mouseWheel(page, box.left + box.width / 2, box.top + box.height / 2, { deltaY: -600 });
    await expect(item(page, 'readLater')).toBeInViewport({ ratio: 0.9 });
    expect(await page.evaluate(() => window.__app.view.mainDisplay.scrollTop)).toBe(top);
    await page.mouse.move(100, 100);
    await expect(page.locator('[data-toolbar-chip]')).toHaveCount(0);
    expect(await takeCapture(page)).toBe('');
  });

  test('主功能表的首頁儀表板：直欄讓開它的捲軸，內容不伸到直欄底下', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 480 });
    await bootOffline(page, ptt, { desktopToolbar: true, homeDashboard: true });
    await drawMainMenu(page);
    await expect(page.locator('.homeInner')).toBeVisible();
    await expect(bar(page)).toHaveAttribute('data-mode', 'narrow');
    const box = await waitRectStable(page, '#desktopToolbar');
    expect(box.left + box.width).toBeLessThanOrEqual(800 - 17);
    const inner = await waitRectStable(page, '.homeInner');
    expect(inner.left + inner.width).toBeLessThanOrEqual(box.left);
  });

  test('點「全部已讀」⇒ 只送 v（同右鍵選單的序列），不變成點終端機、焦點留在 #t', async ({ page }) => {
    await bootList(page, WIDE);
    await startCapture(page);
    await item(page, 'markAllRead').click();
    await expect.poll(() => page.evaluate(() => !!window.__app.markAllReadInFlight)).toBe(true);
    await expect(page.locator('#t')).toBeFocused();
    // 序列跑到一半：項目不換，滑鼠底下還是同一顆。
    expect((await keys(page))[0]).toBe('markAllRead');
    expect((await takeCapture(page)).replace(/\f/g, '')).toBe('v');
  });

  test('點「稍後閱讀」⇒ 收游標那一篇：Q 問 AID、空白關框，提示框寫的就是那篇', async ({ page }) => {
    await bootList(page, WIDE);
    await page.evaluate(
      ({ info, dismissed }) => {
        const app = window.__app;
        const prev = window.__stubWSSent;
        window.__sent = [];
        window.__stubWSSent = (d) => {
          if (prev) prev(d);
          window.__sent.push(d);
          if (d === 'Q') setTimeout(() => app.onData(info), 0);
          if (d === ' ') setTimeout(() => app.onData(dismissed), 0);
        };
      },
      { info: frame('info'), dismissed: frame('dismissed') }
    );
    await item(page, 'readLater').hover();
    const tip = await page.locator('.desktopToolbarTip').textContent();
    await item(page, 'readLater').click();
    await expect.poll(() => page.evaluate(() => window.__app.recentArticles.state.later.length)).toBe(1);
    const saved = await page.evaluate(() => window.__app.recentArticles.state.later[0]);
    expect(saved.title).toBeTruthy();
    expect(tip).toContain(saved.title);
    const cursorRow = await page.evaluate(() => window.__app.buf.getRowText(window.__app.buf.cur_y));
    expect(cursorRow).toContain(saved.title);
    expect((await page.evaluate(() => window.__sent)).filter((d) => d !== '\f')).toEqual(['Q', ' ']);
  });

  test('好讀文章：本篇的項目；分享小選單複製 AID，不送鍵；滾輪在工具列上文章不捲', async ({ page, context }) => {
    test.setTimeout(90000);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await bootArticle(page, WIDE);
    await expect(item(page, 'share')).toBeVisible();
    expect(await keys(page)).toEqual(['readLater', 'share', 'saveLocal', 'longPush', 'uploadImage', 'commandPalette', 'settings']);
    await startCapture(page);
    await item(page, 'share').click();
    await page.locator('[data-toolbar-chip="copyArticleCode"]').click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('#1g8znzQ3');
    await item(page, 'readLater').click();
    await expect(item(page, 'readLater')).toContainText('移出稍後');
    const top = await page.evaluate(() => (window.__app.view.mainDisplay.scrollTop = 300));
    const box = await waitRectStable(page, '#desktopToolbar');
    await mouseWheel(page, box.left + box.width / 2, box.top + 20, { deltaY: 400 });
    expect(await page.evaluate(() => window.__app.view.mainDisplay.scrollTop)).toBe(top);
    expect(await takeCapture(page)).toBe('');
  });

  test('文章工具側欄展開 ⇒ 併成側欄最上面一排、不畫直欄；收起 ⇒ 直欄回來，不碰到把手', async ({ page, context }) => {
    test.setTimeout(90000);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await bootArticle(page, WIDE, { articleTools: true });
    await expect(page.locator('[data-tools-collapse]')).toBeVisible();
    await expect(bar(page)).toHaveCount(0);
    await expect(item(page, 'share')).toBeVisible();
    expect(await keys(page)).toEqual(['readLater', 'share', 'saveLocal', 'longPush', 'uploadImage', 'commandPalette', 'settings']);
    // 每一格都在側欄裡，字不溢出（量字本身：格子的框由格線決定，看不出字多寬）。
    const overflow = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.toolsToolbarItem')]
          .filter((n) => n.querySelector('span').getBoundingClientRect().width > n.getBoundingClientRect().width)
          .map((n) => n.textContent)
      );
    expect(await overflow()).toEqual([]);
    await startCapture(page);
    await item(page, 'share').click();
    expect(await overflow()).toEqual([]);
    await page.locator('[data-toolbar-chip="copyArticleCode"]').click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('#1g8znzQ3');
    await expect(page.locator('#t')).toBeFocused();
    expect(await takeCapture(page)).toBe('');
    await page.locator('[data-tools-collapse]').click();
    await expect(bar(page)).toHaveAttribute('data-mode', 'wide');
    const box = await waitRectStable(page, '#desktopToolbar');
    const handle = await waitRectStable(page, '#articleTools');
    expect(box.left + box.width).toBeLessThanOrEqual(handle.left);
  });
});
