// 手機好讀文章內文行距（pref mobileArticleLineHeight，預設開；main.css `.mobileArticleLineHeight`、
// 列分類 js/line_spacing.js）。只在 offline-mobile project 跑（Pixel 7 模擬）。真文章（ask-aid-wrap，
// 有推文卡片）上量：
//   ①開著：內文列的行距比關掉時大、是整數像素；整頁不橫向溢出
//   ②只動垂直間距：每列內文折成幾行、每張推文卡片的高度都跟關掉時一樣
// 「有背景色／框線列維持 1.0」等逐列判斷在 unit tests/unit/mobile_line_height_css.test.js。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { loadCassette, bootOffline, replayCassette } = require('../helpers/replay');
const { waitPreviewsSettled } = require('../helpers/layout');

const article = loadCassette('ask-aid-wrap');

const measure = (page) =>
  page.evaluate(() => {
    const main = document.querySelector('.main');
    const visible = (el) => el.getBoundingClientRect().height > 0;
    const body = [...document.querySelectorAll('#mainContainer span[type="bbsrow"].lineSpaced')].filter(
      (el) => el.textContent.trim() && visible(el) && !el.querySelector('img, .inlinePreviewSlot')
    );
    const lh = (el) => parseFloat(getComputedStyle(el).lineHeight);
    const cards = [...document.querySelectorAll('#mainContainer .commentCard')];
    return {
      onClass: document.body.classList.contains('mobileArticleLineHeight'),
      bodyLh: body.map(lh),
      bodyLines: body.map((el) => Math.round(el.getBoundingClientRect().height / lh(el))),
      cardHeights: cards.map((c) => Math.round(c.getBoundingClientRect().height)),
      docScrollWidth: document.documentElement.scrollWidth,
      mainScrollWidth: main.scrollWidth,
      mainClientWidth: main.clientWidth,
      innerWidth: window.innerWidth,
    };
  });

test.describe('手機好讀文章內文行距（離線重放）', () => {
  test('開著：內文行距加大、不橫向溢出；每列行數與推文卡片高度跟關掉時一樣', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
    await waitPreviewsSettled(page);

    const on = await measure(page);
    expect(on.onClass).toBe(true);
    expect(on.bodyLh.length).toBeGreaterThan(3);
    expect(on.cardHeights.length).toBeGreaterThan(0);
    expect(on.docScrollWidth).toBeLessThanOrEqual(on.innerWidth);
    expect(on.mainScrollWidth).toBeLessThanOrEqual(on.mainClientWidth + 1);

    await ptt.applyPrefs(page, { mobileArticleLineHeight: false });
    await waitPreviewsSettled(page);
    const off = await measure(page);
    expect(off.onClass).toBe(false);
    expect(off.bodyLh.length).toBe(on.bodyLh.length);
    for (let i = 0; i < on.bodyLh.length; ++i) {
      expect(Number.isInteger(on.bodyLh[i])).toBe(true);
      expect(on.bodyLh[i]).toBeGreaterThanOrEqual(off.bodyLh[i] * 1.5);
    }
    expect(on.bodyLines).toEqual(off.bodyLines);
    expect(on.cardHeights).toEqual(off.cardHeights);
  });
});
