// 桌機右鍵選單左側圖示的真版面（unit 只掛單一元件，沒有 app 的整份樣式與真字型）：
// 文字左緣全部對齊、標題不折行、選單不超出視窗。兩個情境：
//   文章列表 ＝ 項目最多的一般選單；文章代碼連結 ＝ 有預覽的兩行項目＋「複製本篇連結」一列三顆。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  findCassette,
  loadCassette,
  bootOffline,
  replayCassette,
  replayListCassette,
  feedRaw,
  waitScreenSettled,
} = require('../helpers/replay');
const { waitRectStable } = require('../helpers/layout');
const { rightClickElement } = require('../helpers/real_input');

const list = loadCassette('cchat-list-mark');
const article = findCassette('article');

async function measureMenu(page) {
  await expect(page.locator('.DropdownMenu').first()).toBeVisible();
  await waitRectStable(page, '.DropdownMenu');
  return page.evaluate(() => {
    const menu = document.querySelector('.DropdownMenu');
    const box = menu.getBoundingClientRect();
    const rows = Array.from(
      menu.querySelectorAll('.mantine-Menu-item:not(.DropdownMenu__chip), .DropdownMenu__chipRow')
    ).map((row) => {
      const head = row.querySelector('.mantine-Menu-itemLabel, .DropdownMenu__chipHead');
      // 標題＝第一個文字節點（兩行項目的第二行是預覽，不算折行）。
      const text = document.createTreeWalker(head, NodeFilter.SHOW_TEXT).nextNode();
      const range = document.createRange();
      range.selectNodeContents(text);
      const rects = Array.from(range.getClientRects());
      const icon = row.querySelector('.DropdownMenu__icon').getBoundingClientRect();
      return {
        text: text.data,
        left: rects[0].left,
        lines: new Set(rects.map((r) => Math.round(r.top))).size,
        iconWidth: icon.width,
        iconRight: icon.right,
      };
    });
    return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, viewport: window.innerWidth, height: window.innerHeight, rows };
  });
}

function expectAligned(m) {
  for (const row of m.rows) {
    expect(Math.abs(row.left - m.rows[0].left), row.text + ' 左緣').toBeLessThan(1);
    expect(row.lines, row.text + ' 行數').toBe(1);
    expect(row.iconWidth, row.text + ' 圖示寬').toBeCloseTo(16, 0);
    expect(row.iconRight, row.text + ' 圖示在文字左邊').toBeLessThan(row.left);
  }
  expect(m.left).toBeGreaterThanOrEqual(0);
  expect(m.right).toBeLessThanOrEqual(m.viewport);
  expect(m.top).toBeGreaterThanOrEqual(0);
  expect(m.bottom).toBeLessThanOrEqual(m.height);
}

test.describe('右鍵選單的圖示（離線重放）', () => {
  for (const width of [1280, 1024]) {
    test.describe(`視窗寬 ${width}`, () => {
      test.use({ viewport: { width, height: 720 } });

      test('文章列表：文字左緣對齊、不折行、不超出視窗', async ({ page }) => {
        test.skip(!list, '缺 cchat-list-mark cassette');
        test.setTimeout(90000);
        await bootOffline(page, ptt);
        await ptt.applyPrefs(page, { enableEasyReadingList: false });
        await replayListCassette(page, list);
        await page.waitForFunction(() => window.__app.buf.pageState === 2);
        await waitScreenSettled(page);

        await rightClickElement(page, '#mainContainer [data-list-title]');
        const m = await measureMenu(page);
        expect(m.rows.length).toBeGreaterThanOrEqual(5);
        expectAligned(m);
      });

      test('文章代碼連結：兩行項目與「複製本篇連結」一列三顆也對齊', async ({ page }) => {
        test.skip(!article, '尚無 article cassette');
        test.setTimeout(90000);
        await bootOffline(page, ptt);
        await ptt.applyPrefs(page, { enableEasyReading: true });
        await replayCassette(page, article, { easyReading: false });
        // 文章代碼連結只在好讀模式偵測；素材注入手法同 article_link_menu.offline.spec.js。
        await page.evaluate(() => window.__app.easyReading.enterEasyReading());
        await waitScreenSettled(page);
        const { rows, cols } = await page.evaluate(() => ({
          rows: window.__app.buf.rows,
          cols: window.__app.buf.cols,
        }));
        const blank = ' '.repeat(cols - 1);
        await feedRaw(
          page,
          `\x1b[10;1H${blank}\x1b[10;1Href #1gIeu-3A (movie) there\x1b[${rows};${cols}H`
        );
        await waitScreenSettled(page);

        await rightClickElement(page, 'a.aidLink');
        const m = await measureMenu(page);
        // 前提：兩種特別的列真的在（不然只量到一般項目）。
        await expect(page.locator('.DropdownMenu .DropdownMenu__WithPreview').first()).toBeVisible();
        await expect(page.locator('.DropdownMenu [data-cmenu="copyArticleLinkRow"]')).toBeVisible();
        expectAligned(m);
      });
    });
  }
});
