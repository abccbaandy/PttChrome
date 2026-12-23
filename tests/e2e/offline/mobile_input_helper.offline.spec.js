// 輸入小幫手在手機（components/ContextMenu/InputHelperModal）：開在螢幕裡、真觸控拖得動、關得掉。
// 只在 offline-mobile project 跑（Pixel 7 模擬）。位置與拖曳的分支在 tests/unit/input_helper_drag.test.jsx。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline } = require('../helpers/replay');
const { drawMainMenu } = require('../helpers/main_menu');
const { waitRectStable, waitDialogSettled } = require('../helpers/layout');
const { touchDrag, cdp, nextFrames } = require('../helpers/real_input');

const PANEL = '.InputHelperModal__Dialog';
const HEADER = '.InputHelperModal__Header';

async function openHelper(page) {
  // 這個 project 的視窗只有 390 高（配合 24 列錄製檔），面板會佔滿可用高度、上下拖不動
  // ⇒ 換成 Pixel 7 真正的高度（這裡不重放錄製檔）。
  await page.setViewportSize({ width: 412, height: 839 });
  await bootOffline(page, ptt);
  await ptt.applyPrefs(page, { enableInputHelper: true });
  await drawMainMenu(page);
  await page.locator('[data-key="__more"]').tap();
  const item = '[data-sheet="more"] [data-key="__inputHelper"]';
  await waitDialogSettled(page, item);
  await page.locator(item).tap();
  await expect(page.locator(PANEL)).toBeVisible();
  await expect(page.locator('[data-sheet="more"]')).toHaveCount(0);
}

test('手機：面板開在螢幕裡；拖標題列跟著走、不出螢幕；關閉鈕按得到', async ({ page }) => {
  await openHelper(page);
  const vp = page.viewportSize();
  const b = await waitRectStable(page, PANEL);
  expect(b.left).toBeGreaterThanOrEqual(0);
  expect(b.left + b.width).toBeLessThanOrEqual(vp.width);

  // 從標題列左半（避開關閉鈕）往左下拖。
  const h = await waitRectStable(page, HEADER);
  const from = { x: h.left + 60, y: h.top + h.height / 2 };
  await touchDrag(page, from, { x: from.x - 40, y: from.y + 120 });
  const dragged = await waitRectStable(page, PANEL);
  expect(Math.abs(dragged.left - (b.left - 40))).toBeLessThanOrEqual(1);
  expect(Math.abs(dragged.top - (b.top + 120))).toBeLessThanOrEqual(1);

  // 往上拖過頭：停在 App Bar 下面。
  const h2 = await waitRectStable(page, HEADER);
  const from2 = { x: h2.left + 60, y: h2.top + h2.height / 2 };
  await touchDrag(page, from2, { x: from2.x, y: 2 });
  const bar = await waitRectStable(page, '#mobileAppBar');
  const top = await waitRectStable(page, PANEL);
  expect(top.top).toBeGreaterThanOrEqual(bar.top + bar.height - 1);

  await page.locator(`${HEADER} button`).tap();
  await expect(page.locator(PANEL)).toHaveCount(0);
});

test('手機：拖到一半手勢被系統取消 ⇒ 之後在畫面上滑動不再帶走面板', async ({ page }) => {
  await openHelper(page);
  const h = await waitRectStable(page, HEADER);
  const x = h.left + 60;
  const y = h.top + h.height / 2;
  const s = await cdp(page);
  await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + 60 }] });
  await nextFrames(page);
  await s.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  const before = await waitRectStable(page, PANEL);
  expect(before.top, '前提：取消前真的拖動了').toBeGreaterThan(h.top + 30);
  const below = before.top + before.height + 40;
  await touchDrag(page, { x: 300, y: below }, { x: 200, y: below + 60 });
  const after = await waitRectStable(page, PANEL);
  expect(after.left).toBe(before.left);
  expect(after.top).toBe(before.top);
});
