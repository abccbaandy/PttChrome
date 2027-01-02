// 連自己架的 PTT（docs/ptt-test-site.md）：新留言系統裡，在文章按 % 是評分（docs/long-push.md）。
//
// 80 欄時 PTT 的狀態列放不下「(%)評分」，只剩「(X)留言」⇒ 只看「評分」兩個字的話 % 會被長推文攔走，
// 使用者沒有別的地方可以推／噓。offline 的畫面是測試餵的，這裡守的是真的 mbbsd 畫出來的那一列。
const { test, expect } = require('@playwright/test');
const { autoLoginBoot, applyPrefs, gotoBoard, pressAndSettle, waitEasyReadingComplete, waitScreenIdle } = require('../helpers/ptt');
const { walkEssence } = require('../helpers/walk_essence');

const promptKind = (page) => page.evaluate(() => window.__app.buf.promptKind());
const row = (page, fromBottom) =>
  page.evaluate((n) => {
    const b = window.__app.buf;
    return b.getRowText(n < 0 ? b.rows + n : n, 0, b.cols);
  }, fromBottom);

test('開放評分的看板：文章裡按 % 是評分，不是長推文；接著把這塊板的精華區走一遍', async ({ page }) => {
  test.setTimeout(90000);
  await autoLoginBoot(page);
  await gotoBoard(page, 'Rated');
  await pressAndSettle(page, 'Home');
  await pressAndSettle(page, 'Enter');
  await waitEasyReadingComplete(page, { timeout: 20000 });
  await expect(page.locator('#mainContainer')).toContainText('rated body');

  await page.locator('#t').focus();
  await page.keyboard.press('Shift+%');
  await expect.poll(() => promptKind(page), { timeout: 10000 }).toBe('ratingMenu');
  await expect(page.locator('[name="longPushText"]')).toHaveCount(0);

  await page.keyboard.press('1');
  await expect.poll(() => row(page, -1), { timeout: 10000 }).toContain('已推');
  // 訊息要等使用者自己按掉：我們的背景送鍵不可以替他按。
  await waitScreenIdle(page);
  expect(await row(page, -1)).toContain('已推');

  await page.keyboard.press('Space');
  await expect.poll(() => row(page, 3), { timeout: 10000 }).toMatch(/^[>●]?\s*1 .\s+1\s*\d+\/\d+ e2ebob/);

  // 精華區跟評分無關，只是借這次登入。
  await test.step('精華區與文摘', () => walkEssence(page, 'Rated'));
});

// 手機沒有 % 鍵：「更多」的「評分」（docs/mobile.md「評分」）。上一條推過了 ⇒ 這裡改成噓，再取消。
const shot = (page, name) =>
  page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });
const openMore = async (page) => {
  await page.locator('[data-key="__more"]').click();
  await expect(page.locator('[data-key="__settings"]')).toBeVisible();
};
const openFirst = async (page, board) => {
  await gotoBoard(page, board);
  await pressAndSettle(page, 'Home');
  await pressAndSettle(page, 'Enter');
  await waitEasyReadingComplete(page, { timeout: 20000 });
};

test('手機：「更多」的「評分」⇒ 底部選噓、看明細、取消；沒開放評分的看板沒有這一顆', async ({ page }) => {
  test.setTimeout(120000);
  await autoLoginBoot(page);
  await page.setViewportSize({ width: 412, height: 839 });
  await page.waitForFunction(() => window.__app.view.innerBounds.height === 839 && !window.__app.resizeTimeout);
  await applyPrefs(page, { mobileLayout: 'on' });
  const choices = page.locator('#mobilePromptChoices');
  const choose = (k) => choices.locator(`[data-choice="${k}"]`).click();
  const rate = async () => {
    await openMore(page);
    await page.locator('[data-key="__rate"]').click();
    await expect.poll(() => promptKind(page), { timeout: 10000 }).toBe('ratingMenu');
    await expect(choices.locator('[data-choice="1"]')).toBeVisible();
  };

  await openFirst(page, 'Rated');
  await openMore(page);
  await shot(page, 'mobile-rate-more');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-key="__settings"]')).toHaveCount(0);
  await rate();
  await shot(page, 'mobile-rate-menu');
  await choose('2');
  await expect.poll(() => row(page, -1), { timeout: 10000 }).toContain('已噓');
  await choose('Space');
  await expect.poll(() => row(page, 0), { timeout: 10000 }).toContain('看板《Rated》');
  await waitScreenIdle(page);

  // 不評了 ⇒ 什麼都沒改；明細看得到剛才的噓。
  await pressAndSettle(page, 'Enter');
  await waitEasyReadingComplete(page, { timeout: 20000 });
  await rate();
  await choose('Ctrl-C');
  await expect(choices).toHaveCount(0);
  await waitScreenIdle(page);
  await openFirst(page, 'Rated');
  await rate();
  await choose('v');
  await expect.poll(() => row(page, 0), { timeout: 10000 }).toContain('文章評分明細');
  await shot(page, 'mobile-rate-details');
  expect(await row(page, 2)).toContain('噓');
  await pressAndSettle(page, 'ArrowLeft');

  await openFirst(page, 'Rated');
  await rate();
  await choose('0');
  await expect.poll(() => row(page, -1), { timeout: 10000 }).toContain('已取消評分');
  await choose('Space');
  await waitScreenIdle(page);

  await openFirst(page, 'Test');
  await openMore(page);
  await expect(page.locator('[data-key="__rate"]')).toHaveCount(0);
});
