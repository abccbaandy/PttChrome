// 手機的首頁儀表板（docs/home-dashboard.md、docs/screen-refresh.md）：
//   - 下拉重整：在面板（整片都是卡片按鈕）上往下拉過門檻放手 ⇒ 重抓我的最愛，不會變成點卡片；
//   - 工具列「重整」在首頁＝重抓我的最愛；
//   - 閱讀紀錄：面板捲到中段點看板 → 進板 → 回首頁時捲回同一張卡片；
//   - 整理我的最愛：在清單上滑是捲，在把手上拖是換順序，拖到下緣自己往下捲；點看板選目錄；沒按存就一個 byte 都不送；
//   - 文章清單「看全部」：展開後捲到中段點一篇 → 讀完回首頁仍是展開的、停在原處；收起時標題留在畫面內。
// 只在 `offline-mobile` project 跑（Pixel 7 模擬，hasTouch）。下拉與捲動走 CDP 觸控
// （helpers/real_input.touchDrag），點卡片走 locator.tap（真觸控）。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline } = require('../helpers/replay');
const { drawMainMenu } = require('../helpers/main_menu');
const { drawFavorites, drawArticleList, drawBoardPrompt, drawArticle } = require('../helpers/home_screens');
const { startCapture, peekCapture, takeCapture } = require('../helpers/capture');
const { touchDrag, cdp } = require('../helpers/real_input');
const { waitRectStable, waitScrollStable } = require('../helpers/layout');

const ZA_FAV = '\x1af';
// 18 個：一頁不滿（不走跳號翻頁），兩欄排起來比面板高、捲得動。
const FAVS = Array.from({ length: 18 }, (_, i) => ({
  name: 'Board' + (i + 1),
  desc: '測試看板 ' + (i + 1),
  unread: i % 4 === 0,
}));

const dashboard = (page) => page.locator('#homeDashboard');

async function bootHome(page) {
  await bootOffline(page, ptt, { homeDashboard: true });
  await ptt.applyPrefs(page, { enableEasyReadingList: false, refreshMinIntervalSec: 0 });
  await startCapture(page);
}

// 面板出現 → （自動或手動）Ctrl+Z f → 畫我的最愛 → 送 q → 畫回主功能表 → 卡片。
async function answerFetch(page) {
  await expect.poll(() => peekCapture(page)).toContain(ZA_FAV);
  await drawFavorites(page, FAVS);
  await expect.poll(() => peekCapture(page)).toContain('q');
  expect(await takeCapture(page)).toBe(ZA_FAV + '\fq\f');
  await drawMainMenu(page);
  await expect(page.locator('[data-home-board]')).toHaveCount(FAVS.length);
}

// 面板頂端那張卡片與它離面板上緣的距離（同 home_dashboard.homeAnchorOf 的定義）。
const topCard = (page) =>
  page.evaluate(() => {
    const root = document.getElementById('homeDashboard');
    const top = root.getBoundingClientRect().top;
    for (const el of root.querySelectorAll('[data-home-board]')) {
      const r = el.getBoundingClientRect();
      if (r.bottom > top + 1) return { name: el.getAttribute('data-home-board'), offset: r.top - top, scrollTop: root.scrollTop };
    }
    return null;
  });
const offsetOf = (page, name) =>
  page.evaluate((name) => {
    const root = document.getElementById('homeDashboard');
    const el = root.querySelector(`[data-home-board="${name}"]`);
    return el.getBoundingClientRect().top - root.getBoundingClientRect().top;
  }, name);

