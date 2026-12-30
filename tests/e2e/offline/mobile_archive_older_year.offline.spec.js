// 封存文章「往前一年找」（src/js/archive_search.js、docs/article-search.md「封存文章」）在手機列表卡片上的一整趟：
// 真的點按鈕 → 列表好讀的凍結交易逐步送鍵 → 停在更早一年的搜尋結果、卡片畫的是那一年的文章。
// unit（archive_search.test.js）釘死每一步的鍵與停手；這裡守 unit 碰不到的那半段：好讀列表真的收得回來、
// 三顆東西在手機寬度裡放得下。畫面是 upstream 原始碼產的（場景 archive_search）；PTT 只在收到預期的鍵才回下一幀。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const rp = require('../helpers/replay');
const fx = require('../../unit/fixtures/ptt_src_screens/archive_search.json');

const b64 = (s) => Buffer.from(s, 'latin1').toString('base64');
const at = (name) => fx.frames.findIndex((f) => f.name === name);
const FROM = at('hits-all');
const TO = at('older-hits');

// 2024 年的搜尋結果，三篇、游標在第 3 篇。
const HITS = b64(fx.frames.slice(0, FROM + 1).map((f) => f.bytes).join(''));
const CASSETTE = {
  meta: { mode: 'scenario', scenario: 'archive-search', prefs: {} },
  cols: fx.cols,
  rows: fx.rows,
  steps: [
    { on: 'start', recv: HITS },
    // 好讀列表自己的跳號（補頁、送鍵前對齊游標）：真的 PTT 會照原樣重畫，答幾次都一樣。
    { on: 'jump', num: 3, recv: HITS },
    ...fx.frames.slice(FROM + 1, TO + 1).map((f) => ({ on: 'raw', send: b64(f.keys), recv: b64(f.bytes) })),
  ],
};

const bar = (page) => page.locator('#searchStatus');
// 文章不滿一頁時後面補空白卡片 ⇒ 用作者認。
const cards = (page) => page.locator('#mainContainer .listCard').filter({ hasText: /sam|tester|uma|rita/ });
const label = (page) => bar(page).locator('.searchStatusLabel');
const text = (page, key, year) =>
  page.evaluate(([k, y]) => window.__i18n(k).replace('{year}', y), [key, String(year)]);

test('在 2024 年的搜尋結果點「往前一年找」⇒ 停在 2023 年的結果，條件還在、沒有更早的就沒有按鈕', async ({ page }) => {
  await rp.bootOffline(page, ptt, { searchStatus: true });
  await ptt.applyPrefs(page, {
    enableEasyReadingList: true,
    enableListNativeAutoResume: true,
    easyReadingListPrefetchCount: 0,
  });
  await rp.replayListCassette(page, CASSETTE);
  await rp.waitScreenSettled(page);
  await expect(cards(page)).toHaveCount(3);
  await rp.waitFed(page, 2); // 接管時補頁的那次跳號（這之後才輪到我們的鍵）
  // 條件是搜尋彈窗送出時記的（search_status.offline.spec.js 守）；素材從搜尋結果開始 ⇒ 直接放進去。
  await page.evaluate(() => {
    const s = window.__app.searchStatus;
    s._memory = { known: true, conds: [{ kind: 'title', text: ']' }] };
    s.refresh(true);
  });
  const title = (await page.evaluate(() => window.__i18n('searchStatus_title'))) + '「]」';
  await expect(label(page)).toHaveText((await text(page, 'searchStatus_inYear', 2024)) + title);

  // 按鈕、關閉鈕都整顆在螢幕裡，條件至少看得到年份。
  const vw = page.viewportSize().width;
  for (const name of ['older', 'add', 'leave']) {
    const box = await bar(page).locator(`[data-search-status="${name}"]`).boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(vw + 0.5);
  }
  expect((await label(page).boundingBox()).width).toBeGreaterThan(50);
  // 自己佔一排：列表從它下面開始，第一篇的標題看得到。
  await expect
    .poll(async () => {
      const b = await bar(page).boundingBox();
      return (await cards(page).first().boundingBox()).y - (b.y + b.height);
    })
    .toBeGreaterThanOrEqual(0);

  await bar(page).locator('[data-search-status="older"]').tap();
  // 停在哪一步、送過什麼，紅了直接看得到。
  await expect
    .poll(() => page.evaluate(() => ({ fed: window.__replay.fed, sent: window.__replay.sent })), { timeout: 20000 })
    .toMatchObject({ fed: CASSETTE.steps.length });
  await expect(label(page)).toHaveText((await text(page, 'searchStatus_inYear', 2023)) + title);
  await expect(bar(page).locator('[data-search-status="older"]')).toHaveCount(0);
  // 卡片回來了，而且是那一年的。
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page)).toContainText('rita');
  expect(await page.evaluate(() => !!window.__app.archiveSearchInFlight)).toBe(false);
});
