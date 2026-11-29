// 手機好讀文章左右留白（pref mobileArticleSidePadding，預設開；main.css `.mobileArticleSidePad`）。
// 只在 offline-mobile project 跑（Pixel 7 模擬）。真文章（ask-aid-wrap，有推文卡片）上量：
//   ①開著：內文離螢幕左緣 ≥ 留白、整頁不橫向溢出；關掉：內文貼回左緣
//   ②承重條件：每張推文卡片的行數跟關掉留白時一樣（原本一行的推文不會被擠成兩行）
// 「各種螢幕寬 × 字級」的窮舉在 unit tests/unit/mobile_side_padding_css.test.js。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { loadCassette, bootOffline, replayCassette } = require('../helpers/replay');
const { waitPreviewsSettled } = require('../helpers/layout');

const article = loadCassette('ask-aid-wrap');

const PAD = 14;

const measure = (page) =>
  page.evaluate(() => {
    const main = document.querySelector('.main');
    const left = main.getBoundingClientRect().left;
    const body = [...document.querySelectorAll('#mainContainer span[type="bbsrow"]:not(.commentCard)')].find(
      (el) => el.textContent.trim() && el.getBoundingClientRect().height > 0
    );
    const cards = [...document.querySelectorAll('#mainContainer .commentCard .commentCardText')];
    return {
      padClass: document.body.classList.contains('mobileArticleSidePad'),
      bodyLeft: body.getBoundingClientRect().left - left,
      cardHeights: cards.map((t) => Math.round(t.getBoundingClientRect().height)),
      docScrollWidth: document.documentElement.scrollWidth,
      mainScrollWidth: main.scrollWidth,
      mainClientWidth: main.clientWidth,
      innerWidth: window.innerWidth,
    };
  });

test.describe('手機好讀文章左右留白（離線重放）', () => {
  test('開著：內文內縮、不橫向溢出；推文卡片行數跟關掉時一樣', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
    await waitPreviewsSettled(page);

    const on = await measure(page);
    expect(on.padClass).toBe(true);
    expect(on.cardHeights.length).toBeGreaterThan(0);
    expect(on.bodyLeft).toBeGreaterThanOrEqual(PAD - 0.5);
    expect(on.docScrollWidth).toBeLessThanOrEqual(on.innerWidth);
    expect(on.mainScrollWidth).toBeLessThanOrEqual(on.mainClientWidth + 1);

    await ptt.applyPrefs(page, { mobileArticleSidePadding: false });
    await waitPreviewsSettled(page);
    const off = await measure(page);
    expect(off.padClass).toBe(false);
    expect(off.bodyLeft).toBeLessThan(1);
    expect(on.cardHeights).toEqual(off.cardHeights);
  });
});
