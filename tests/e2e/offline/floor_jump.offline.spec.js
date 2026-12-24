// 點留言裡的 >>12 → 捲到那一樓；「回到剛才的位置」→ 回來（js/floor_jump.js、docs/comment-floor-jump.md）。
// 手機版面同一套：mobile_floor_jump.offline.spec.js。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { openLongArticle } = require('../helpers/pmore_long_article');
const { FLOOR_JUMP_ARTICLE, floorTop, checkJumpAndBack } = require('../helpers/floor_jump');

test('按 End 讀完的長文：點 >>12 捲過去、再點按鈕回到原位；一個 byte 都不送', async ({ page }) => {
  await openLongArticle(page, ptt, FLOOR_JUMP_ARTICLE);
  await checkJumpAndBack(page, () => page.locator('.floorRef', { hasText: '>>12' }).click());
});

test('自己捲回原來那一則 ⇒ 按鈕收掉；滑鼠點 >>12 不會標出同一人', async ({ page }) => {
  await openLongArticle(page, ptt, FLOOR_JUMP_ARTICLE);
  const link = page.locator('.floorRef', { hasText: '>>12' });
  await link.scrollIntoViewIfNeeded();
  await link.click();
  await expect(page.locator('#floorBackButton')).toBeVisible();
  await expect(page.locator('#mainContainer .pusherHighlight')).toHaveCount(0);
  await page.mouse.move(400, 300);
  // 每次捲「還差多少」，等捲停再看：連續丟固定的滾輪量，按鈕收掉之後還在路上的那幾下會把它捲過頭。
  const seen = [];
  for (let i = 0; i < 5 && (await page.locator('#floorBackButton').count()); i++) {
    const from = await floorTop(page, 133);
    await page.mouse.wheel(0, from - 200);
    await expect.poll(() => floorTop(page, 133)).not.toBe(from); // 捲動真的開始了
    let last = null;
    await expect
      .poll(async () => {
        const at = await floorTop(page, 133);
        const still = at === last;
        last = at;
        return still;
      }, { intervals: [150] })
      .toBe(true);
    seen.push(last);
  }
  await expect(page.locator('#floorBackButton')).toHaveCount(0);
  const height = await page.evaluate(() => document.querySelector('.main').clientHeight);
  expect(seen.at(-1), `每次捲停的位置 ${seen}`).toBeGreaterThanOrEqual(0);
  expect(seen.at(-1)).toBeLessThan(height);
});

test('那一樓被黑名單藏起來 ⇒ 照舊是普通文字', async ({ page }) => {
  // 12 樓是第 71 行：authors[floor(71 / 3) % 5] ＝ dave（helpers/pmore_long_article.js）。
  await openLongArticle(page, ptt, { ...FLOOR_JUMP_ARTICLE, prefs: { blacklist: 'dave' } });
  await expect(page.locator('#mainContainer [data-pusher-floor="133"]')).toContainText('>>12');
  await expect(page.locator('.floorRef', { hasText: '>>12' })).toHaveCount(0);
  await expect(page.locator('.floorRef', { hasText: '>>9-10' })).toHaveCount(1);
});
