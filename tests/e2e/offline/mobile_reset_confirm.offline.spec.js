// 手機：「全部設回預設值…」的確認視窗（PrefResetConfirm.jsx）。只在 `offline-mobile` project 跑。
//
// 合約：視窗整個在畫面內、兩顆按鈕按得到（直向整個放得下；很矮的視窗內容捲動、按鈕黏在底部），
// 系統返回只收確認視窗（還在原本的分類頁、不送 ←）；按下去名單留著、開關回預設、設定頁關掉並
// 顯示一句「已設回預設值」。
// 三種結果的完整分支在 tests/unit/pref_modal_reset.test.jsx。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline, feedRaw, waitScreenSettled } = require('../helpers/replay');
const { waitRectStable, waitDialogSettled } = require('../helpers/layout');

const MINE = {
  blacklist: Array.from({ length: 12 }, (_, i) => 'spam' + i).join('\n'),
  titleBlacklist: '業配\n廣告\n抽獎',
  followList: 'friend1\nfriend2',
  followTitleList: '颱風',
  imageUploadToken: 'tok-secret',
  dimReadArticles: false,
};

const label = (page, key) => page.evaluate((k) => window.__i18n(k), key);
const stored = (page) =>
  page.evaluate(() => JSON.parse(window.localStorage.getItem('pttchrome.pref.v1')).values);

async function openConfirm(page) {
  await bootOffline(page, ptt);
  await feedRaw(page, '\x1b[2J\x1b[H  RESET CONFIRM TEST  ');
  await waitScreenSettled(page);
  await ptt.applyPrefs(page, MINE);
  await page.locator('[data-key="__more"]').tap();
  await waitDialogSettled(page, '[data-key="__settings"]');
  await page.locator('[data-key="__settings"]').tap();
  await expect(page.locator('.PrefModal')).toBeVisible();
  await waitRectStable(page, '.PrefModal');
  await page.locator('[data-pref-category="ai"]').tap();
  await page.locator('.PrefModal__Grid__Col--right__Reset').tap();
  await expect(page.locator('.PrefResetConfirm')).toBeVisible();
  await waitRectStable(page, '.PrefResetConfirm');
}

const measure = (page) =>
  page.evaluate(() => {
    const box = document.querySelector('.PrefResetConfirm');
    const rect = (el) => {
      const { left, top, right, bottom, height } = el.getBoundingClientRect();
      return { left, top, right, bottom, height };
    };
    return {
      vw: window.innerWidth,
      vh: window.innerHeight,
      box: rect(box),
      overflowX: box.scrollWidth - box.clientWidth,
      overflowY: box.scrollHeight - box.clientHeight,
      buttons: Array.from(box.querySelectorAll('.PrefResetConfirm__Actions button')).map(rect),
    };
  });

for (const height of [840, 390]) {
  test(`視窗在畫面內、兩顆按鈕按得到（412×${height}）`, async ({ page }) => {
    await page.setViewportSize({ width: 412, height });
    await openConfirm(page);
    const m = await measure(page);
    expect(m.box.left).toBeGreaterThanOrEqual(0);
    expect(m.box.top).toBeGreaterThanOrEqual(0);
    expect(m.box.right).toBeLessThanOrEqual(m.vw);
    expect(m.box.bottom).toBeLessThanOrEqual(m.vh);
    expect(m.overflowX).toBeLessThanOrEqual(0);
    if (height === 840) expect(m.overflowY).toBeLessThanOrEqual(0); // 直向：不必捲
    expect(m.buttons).toHaveLength(2);
    for (const b of m.buttons) {
      expect(b.height).toBeGreaterThanOrEqual(40);
      expect(b.left).toBeGreaterThanOrEqual(m.box.left);
      expect(b.right).toBeLessThanOrEqual(m.box.right);
      expect(b.bottom).toBeLessThanOrEqual(m.box.bottom);
    }
    // 沒被別的東西蓋住（trial＝做完「按得到嗎」的檢查但不真的按）。
    for (const b of await page.locator('.PrefResetConfirm__Actions button').all())
      await b.tap({ trial: true });
    // 帳密憑證只說有，不印內容。
    await expect(page.locator('.PrefResetConfirm')).not.toContainText('tok-secret');
  });
}

test('系統返回只收確認視窗；按下去名單留著、開關回預設，並顯示一句已設回預設值', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 840 });
  await openConfirm(page);
  await page.waitForFunction(() => !!(window.history.state && window.history.state.pttchromeBackGuard));
  await page.evaluate(() => {
    window.__sent = [];
    window.__stubWSSent = (s) => window.__sent.push(s);
  });
  await page.goBack();
  await expect(page.locator('.PrefResetConfirm')).toHaveCount(0);
  await expect(page.locator('.PrefModal [data-pref-category-back]')).toContainText(
    await label(page, 'options_ai')
  );
  expect(await page.evaluate(() => window.__sent.join(''))).not.toContain('\x1b[D');
  expect(await stored(page)).toMatchObject(MINE);

  await page.locator('.PrefModal__Grid__Col--right__Reset').tap();
  await expect(page.locator('.PrefResetConfirm')).toBeVisible();
  await waitRectStable(page, '.PrefResetConfirm');
  await page
    .locator('.PrefResetConfirm button')
    .getByText(await label(page, 'options_resetConfirm_ok'), { exact: true })
    .tap();
  await expect(page.locator('.PrefModal')).toHaveCount(0);
  await expect(page.locator('.ListHint')).toHaveText(await label(page, 'options_resetDone'));
  expect(await stored(page)).toMatchObject({ ...MINE, dimReadArticles: true });
  // 套用到執行中的畫面，不只存檔。
  expect(await page.evaluate(() => window.__app.view.blacklist.size)).toBe(12);
});
