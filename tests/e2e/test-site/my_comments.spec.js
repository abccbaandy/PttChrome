// 連自己架的 PTT（docs/ptt-test-site.md）：新留言系統可以改自己的留言。文章裡按 E 是「我的留言」清單，
// 點（手機是點一下）自己的留言就開始改；以前這張畫面被當成文章，點下去變成翻頁。改到一半放棄，種子留言不動。
const { test, expect } = require('@playwright/test');
const { autoLoginBoot, applyPrefs, gotoBoard, pressAndSettle, waitEasyReadingComplete, waitScreenIdle } = require('../helpers/ptt');

const state = (page) => page.evaluate(() => window.__app.buf.pageState);
const rowText = (page, y) => page.evaluate((r) => window.__app.buf.getRowText(r < 0 ? window.__app.buf.rows + r : r, 0, 80), y);
const kind = (page) => page.evaluate(() => window.__app.buf.promptKind());
const shot = (page, name) =>
  page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });

// 「留言區」那一篇（種子裡有 e2ealice 的留言）→ E。
async function openMyComments(page) {
  await gotoBoard(page, 'Test');
  await pressAndSettle(page, 'Home');
  await pressAndSettle(page, 'ArrowDown');
  await pressAndSettle(page, 'Enter');
  await waitEasyReadingComplete(page, { timeout: 20000 });
  await page.locator('#t').focus();
  await page.keyboard.press('Shift+E');
  await expect.poll(() => rowText(page, 0), { timeout: 10000 }).toContain('我的留言');
  await waitScreenIdle(page);
  expect(await state(page)).toBe(1);
  expect(await rowText(page, 2)).toMatch(/^>\s+\d+ e2ealice/);
}
const myRow = (page) => page.locator('#mainContainer [data-type="bbsline"]').nth(2);

async function giveUp(page) {
  await page.keyboard.press('Control+c');
  await waitScreenIdle(page);
  if ((await kind(page)) === 'input') {
    await page.keyboard.type('y');
    await page.keyboard.press('Enter');
  }
}

test('電腦：文章裡按 E，點自己的留言就開始改', async ({ page }) => {
  test.setTimeout(90000);
  await autoLoginBoot(page);
  await openMyComments(page);
  const box = await myRow(page).boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(() => kind(page), { timeout: 10000 }).toMatch(/^(input|textArea)$/);
  await shot(page, 'my-comments-edit');
  await giveUp(page);
});

test('手機：點一下自己的留言就開始改', async ({ page }) => {
  test.setTimeout(90000);
  await autoLoginBoot(page);
  await page.setViewportSize({ width: 412, height: 839 });
  await page.waitForFunction(() => window.__app.view.innerBounds.height === 839 && !window.__app.resizeTimeout);
  await applyPrefs(page, { mobileLayout: 'on' });
  await openMyComments(page);
  await shot(page, 'my-comments-mobile');
  const box = await myRow(page).boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(() => kind(page), { timeout: 10000 }).toMatch(/^(input|textArea)$/);
  await shot(page, 'my-comments-mobile-edit');
  await giveUp(page);
});
