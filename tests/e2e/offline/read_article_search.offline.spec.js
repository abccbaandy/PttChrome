// 搜尋讀過的文章（src/js/read_articles.js、docs/read-article-search.md）：好讀讀一篇（stock-huang，文末有
// 網址列）⇒ 全文自動記下；真鍵盤 F4 打一段推文裡的字 ⇒ 列出那篇與符合的那一行；點下去 ⇒ 開回去。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { loadCassette, bootOffline, replayCassette } = require('../helpers/replay');
const { startCapture, peekCapture } = require('../helpers/capture');
const { waitPreviewsSettled } = require('../helpers/layout');
const { drawMainMenu } = require('../helpers/main_menu');

const article = loadCassette('stock-huang');

test('讀過的文章記下全文；指令面板用推文裡的字找得到，點了開回去', async ({ page }) => {
  test.setTimeout(90000);
  await bootOffline(page, ptt);
  await ptt.applyPrefs(page, { enableEasyReading: true });
  await replayCassette(page, article, { easyReading: true });
  await waitPreviewsSettled(page);
  await expect.poll(() => page.evaluate(() => window.__app.readArticles.count()), { timeout: 15000 }).toBe(1);

  // 最後一則推文裡的一段字（標題裡沒有）。
  const word = await page.evaluate(() => {
    const buf = window.__app.buf;
    const title = window.__app.view._articleTitle || '';
    for (let y = buf.pageLines.length - 1; y >= 0; --y) {
      const m = /^[推噓→] \w+\s*: *(\S{4})/.exec(buf.getRowText(y, 0, buf.cols, buf.pageLines));
      if (m && !title.includes(m[1])) return m[1];
    }
    return null;
  });
  expect(word).toBeTruthy();

  // 已經離開那篇：在主功能表找。
  await drawMainMenu(page);
  await page.evaluate(() => window.__app.setInputAreaFocus());
  await page.keyboard.press('F4');
  const input = page.locator('input[name="commandPaletteQuery"]');
  await expect(input).toBeFocused();
  await input.fill(word);
  const hit = page.locator('[data-palette-item="read:stock/1g8znzQ3"]');
  await expect(hit).toBeVisible();
  await expect(hit.locator('mark').first()).toHaveText(word);

  await startCapture(page);
  await hit.click();
  await expect(input).toHaveCount(0);
  await expect.poll(async () => (await peekCapture(page)).length).toBeGreaterThan(0);
});
