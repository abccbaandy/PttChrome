// 連自己架的 PTT（docs/ptt-test-site.md）：新留言系統裡，在文章按 % 是評分（docs/long-push.md）。
//
// 80 欄時 PTT 的狀態列放不下「(%)評分」，只剩「(X)留言」⇒ 只看「評分」兩個字的話 % 會被長推文攔走，
// 使用者沒有別的地方可以推／噓。offline 的畫面是測試餵的，這裡守的是真的 mbbsd 畫出來的那一列。
const { test, expect } = require('@playwright/test');
const { autoLoginBoot, gotoBoard, pressAndSettle, waitEasyReadingComplete, waitScreenIdle } = require('../helpers/ptt');

const promptKind = (page) => page.evaluate(() => window.__app.buf.promptKind());
const row = (page, fromBottom) =>
  page.evaluate((n) => {
    const b = window.__app.buf;
    return b.getRowText(n < 0 ? b.rows + n : n, 0, b.cols);
  }, fromBottom);

test('開放評分的看板：文章裡按 % 是評分，不是長推文', async ({ page }) => {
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
});