test.describe('手機首頁儀表板（離線重放）', () => {
  test('下拉重整：在卡片上往下拉過門檻放手 ⇒ 重抓我的最愛，不會點進看板', async ({ page }) => {
    await bootHome(page);
    await drawMainMenu(page);
    await expect(dashboard(page)).toBeVisible();
    await answerFetch(page);
    await page.evaluate(() => (window.__notReloaded = true));

    const r = await waitRectStable(page, '[data-home-board="Board1"]');
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    // 60px × 阻尼 0.5 ＝ 30px，不到門檻：不送、也不算點卡片。
    await touchDrag(page, { x, y }, { x, y: y + 60 });
    await expect(page.locator('.pullRefreshIndicator.visible')).toHaveCount(0);
    expect(await peekCapture(page)).toBe('');

    await touchDrag(page, { x, y }, { x, y: y + 180 });
    await expect.poll(() => peekCapture(page)).toContain(ZA_FAV);
    // 沒有變成點 Board1（s<板> 的第一鍵）。
    expect(await peekCapture(page)).not.toContain('s');
    await expect(page.locator('.pullRefreshIndicator.visible')).toHaveCount(0);
    await answerFetch(page);
    expect(await page.evaluate(() => window.__notReloaded)).toBe(true);
  });

  test('工具列「重整」在首頁 ⇒ 重抓我的最愛', async ({ page }) => {
    await bootHome(page);
    await drawMainMenu(page);
    await answerFetch(page);
    const refresh = page.locator('[data-key="__refresh"]');
    await expect(refresh).toBeEnabled();
    await refresh.tap();
    await answerFetch(page);
  });

  test('整理我的最愛：在列上滑是捲清單；把手拖到下緣一路捲到底，放開排在最後；刪、改、加、搬進目錄都只在頁面上，沒按存不送鍵', async ({ page }) => {
    await bootHome(page);
    await drawMainMenu(page);
    await answerFetch(page);
    await page.locator('[data-home-fav-order]').tap();
    await expect.poll(() => peekCapture(page)).toContain(ZA_FAV);
    await drawFavorites(page, FAVS);
    await expect.poll(() => peekCapture(page)).toContain('q');
    expect(await takeCapture(page)).toBe(ZA_FAV + '\fq\f');
    await drawMainMenu(page);
    const items = page.locator('[data-fav-item]');
    await expect(items).toHaveCount(FAVS.length);
    const names = () => items.evaluateAll((els) => els.map((el) => el.dataset.favItem));
    const list = page.locator('.favOrderBody');
    const scroll = () => list.evaluate((el) => ({ top: el.scrollTop, max: el.scrollHeight - el.clientHeight }));
    expect((await scroll()).max).toBeGreaterThan(200);

    // 名稱那邊往上滑：原生捲動，順序不變。
    const row = await waitRectStable(page, '[data-fav-item="Board2"]');
    await touchDrag(page, { x: row.left + 40, y: row.top + 28 }, { x: row.left + 40, y: row.top - 92 });
    expect((await scroll()).top).toBeGreaterThan(50);
    expect(await names()).toEqual(FAVS.map((b) => b.name));
    await list.evaluate((el) => (el.scrollTop = 0));
    await waitScrollStable(page, '.favOrderBody');

    // 把手：手指停在下緣不放，自己捲到底。
    const h = await waitRectStable(page, '[data-fav-item="Board1"] [data-fav-handle]');
    const box = await list.boundingBox();
    const x = h.left + h.width / 2;
    const s = await cdp(page);
    const touch = (type, y) => s.send('Input.dispatchTouchEvent', { type, touchPoints: y == null ? [] : [{ x, y }] });
    await touch('touchStart', h.top + h.height / 2);
    await touch('touchMove', h.top + h.height * 2);
    await touch('touchMove', box.y + box.height - 4);
    await expect
      .poll(async () => {
        const { top, max } = await scroll();
        return max - top;
      })
      .toBeLessThan(1);
    expect((await names())[0]).toBe('Board1');
    await touch('touchEnd');
    await expect.poll(names).toEqual([...FAVS.slice(1).map((b) => b.name), 'Board1']);
    expect(await page.evaluate(() => document.querySelector('.composePage').scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.locator('[data-key="__favOrderSave"]')).toBeEnabled();

    // 手指點「＋ 目錄」、真的打字、Enter；加在最後、捲得到；刪掉一個，按存先列出來問。
    await page.locator('[data-key="__favOrderAddFolder"]').tap();
    await page.keyboard.type('常看的');
    await page.keyboard.press('Enter');
    await expect(items).toHaveCount(FAVS.length + 1);
    await expect(page.locator('[data-fav-item="常看的"]')).toBeInViewport({ ratio: 1 });
    await page.locator('[data-fav-item="Board1"] > [data-fav-actions]').tap();
    await page.locator('[data-fav-action="remove"]').tap();
    await expect(page.locator('[data-fav-item="Board1"]')).toHaveAttribute('data-removed', '');
    await page.locator('[data-fav-item="Board18"] [data-fav-into]').tap();
    await page.locator('[data-fav-folder="常看的"]').tap();
    await expect(page.locator('[data-fav-item="Board18"]')).toHaveAttribute('data-into', '常看的');
    const sizes = await items.evaluateAll((els) => [...new Set(els.map((el) => el.offsetHeight))]);
    expect(sizes).toHaveLength(1);
    await page.locator('[data-key="__favOrderSave"]').tap();
    await expect(page.locator('[data-fav-phase="confirm"]')).toContainText('Board1');
    await page.locator('[data-key="__favOrderConfirmNo"]').tap();
    await expect(page.locator('[data-fav-item="Board1"]')).toHaveAttribute('data-removed', '');
    expect(await takeCapture(page)).toBe('');
  });

  // 手機的標題只有一行：App Bar 寫「首頁」、「原生主選單」在 App Bar 右邊，面板不再畫大標題。
  test('App Bar 標題＝首頁；「原生主選單」在 App Bar，tap 收起面板、不送鍵', async ({ page }) => {
    await bootHome(page);
    await drawMainMenu(page);
    await answerFetch(page);
    const label = (k) => page.evaluate((key) => window.__i18n(key), k);
    await expect(page.locator('#mobileAppBar [data-key="__title"]')).toHaveText(await label('home_title'));
    await expect(page.locator('#homeDashboard .homeTitle')).toHaveCount(0);
    await expect(page.locator('#homeDashboard [data-home-native]')).toHaveCount(0);
    // 第一排卡片緊接在 App Bar 下面（中間不再隔一行標題）：只隔「我的最愛」那一行。
    const gap = await page.evaluate(() => {
      const bar = document.getElementById('mobileAppBar').getBoundingClientRect();
      const card = document.querySelector('[data-home-board]').getBoundingClientRect();
      return card.top - bar.bottom;
    });
    expect(gap).toBeLessThan(80);
    const native = page.locator('#mobileAppBar [data-key="__homeNative"]');
    await expect(native).toHaveText(await label('home_native'));
    await native.tap();
    await expect(dashboard(page)).toHaveCount(0);
    await expect(page.locator('#mobileAppBar [data-key="__homeNative"]')).toHaveCount(0);
    await expect(page.locator('#mobileAppBar [data-key="__title"]')).toHaveText('主功能表');
    expect(await takeCapture(page)).toBe('');
  });

  test('點 App Bar 標題 ⇒ 面板捲回頂端，不送鍵', async ({ page }) => {
    await bootHome(page);
    await drawMainMenu(page);
    await answerFetch(page);
    const box = await waitRectStable(page, '#homeDashboard');
    const x = box.left + box.width / 2;
    await touchDrag(page, { x, y: box.top + box.height - 30 }, { x, y: box.top + 30 });
    expect(await waitScrollStable(page, '#homeDashboard')).toBeGreaterThan(20);
    await page.locator('#mobileAppBar [data-key="__title"]').tap();
    await expect.poll(() => page.evaluate(() => document.getElementById('homeDashboard').scrollTop)).toBe(0);
    expect(await takeCapture(page)).toBe('');
  });

  test('閱讀紀錄：捲到中段點看板 → 進板 → 回首頁時捲回同一張卡片', async ({ page }) => {
    await bootHome(page);
    await drawMainMenu(page);
    await answerFetch(page);

    // 真觸控往上滑，讓面板捲到中段。
    const box = await waitRectStable(page, '#homeDashboard');
    const x = box.left + box.width / 2;
    await touchDrag(page, { x, y: box.top + box.height - 30 }, { x, y: box.top + 30 });
    await waitRectStable(page, '[data-home-board="Board18"]');
    const before = await topCard(page);
    expect(before.scrollTop).toBeGreaterThan(20);

    // 點一張整張都看得到的卡片。
    const target = await page.evaluate(() => {
      const root = document.getElementById('homeDashboard').getBoundingClientRect();
      for (const el of document.querySelectorAll('[data-home-board]')) {
        const r = el.getBoundingClientRect();
        if (r.top >= root.top && r.bottom <= root.bottom) return el.getAttribute('data-home-board');
      }
      return null;
    });
    await page.locator(`[data-home-board="${target}"]`).tap();
    await expect.poll(() => peekCapture(page)).toContain('s');
    await drawBoardPrompt(page);
    await expect.poll(() => peekCapture(page)).toContain(target + '\r');
    await drawArticleList(page, target, [[1, ' '], [2, ' ']]);
    await expect(dashboard(page)).toHaveCount(0);
    expect(await takeCapture(page)).toBe('s\f' + target + '\r');

    await drawMainMenu(page);
    await expect(dashboard(page)).toBeVisible();
    await expect.poll(() => offsetOf(page, before.name)).toBeCloseTo(before.offset, 0);
    expect((await topCard(page)).name).toBe(before.name);
  });

  test('最近讀過「看全部」：捲到中段點一篇 → 讀完回首頁仍展開、停在原處；收起時標題留在畫面內', async ({ page }) => {
    // M.<1756700000+i>.A.ABC 的 AID（aid_codec.fnToAid，差一秒＝第 6 個字往後一格）：點進去的那篇
    // 要跟文末網址列對得起來，才會排到最近讀過的最前面。
    const AID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';
    const aidOf = (i) => '1ejHr' + AID_CHARS[32 + i] + 'gy';
    const sel = (i) => '[data-home-articles="recent"] [data-home-article="test/' + aidOf(i) + '"]';
    await bootHome(page);
    await page.evaluate(
      (aids) =>
        localStorage.setItem(
          'pttchrome.recentArticles.v1',
          JSON.stringify({ recent: aids.map((aid, i) => ({ board: 'Test', aid, title: '[心得] 第 ' + i + ' 篇', at: 1000 - i })) })
        ),
      Array.from({ length: 25 }, (_, i) => aidOf(i))
    );
    await drawMainMenu(page);
    await answerFetch(page);
    const rows = page.locator('[data-home-articles="recent"] [data-home-article]');
    const toggle = page.locator('[data-home-show-all="recent"]');
    await expect(page.locator('[data-home-article-count="recent"]')).toHaveText('25 篇');
    await expect(rows).toHaveCount(8);
    await expect(toggle).toHaveText('看全部 25 篇');
    await toggle.tap();
    await expect(rows).toHaveCount(25);
    await expect(toggle).toHaveText(await page.evaluate(() => window.__i18n('home_collapseArticles')));

    // 真觸控捲到清單中段，點視窗頂端那一列（讀完會排到最前面，不能跟著它跳到清單開頭）。
    const box = await waitRectStable(page, '#homeDashboard');
    const x = box.left + box.width / 3;
    await touchDrag(page, { x, y: box.top + box.height - 60 }, { x, y: box.top + 160 });
    await waitScrollStable(page, '#homeDashboard');
    const relTop = (css) =>
      page.evaluate((c) => {
        const root = document.getElementById('homeDashboard').getBoundingClientRect();
        return document.querySelector(c).getBoundingClientRect().top - root.top;
      }, css);
    const { index, visible } = await page.evaluate(() => {
      const top = document.getElementById('homeDashboard').getBoundingClientRect().top;
      const all = [...document.querySelectorAll('[data-home-articles="recent"] [data-home-article]')];
      const index = all.findIndex((el) => el.getBoundingClientRect().bottom > top + 1);
      return { index, visible: all[index].getBoundingClientRect().bottom - top };
    });
    expect(index).toBeGreaterThan(0);
    const before = await relTop(sel(index + 1));

    await page.touchscreen.tap(x, box.top + visible / 2);
    await expect.poll(() => peekCapture(page)).toContain('sTest\r');
    await drawArticleList(page, 'Test', [[1, ' '], [2, ' ']]);
    await expect.poll(() => peekCapture(page)).toContain('#' + aidOf(index) + '\r');
    await drawArticleList(page, 'Test', [[1, ' ']]);
    await drawArticle(page, 'Test', '[心得] 第 ' + index + ' 篇', `https://www.ptt.cc/bbs/Test/M.${1756700000 + index}.A.ABC.html`);
    await expect.poll(() => page.evaluate(() => window.__app.aidNavigation.active)).toBe(false);
    await expect.poll(() => page.evaluate(() => window.__app.recentArticles.state.recent[0].aid)).toBe(aidOf(index));
    await drawArticleList(page, 'Test', [[1, ' ']]);
    await takeCapture(page);

    await drawMainMenu(page);
    await expect(dashboard(page)).toBeVisible();
    await expect(rows).toHaveCount(25);
    await expect.poll(() => relTop(sel(index + 1))).toBeCloseTo(before, 0);

    // 收起：標題本來在視窗上面 ⇒ 捲回看得到；全程沒有替展開／收起送鍵。
    await toggle.tap();
    await expect(rows).toHaveCount(8);
    const head = await relTop('[data-home-article-count="recent"]');
    expect(head).toBeGreaterThanOrEqual(0);
    expect(head).toBeLessThan(box.height);
    expect(await takeCapture(page)).toBe('');
  });
});
