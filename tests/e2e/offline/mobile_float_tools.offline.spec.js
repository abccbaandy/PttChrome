// 手機 RWD（docs/mobile.md「浮動工具」「設定頁窄版」）：只在 `offline-mobile` project
// 跑（Pixel 7 模擬：hasTouch + isMobile ⇒ hover: none，桌機的 :hover 展開不成立）。
//   - 文章工具收在「⋯」：預設只佔一顆圓鈕（不蓋文章字），tap 展開、點了工具自動收合；
//   - 「⋯」與底部工具列不重疊；工具列與展開的按鍵面板疊在「⋯」上面（z-index）；
//   - 「⋯」可以用真觸控拖走（位置存 localStorage）；
//   - 設定頁全螢幕、分頁在頂端、內容佔滿寬度。
// 拖曳／展開方向的分支邏輯在 tests/unit/float_tools.test.js。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  bootOffline,
  feedRaw,
  waitScreenSettled,
  findCassettes,
  replayCassette,
} = require('../helpers/replay');
const { waitRectStable, waitDialogSettled } = require('../helpers/layout');

const ESC = '\x1b';
// 中文測試（Big5）以 fg=bg 隱藏 ⇒ 開燈鈕的軌 A（純 CSS，不送任何鍵給 PTT）。
const B5_HIDDEN_CJK = '\xa4\xa4\xa4\xe5\xb4\xfa\xb8\xd5';

function articleFrame() {
  const rows = [];
  const at = (row, text) => rows.push(`${ESC}[${row};1H${ESC}[K${text}`);
  at(1, ' 作者  someone (nick)                                             看板  Test');
  at(2, ' 標題  [測試] 手機浮動工具');
  at(3, ' 時間  Fri Sep  4 16:53:28 2026');
  at(5, 'plain body line');
  at(7, `${ESC}[30m${B5_HIDDEN_CJK}${ESC}[m`);
  at(
    24,
    `${ESC}[0;44;37m  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~20 行  ` +
      `(y)回應(X%)推文(h)說明(←)離開  ${ESC}[m`
  );
  return `${ESC}[H${ESC}[2J` + rows.join('') + `${ESC}[24;80H`;
}

// 「⋯」那條路＝P76 的開關關掉（預設是收進「更多」，見檔尾 describe）。
async function bootArticle(page) {
  await bootOffline(page, ptt);
  await ptt.applyPrefs(page, { enableEasyReading: false, mobileFloatToolsInMore: false });
  await feedRaw(page, articleFrame());
  await expect(page.locator('#floatTools .floatTools__fab')).toBeVisible({ timeout: 15000 });
}

// waitRectStable 回 {top,left,width,height}
const overlap = (a, b) =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;

test.describe('手機：文章浮動工具「⋯」', () => {
  test('預設收合；tap 展開；點了工具 ⇒ 生效並自動收合', async ({ page }) => {
    await bootArticle(page);
    const lights = page.locator('#lightsOnBtn');
    await expect(lights).toBeHidden();

    await page.locator('#floatTools .floatTools__fab').tap();
    await expect(lights).toBeVisible();

    await lights.tap();
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.getElementById('mainContainer').classList.contains('lightsOn')
        )
      )
      .toBe(true);
    await expect(lights).toBeHidden();
    // 收合時「⋯」標示有工具作用中
    await expect(page.locator('#floatTools')).toHaveAttribute('data-active', '');
  });

  test('「⋯」不與底部工具列重疊；工具列（含展開的按鍵面板）疊在上面', async ({ page }) => {
    await bootArticle(page);
    const fab = await waitRectStable(page, '#floatTools .floatTools__fab');
    const bar = await waitRectStable(page, '.mobileToolbarBar');
    expect(overlap(fab, bar)).toBe(false);

    await page.locator('[data-key="__keys"]').tap();
    await waitRectStable(page, '#mobileKeypad');
    const z = await page.evaluate(() => ({
      tools: Number(getComputedStyle(document.getElementById('floatTools')).zIndex),
      toolbar: Number(getComputedStyle(document.getElementById('mobileToolbar')).zIndex),
    }));
    expect(z.tools).toBeLessThan(z.toolbar);
  });

  test('真觸控拖「⋯」⇒ 跟著移動、位置存進 localStorage', async ({ page }) => {
    await bootArticle(page);
    const before = await waitRectStable(page, '#floatTools .floatTools__fab');
    const x = before.left + before.width / 2;
    const y = before.top + before.height / 2;
    // CDP 觸控序列（瀏覽器產生 pointerdown/move/up，不手捏事件）。
    const client = await page.context().newCDPSession(page);
    const touch = (type, px, py) =>
      client.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x: px, y: py }],
      });
    await touch('touchStart', x, y);
    for (let i = 1; i <= 6; i++) await touch('touchMove', x - 10 * i, y - 15 * i);
    await touch('touchEnd');
    const after = await waitRectStable(page, '#floatTools .floatTools__fab');
    expect(after.left).toBeLessThan(before.left - 30);
    expect(after.top).toBeLessThan(before.top - 50);
    const saved = await page.evaluate(() =>
      JSON.parse(window.localStorage.getItem('pttchrome.floatToolsPos'))
    );
    expect(saved).not.toBe(null);
    // 拖曳那一下不算點擊（不展開）
    await expect(page.locator('#lightsOnBtn')).toBeHidden();
  });
});

