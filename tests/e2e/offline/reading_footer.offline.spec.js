// P65 好讀文章底列顯示「你讀到哪」（pref easyReadingFooterProgress，預設開）。
//
// 好讀自動把整篇翻完接起來 ⇒ PTT 停在最後一頁，原生狀態列的鏡像寫「第 N/N 頁 (100%)」、
// 捲動也不變。底列左半改成讀者自己的位置、跟著捲動；右半功能鍵照舊。關掉就照 PTT 原樣。
// 捲動走真滾輪（helpers/real_input.mouseWheel），不手捏 scroll 事件。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { findCassette, bootOffline, replayCassette } = require('../helpers/replay');
const { waitPreviewsSettled } = require('../helpers/layout');
const { mouseWheel } = require('../helpers/real_input');

const article = findCassette('article');

const footerText = (page) =>
  page.evaluate(() => (document.getElementById('easyReadingLastRow') || {}).textContent || '');

// 底列第一段（「讀到」）的顏色 class（q<前景> b<背景>）。
const headColorClass = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('#easyReadingLastRow [class^="q"]');
    return el ? el.className : '';
  });

const open = async (page, prefs, bootOpts) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await bootOffline(page, ptt, bootOpts);
  await ptt.applyPrefs(page, Object.assign({ enableEasyReading: true }, prefs));
  await replayCassette(page, article, { easyReading: true });
  await waitPreviewsSettled(page);
};

test.describe('好讀底列顯示讀到哪', () => {
  test.skip(!article, '尚無 article cassette');

  test('開頭顯示讀者位置、捲到文末變 100%；功能鍵照舊', async ({ page }) => {
    test.setTimeout(90000);
    await open(page, {});
    await expect.poll(() => footerText(page)).toMatch(/讀到 \d+%\s+第 1~\d+ 列／共 \d+ 列/);
    const first = await footerText(page);
    expect(first).not.toMatch(/瀏覽|目前顯示/);
    expect(await page.locator('#easyReadingLastRow a.fnKey').count()).toBeGreaterThan(0);

    // pmore 的「瀏覽」段依進度三色（mf_display_footer）：開頭黃字洋紅底 ⇒ 文末白字藍底。
    expect(await headColorClass(page)).toBe('q3 b5');

    const total = Number(/共 (\d+) 列/.exec(first)[1]);
    const box = await page.locator('.main').boundingBox();
    for (let i = 0; i < 40; ++i) {
      await mouseWheel(page, box.x + box.width / 2, box.y + box.height / 2, { deltaY: 600 });
      if (/讀到 100%/.test(await footerText(page))) break;
    }
    await expect.poll(() => footerText(page)).toMatch(/讀到 100%/);
    expect(await footerText(page)).toMatch(new RegExp(`~${total} 列／共 ${total} 列`));
    await expect.poll(() => headColorClass(page)).toBe('q7 b4');
  });

  // 底列量的是「當下版面」：整篇接完、底列算好之後版面才變（新列才渲染進 DOM、圖片才撐開），
  // 沒有任何捲動、PTT 也不再送畫面 ⇒ 底列仍要跟著重算。舊行為停在算的那一刻：圖片秒回時偶發
  // 「整篇放得下＝讀到 100%／白字藍底」（底列趕在列渲染、佔位盒撐高前算）；這裡用 slow 圖片
  // （每張壓 >5 秒，載完才撐高）把「版面變了底列沒跟」變成必現。
  // 判準：靜止後的底列 ＝ 捲下去再捲回頂端（捲動會重算）之後的底列。
  test('版面在底列算好之後才變（圖片撐開）⇒ 底列跟著重算', async ({ page }) => {
    test.setTimeout(120000);
    await open(page, {}, { imageProfile: 'slow' });
    await expect
      .poll(() => footerText(page))
      .toMatch(/讀到 \d+%\s+第 1~\d+ 列／共 \d+ 列/);
    const settled = await footerText(page);
    const settledColor = await headColorClass(page);

    const box = await page.locator('.main').boundingBox();
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await mouseWheel(page, cx, cy, { deltaY: 300 });
    await expect.poll(() => page.evaluate(() => document.querySelector('.main').scrollTop)).toBeGreaterThan(0);
    await mouseWheel(page, cx, cy, { deltaY: -3000 });
    await expect.poll(() => page.evaluate(() => document.querySelector('.main').scrollTop)).toBe(0);
    await expect.poll(() => footerText(page)).toMatch(/第 1~\d+ 列/);

    expect(await footerText(page)).toBe(settled);
    expect(await headColorClass(page)).toBe(settledColor);
    expect(settledColor).toBe('q3 b5');
  });

  test('關掉 ⇒ 照 PTT 原樣鏡像', async ({ page }) => {
    test.setTimeout(90000);
    await open(page, { easyReadingFooterProgress: false });
    await expect.poll(() => footerText(page)).toMatch(/瀏覽 第 \d+\/\d+ 頁/);
    expect(await footerText(page)).not.toMatch(/讀到/);
  });
});
