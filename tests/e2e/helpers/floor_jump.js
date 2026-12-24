// >>樓號跳轉的 e2e 共用（桌機 floor_jump、手機 mobile_floor_jump）。
const { expect } = require('@playwright/test');

// 200 則新留言，133 樓回 12 樓；9、10 樓是不同人，拿來驗範圍寫法。
const FLOOR_JUMP_ARTICLE = {
  total: 260,
  modern: { bodies: { 133: '>>12 thanks', 140: '>>9-10 both' } },
};

// 那一樓離視口頂端多遠（px，視窗座標；沒有節點＝null）。
const floorTop = (page, floor) =>
  page.evaluate((n) => {
    const el = document.querySelector(`#mainContainer [data-pusher-floor="${n}"]`);
    if (!el) return null;
    return el.getBoundingClientRect().top - document.querySelector('.main').getBoundingClientRect().top;
  }, floor);

// 從 133 樓點 >>12，跳過去、再回來。click：桌機 click、手機 tap。
async function checkJumpAndBack(page, click) {
  const link = page.locator('.floorRef', { hasText: '>>12' });
  await expect(link).toHaveCount(1);
  await link.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const c = window.__app.conn;
    const send = c.onDataSent;
    window.__floorSent = [];
    c.onDataSent = (s) => {
      window.__floorSent.push(s);
      if (send) send(s);
    };
  });
  const before = await floorTop(page, 133);
  const height = await page.evaluate(() => document.querySelector('.main').getBoundingClientRect().height);

  await click();
  const back = page.locator('#floorBackButton');
  await expect(back).toBeVisible();
  await expect(back).toContainText('#133');
  const top = await floorTop(page, 12);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(top).toBeLessThan(height / 2);

  await back.click();
  await expect(back).toHaveCount(0);
  await expect.poll(async () => Math.abs((await floorTop(page, 133)) - before)).toBeLessThan(4);
  expect(await page.evaluate(() => window.__floorSent)).toEqual([]);
}

module.exports = { FLOOR_JUMP_ARTICLE, floorTop, checkJumpAndBack };