// P76（預設）：手機不畫「⋯」，同一份工具放在「更多」面板最上面的「這篇文章」。
test.describe('手機：文章工具收進「更多」', () => {
  const LIGHTS = '[data-panel="more"] [data-key="__articleTool-lightsOnBtn"]';
  const isLit = (page) =>
    page.evaluate(() => document.getElementById('mainContainer').classList.contains('lightsOn'));

  test('沒有「⋯」；更多面板有「這篇文章」，真 tap 開燈 ⇒ 生效、面板收起；再開是「關燈」且標示作用中', async ({ page }) => {
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await feedRaw(page, articleFrame());
    await waitScreenSettled(page);
    await expect(page.locator('#floatTools')).toHaveCount(0);

    await page.locator('[data-key="__more"]').tap();
    const item = page.locator(LIGHTS);
    await expect(item).toBeVisible();
    await expect(item).toHaveText(await label(page, 'lightsOn_on'));
    await expect(item).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('[data-panel="more"]')).toContainText(await label(page, 'mobileMore_sectionArticle'));
    await waitDialogSettled(page, LIGHTS);
    await item.tap();
    await expect.poll(() => isLit(page)).toBe(true);
    await expect(page.locator('[data-panel="more"]')).toBeHidden();

    await page.locator('[data-key="__more"]').tap();
    await expect(item).toHaveText(await label(page, 'lightsOn_off'));
    await expect(item).toHaveAttribute('aria-pressed', 'true');
    await waitDialogSettled(page, LIGHTS);
    await item.tap();
    await expect.poll(() => isLit(page)).toBe(false);
  });

  // 提案原情境：好讀模式的圖文文章，「⋯」原本壓在內文右下。收進去以後從「更多」點「圖文並排」。
  test('好讀圖文文章：內文上沒有「⋯」，從更多真 tap「圖文並排」⇒ 合併兩欄', async ({ page }) => {
    test.setTimeout(90000);
    const cassette = findCassettes('article-caption')[0];
    test.skip(!cassette, '尚無 article-caption cassette');
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, cassette, { easyReading: true });
    await waitScreenSettled(page);
    await expect(page.locator('#floatTools')).toHaveCount(0);
    await expect(page.locator('.mergedImageBlock')).toHaveCount(0);

    const MERGE = '[data-panel="more"] [data-key="__articleTool-mergeImageCaptionBtn"]';
    await page.locator('[data-key="__more"]').tap();
    const item = page.locator(MERGE);
    await expect(item).toBeVisible();
    await expect(item).toHaveAttribute('aria-pressed', 'false');
    await waitDialogSettled(page, MERGE);
    await item.tap();
    await expect(page.locator('[data-panel="more"]')).toBeHidden();
    await expect.poll(() => page.locator('.mergedImageBlock').count()).toBeGreaterThanOrEqual(2);
    expect(await page.locator('.mergedCaptionCol [data-type="bbsline"]').count()).toBeGreaterThan(0);
    await expect(page.locator('#floatTools')).toHaveCount(0);

    // 再開面板：同一顆標示作用中。這顆是三段循環（圖在前 → 字在前 → 還原），跟「⋯」裡按一模一樣。
    for (let i = 0; i < 2; i++) {
      await page.locator('[data-key="__more"]').tap();
      await expect(item).toHaveAttribute('aria-pressed', 'true');
      await waitDialogSettled(page, MERGE);
      await item.tap();
      await expect(page.locator('[data-panel="more"]')).toBeHidden();
    }
    await expect.poll(() => page.locator('.mergedImageBlock').count()).toBe(0);
  });

  test('這篇沒有任何工具 ⇒ 更多面板沒有「這篇文章」區', async ({ page }) => {
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await feedRaw(page, `${ESC}[2J${ESC}[H  MOBILE NO TOOLS  `);
    await waitScreenSettled(page);
    await page.locator('[data-key="__more"]').tap();
    await expect(page.locator('[data-panel="more"]')).toBeVisible();
    await expect(page.locator('[data-panel="more"] [data-key^="__articleTool-"]')).toHaveCount(0);
    await expect(page.locator('[data-panel="more"]')).not.toContainText(
      await label(page, 'mobileMore_sectionArticle')
    );
    await waitDialogSettled(page, '[data-panel="more"]');
  });
});

