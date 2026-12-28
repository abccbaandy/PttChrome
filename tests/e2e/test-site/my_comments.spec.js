// 連自己架的 PTT（docs/ptt-test-site.md）：新留言系統可以改自己的留言。文章裡按 E 是「我的留言」清單，
// 點（手機是點一下）自己的留言就開始改；以前這張畫面被當成文章，點下去變成翻頁。改到一半放棄，種子留言不動。
const { test, expect } = require('@playwright/test');
const { autoLoginBoot, applyPrefs, gotoBoard, pressAndSettle, waitEasyReadingComplete, waitScreenIdle } = require('../helpers/ptt');

const state = (page) => page.evaluate(() => window.__app.buf.pageState);
const rowText = (page, y) => page.evaluate((r) => window.__app.buf.getRowText(r < 0 ? window.__app.buf.rows + r : r, 0, 80), y);
const kind = (page) => page.evaluate(() => window.__app.buf.promptKind());
const shot = (page, name) =>
  page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });

// 清單上的第一則：點下去要開始改（單行的留言先開單行輸入，多行的直接開文字區）。
async function tapMine(page, name) {
  // 編輯時清單的列都還在 ⇒ 看底列回來了沒有才算回到清單。
  await expect.poll(() => rowText(page, -1), { timeout: 10000 }).toContain('(Enter)修改');
  await waitScreenIdle(page);
  // 350ms 內的第二下算雙擊、不送（App.setDblclickTimer）。
  await page.waitForFunction(() => !window.__app.dblclickTimer);
  expect(await state(page)).toBe(1);
  expect(await rowText(page, 2)).toMatch(/^>\s+\d+ e2ealice/);
  // locator.click 會等那一列不再移動（剛換版面時還在排）。要給位置：預設點的地方落在左邊的離開帶。
  const row = page.locator('#mainContainer [data-type="bbsline"]').nth(2);
  const box = await row.boundingBox();
  await row.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await expect
    .poll(async () => `${await kind(page)}：${await rowText(page, -1)}`, { timeout: 10000 })
    .toMatch(/^(input|textArea)：/);
  await shot(page, name);
}

// 文章列表（游標停在「留言區」那一篇）→ 文章 → 「我的留言」。
async function openMine(page) {
  await pressAndSettle(page, 'Enter');
  await waitEasyReadingComplete(page, { timeout: 20000 });
  await page.locator('#t').focus();
  await page.keyboard.press('Shift+E');
  await expect.poll(() => rowText(page, 0), { timeout: 10000 }).toContain('我的留言');
}

// 電腦與手機版面在同一次登入裡做（每多登入一次，「功能」那格就慢十幾秒）。
test('文章裡按 E，點自己的留言就開始改：電腦、手機版面', async ({ page }) => {
  test.setTimeout(90000);
  await autoLoginBoot(page);
  await gotoBoard(page, 'Test');
  await pressAndSettle(page, 'Home');
  await pressAndSettle(page, 'ArrowDown');
  await openMine(page);
  await tapMine(page, 'my-comments-edit');

  // 單行輸入按 ^C 直接放棄，回到清單；清單按 ← 回文章列表。
  await page.keyboard.press('Control+c');
  await expect.poll(() => rowText(page, -1), { timeout: 10000 }).toContain('(Enter)修改');
  await pressAndSettle(page, 'ArrowLeft');
  await expect.poll(() => state(page), { timeout: 10000 }).toBe(2);
  await page.setViewportSize({ width: 412, height: 839 });
  await page.waitForFunction(() => window.__app.view.innerBounds.height === 839 && !window.__app.resizeTimeout);
  await applyPrefs(page, { mobileLayout: 'on' });
  await expect(page.locator('body')).toHaveClass(/mobile-layout/);
  await openMine(page);
  await tapMine(page, 'my-comments-mobile-edit');
  // 放棄之後再點同一則，還是開始改。
  await page.keyboard.press('Control+c');
  await tapMine(page, 'my-comments-mobile-again');
  await page.keyboard.press('Control+c');
});