const label = (page, key) => page.evaluate((k) => window.__i18n(k), key);

// 手機的設定在工具列「更多」（長按選單只放跟長按位置有關的項目）。
async function openSettings(page) {
  await page.locator('[data-key="__more"]').tap();
  await waitDialogSettled(page, '[data-key="__settings"]');
  await page.locator('[data-key="__settings"]').tap();
}

test('手機：設定頁全螢幕、先列分類清單；點進分類內容佔滿寬度，系統返回回清單', async ({ page }) => {
  await bootOffline(page, ptt);
  await feedRaw(page, `${ESC}[2J${ESC}[H  MOBILE PREF TEST LINE  `);
  await waitScreenSettled(page);
  await openSettings(page);
  const modal = page.locator('.PrefModal');
  await expect(modal).toBeVisible();
  await expect(modal).toHaveClass(/PrefModal--narrow/);

  const vw = page.viewportSize().width;
  const box = await waitRectStable(page, '.PrefModal');
  expect(box.width).toBeGreaterThanOrEqual(vw - 2);
  // 分類清單：10 個分類都在、沒有橫向分頁列、設定內容還沒畫。
  await expect(page.locator('.PrefModal [data-pref-category]')).toHaveCount(11);
  await expect(page.locator('.PrefModal [role="tablist"]')).toHaveCount(0);
  await expect(page.locator('.PrefModal__Grid__Col--right')).toBeHidden();

  await page.locator('.PrefModal [data-pref-category="enhance"]').tap();
  await expect(page.locator('.PrefModal input[name="showLightsOnButton"]')).toBeVisible();
  const right = await waitRectStable(page, '.PrefModal__Grid__Col--right');
  expect(right.width).toBeGreaterThanOrEqual(vw * 0.9);
  const back = page.locator('.PrefModal [data-pref-category-back]');
  await expect(back).toContainText(await label(page, 'options_enhance'));

  // 系統返回（真 popstate）＝回分類清單，設定頁不關、不送 ←。
  await page.waitForFunction(() => !!(window.history.state && window.history.state.pttchromeBackGuard));
  await page.evaluate(() => {
    window.__sent = [];
    window.__stubWSSent = (s) => window.__sent.push(s);
  });
  await page.goBack();
  await expect(page.locator('.PrefModal [data-pref-category="enhance"]')).toBeVisible();
  await expect(page.locator('.PrefModal')).toBeVisible();
  expect(await page.evaluate(() => (window.__sent || []).join(''))).not.toContain('\x1b[D');

  // 「‹ 分類名」也回清單。
  await page.locator('.PrefModal [data-pref-category="about"]').tap();
  await expect(back).toBeVisible();
  await back.tap();
  await expect(page.locator('.PrefModal [data-pref-category="about"]')).toBeVisible();
});

// 回歸：debug 錄製鈕原本是獨立的 fixed 按鈕（right/bottom 16），手機上疊在底部工具列
// 上。現在收進「⋯」：非文章畫面也出現，且不與工具列重疊。
test('手機：debug 錄製鈕收在「⋯」裡，不與底部工具列重疊', async ({ page }) => {
  await bootOffline(page, ptt);
  await ptt.applyPrefs(page, { mobileFloatToolsInMore: false });
  await feedRaw(page, `${ESC}[2J${ESC}[H  MOBILE DEBUG RECORD TEST LINE  `);
  await waitScreenSettled(page);
  await openSettings(page);
  await expect(page.locator('.PrefModal')).toBeVisible();
  await page.locator('.PrefModal [data-pref-category="about"]').click();
  await page.locator('#pref-check-enableRecordButton').check();
  await page.locator('.PrefModal [aria-label="Close"]').first().click();
  await expect(page.locator('.PrefModal')).toBeHidden();

  const record = page.locator('#debugRecordBtn');
  await expect(record).toHaveCount(1);
  expect(await record.evaluate((el) => !!el.closest('#floatTools .floatTools__panel'))).toBe(true);
  const fab = await waitRectStable(page, '#floatTools .floatTools__fab');
  const bar = await waitRectStable(page, '.mobileToolbarBar');
  expect(overlap(fab, bar)).toBe(false);

  await page.locator('#floatTools .floatTools__fab').tap();
  await expect(record).toBeVisible();
  const btn = await waitRectStable(page, '#debugRecordBtn');
  expect(overlap(btn, bar)).toBe(false);
  await record.tap();
  await expect(page.locator('#floatTools')).toHaveAttribute('data-recording', '');
  await expect(record).toBeHidden();
});

// 回歸：P76 收進「更多」後，錄製／存下最近 3 分鐘曾只在文章裡出現（主選單、列表的「更多」沒有）。
// 應跟「⋯」時一樣任何畫面都能用 ⇒ 非文章畫面的「更多」有「除錯」區，真 tap 開始錄製。
test('手機：非文章畫面的「更多」也有除錯區（錄製、存下最近 3 分鐘）', async ({ page }) => {
  await bootOffline(page, ptt);
  await feedRaw(page, `${ESC}[2J${ESC}[H  MOBILE DEBUG IN MORE TEST LINE  `);
  await waitScreenSettled(page);
  await page.evaluate(() => {
    window.__app.setDebugMode(true);
    window.__app.setBackgroundRecording(true);
  });
  await expect(page.locator('#floatTools')).toHaveCount(0);

  await page.locator('[data-key="__more"]').tap();
  const panel = page.locator('[data-panel="more"]');
  const record = panel.locator('[data-key="__articleTool-debugRecordBtn"]');
  await expect(record).toBeVisible();
  await expect(panel.locator('[data-key="__articleTool-debugSaveBtn"]')).toBeVisible();
  await expect(panel).toContainText(await label(page, 'mobileMore_sectionDebug'));
  await expect(panel).not.toContainText(await label(page, 'mobileMore_sectionArticle'));
  await waitDialogSettled(page, '[data-panel="more"]');
  await record.tap();
  await expect(panel).toBeHidden();
  // 錄製中照舊畫紅色「⋯」（正在錄要一直看得到）。
  await expect(page.locator('#floatTools')).toHaveAttribute('data-recording', '');

  // 回歸：錄製中「更多」的除錯區整個消失 ⇒ 找不到「停止錄製」，「存下最近 3 分鐘」也不見。
  // 現在：停止錄製照樣在；存下最近 3 分鐘反灰、寫明原因。
  await page.locator('[data-key="__more"]').tap();
  await waitDialogSettled(page, '[data-panel="more"]');
  await expect(record).toBeVisible();
  await expect(record).toContainText(await label(page, 'debugRecord_stop'));
  const save = panel.locator('[data-key="__articleTool-debugSaveBtn"]');
  await expect(save).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(save).toContainText(await label(page, 'debugRecord_saveWhileRecording'));
  const [download] = await Promise.all([page.waitForEvent('download'), record.tap()]);
  expect(download.suggestedFilename()).toMatch(/^ptt-debug-.*\.json$/);
  await expect(panel).toBeHidden();
  await expect(page.locator('#floatTools')).toHaveCount(0);

  // 停了 ⇒ 存下最近 3 分鐘恢復可按、沒有附註。
  await page.locator('[data-key="__more"]').tap();
  await waitDialogSettled(page, '[data-panel="more"]');
  await expect(save).toBeEnabled();
  await expect(save).not.toContainText(await label(page, 'debugRecord_saveWhileRecording'));
});
